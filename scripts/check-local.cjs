// Read-only checks. Pass --fresh to assert the initial fixture distribution too.
const fresh = process.argv.includes("--fresh");
const assert = require("node:assert/strict");
async function get(path) {
  const r = await fetch("http://127.0.0.1:4000/api/" + path);
  assert.equal(r.status, 200, path);
  return r.json();
}
async function main() {
  const health = await get("health");
  assert.equal(health.chainId, 31337);
  const home = await fetch("http://127.0.0.1:3000/");
  assert.equal(home.status, 200);
  const html = await home.text();
  assert.match(html, /i-search/);
  assert.match(html, /0xfour\.png/);
  const { tokens } = await get("tokens");
  assert.ok(tokens.length, "Empty token list");
  const required = new Map([
    ["ORBT", 0],
    ["VEIL", 0],
    ["SHDW", 2],
    ["OBSD", 3],
  ]);
  const names = new Set(tokens.map((t) => t.symbol));
  for (const name of required.keys())
    assert.ok(names.has(name), "Missing example " + name);
  const phases = new Set();
  for (const item of tokens) {
    const detail = await get("tokens/" + item.address);
    const token = detail.token,
      { symbol, privacy: p } = token;
    assert.equal(token.address, item.address);
    assert.ok(
      p && p.commitEnd < p.revealEnd,
      symbol + " missing or invalid launch windows",
    );
    const time = detail.blockTimestamp;
    const phase =
      token.vaultPhase === 3 || p.migrated
        ? 3
        : time < p.commitEnd
          ? 0
          : time < p.revealEnd
            ? 1
            : 2;
    phases.add(phase);
    assert.equal(p.lifecyclePhase, phase, symbol + " inconsistent lifecycle");
    if (fresh && required.has(symbol))
      assert.equal(
        phase,
        required.get(symbol),
        symbol + " has left its starting phase",
      );
    if (phase === 0)
      assert.equal(detail.candles.length, 0, symbol + " traded during commit");
    if ((symbol === "SHDW" && phase === 2) || symbol === "OBSD") {
      assert.ok(detail.candles.length >= 10, symbol + " missing seeded trades");
    }
    if (phase === 2 && detail.trades.length)
      assert.ok(detail.candles.length, symbol + " missing curve history");
    if (phase === 3)
      assert.ok(
        token.pcsPair &&
          token.migrationTxHash &&
          Number(token.poolQuote) > 0 &&
          Number(token.poolTokens) > 0,
        symbol + " missing migration or pool data",
      );
    if (phase >= 2 && detail.candles.length) {
      assert.ok(
        detail.candles.every(
          (c, i) =>
            c.low > 0 &&
            c.low <= Math.min(c.open, c.close) &&
            c.high >= Math.max(c.open, c.close) &&
            c.volume >= 0 &&
            (!i || c.time > detail.candles[i - 1].time),
        ),
        symbol + " invalid candles",
      );
      if (phase === 3)
        assert.ok(
          Math.abs(detail.candles.at(-1).close / token.poolPrice - 1) < 1e-8,
          symbol + " inconsistent pool price",
        );
    }
    console.log(
      symbol,
      ["commit", "reveal", "trading", "graduated"][phase],
      "candles",
      detail.candles.length,
    );
  }
  if (
    !fresh &&
    (!(phases.has(0) || phases.has(1)) || !phases.has(2) || !phases.has(3))
  )
    console.warn(
      "Some stages are no longer represented in this session. Use a fresh demo for a full walkthrough.",
    );
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
