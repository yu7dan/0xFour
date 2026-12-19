// Capture only the four unmodified, seeded markets. Never copy a whole API
// response into the public site. Match OBSD against the separate proof fixture.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const root = path.resolve(__dirname, "..");
const file = path.join(root, "docs/markets/fork.json");
const sample = JSON.parse(
  fs.readFileSync(path.join(root, "docs/proof/sample.json"), "utf8"),
);
const expected = {
  ORBT: "Orbit Cat",
  VEIL: "Veil Protocol",
  SHDW: "Shadow Pepe",
  OBSD: "Obsidian Frog",
};
const pick = (source, keys) =>
  Object.fromEntries(
    keys
      .split(" ")
      .filter((k) => k in source)
      .map((k) => [k, source[k]]),
  );
function clean(d) {
  const t = d.token;
  return {
    token: {
      ...pick(
        t,
        "name symbol address creator blockNumber launchTimestamp priceHistory change24h volume24h poolQuote poolTokens poolPrice quoteSymbol maxSupply saleAmount raiseAmount remainingForSale totalRaised initialPrice lastPrice endPrice minPurchase maxBuyAmount sealedSupplyCap pcsPair migrationTxHash commitCount",
      ),
      privacy: pick(
        t.privacy,
        "commitEnd revealEnd zkEnabled maxPerParticipant totalSealedSold revealCount openTradeCount lifecyclePhase",
      ),
    },
    candles: d.candles.map((c) => pick(c, "time open high low close volume")),
    trades: d.trades.map((t) =>
      pick(t, "isBuy tokenAmount quoteAmount txHash blockNumber"),
    ),
    reveals: d.reveals.map((r) =>
      pick(r, "txHash quoteSpent tokensBought quoteRefunded"),
    ),
  };
}
function check(data) {
  const { height, ts, markets } = data;
  assert.ok(
    Number.isSafeInteger(ts) &&
      Number.isSafeInteger(height) &&
      height > 148973271,
  );
  assert.equal(markets.length, 4);
  assert.deepEqual(
    markets.map((d) => d.token.symbol).sort(),
    Object.keys(expected).sort(),
  );
  assert.deepEqual(data, { ts, height, markets: markets.map(clean) });
  assert.doesNotMatch(
    JSON.stringify(data),
    /https?:|localhost|127\.0\.0\.1|secret|privateKey|salt|signature|witness/i,
  );
  for (const { token: t, candles, trades, reveals } of markets) {
    assert.equal(t.name, expected[t.symbol]);
    assert.equal(
      t.privacy.lifecyclePhase,
      { OBSD: 3, SHDW: 2, ORBT: 0, VEIL: 0 }[t.symbol],
    );
    assert.equal(t.commitCount, t.symbol === "OBSD" ? 1 : 0);
    assert.match(t.address, /^0x[0-9a-f]{40}$/i);
    assert.equal(
      t.creator.toLowerCase(),
      t.symbol === "ORBT"
        ? "0x23618e81e3f5cdf7f54c3d65f7fbc0abf5b21e8f"
        : "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266",
    );
    assert.equal(reveals.length, t.commitCount);
    if (t.symbol === "OBSD") {
      assert.equal(reveals[0].txHash, sample.txHash);
      assert.equal(BigInt(t.address).toString(), sample.signals[1]);
      assert.ok(
        +t.poolQuote > 0 && +t.poolTokens > 0 && t.pcsPair && t.migrationTxHash,
      );
    }
    if (t.privacy.lifecyclePhase >= 2)
      assert.ok(candles.length > 0 && trades.length > 0);
    else
      assert.ok(
        ts < t.privacy.commitEnd && candles.length === 0 && trades.length === 0,
      );
    for (const c of candles)
      assert.ok(
        c.low <= c.open &&
          c.high >= c.open &&
          c.low <= c.close &&
          c.high >= c.close &&
          c.time <= ts,
      );
  }
  return data;
}
async function capture() {
  const api = async (route) => {
    const r = await fetch("http://127.0.0.1:4000/api/" + route, {
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    assert.equal(r.status, 200);
    return r.json();
  };
  const h = await api("health");
  assert.equal(h.chainId, 31337);
  assert.equal(h.rpcUrl, "http://127.0.0.1:8545");
  const { tokens } = await api("tokens");
  assert.equal(tokens.length, 4);
  const markets = await Promise.all(
    tokens.map(async (t) => clean(await api("tokens/" + t.address))),
  );
  const after = await api("health");
  assert.equal(
    h.blockNumber,
    after.blockNumber,
    "Head changed during capture. Retry on an idle fork.",
  );
  const data = check({ ts: h.blockTimestamp, height: h.blockNumber, markets });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
}
(async () => {
  if (process.argv[2] === "--export") await capture();
  else assert.equal(process.argv.length, 2);
  const { height } = check(JSON.parse(fs.readFileSync(file, "utf8")));
  console.log(
    "Verified four market samples, three stages and matching OBSD proof at fork block",
    height,
  );
})().catch((e) => {
  console.error(e.message.slice(0, 230));
  process.exitCode = 1;
});
