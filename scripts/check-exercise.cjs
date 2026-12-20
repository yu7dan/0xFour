const { test } = require("node:test");
const assert = require("node:assert/strict");
const { parseEther: u } = require("../web/node_modules/ethers");
const {
  buy,
  next,
  launch,
  seal,
  quote,
  spot,
  fee,
  decimal,
  startingBalance,
  poolQuote,
  initialLiquidity,
} = require("../web/preview/engine.ts");
const c = {
  sale: u("800000"),
  fixed: u("320000"),
  floor: u("0.000001"),
  end: u("0.000001833333333333"),
  cap: u("160000"),
};
const action = (b, kind, fields) => next(c, b, { kind, ...fields });
const order = (b) => seal(b.token, u("0.037"), u("35000"));
function sealed() {
  const b = launch(false);
  return action(b, "seal", { order: order(b) });
}
test("trial starts with a fictional wallet, accepts only eligible and correctly funded orders", () => {
  const b = launch(true),
    o = order(b);
  assert.throws(() => action(b, "seal", { order: o }));
  const ready = action(b, "admit");
  assert.throws(() =>
    action(ready, "seal", { order: { ...o, bucket: u("1") } }),
  );
  assert.throws(() =>
    action(ready, "seal", { order: seal(b.token, o.budget, u("37000")) }),
  );
  const joined = action(ready, "seal", { order: o });
  assert.equal(joined.balance, u("2.95"));
  for (const k of [
    "admit",
    "buy",
    "open",
    "reveal",
    "seal",
    "refund",
    "community",
  ])
    assert.throws(() => action(joined, k, { order: o }));
});
test("trial cannot reveal an altered order or refund a filled one", () => {
  const b = action(sealed(), "advance");
  assert.equal(b.phase, "reveal");
  for (const changed of [
    { budget: u("0.04") },
    { recipient: b.token },
    { minimum: 1n },
    { salt: "0x" + "00".repeat(32) },
  ]) {
    assert.throws(() =>
      action({ ...b, order: { ...b.order, ...changed } }, "reveal"),
    );
  }
  const filled = action(b, "reveal");
  assert.equal(filled.balance, u("2.963"));
  assert.equal(filled.holding, filled.fills[0].tokens);
  assert.equal(
    filled.raised + fee(filled.raised) + filled.balance,
    startingBalance,
  );
  assert.throws(() => action(filled, "reveal"));
  assert.throws(() => action(filled, "refund"));
});
test("expiry returns 98% once, unlocks trading and creates no holding", () => {
  const expired = action(action(sealed(), "advance"), "expire");
  assert.throws(() => action(expired, "reveal"));
  const recovered = action(expired, "refund");
  assert.equal(recovered.balance, u("2.999"));
  assert.equal(recovered.holding, 0n);
  assert.throws(() => action(recovered, "refund"));
  assert.equal(action(recovered, "open").phase, "trading");
});
test("a round trip crossing the fixed tranche pays both fees; community fill cannot credit participant", () => {
  const start = action(action(action(sealed(), "advance"), "reveal"), "open");
  const end = action(start, "buy", { budget: u("0.6") });
  assert.ok(end.sold > c.fixed);
  assert.throws(() => action(end, "sell", { tokens: end.holding + 1n }));
  const sold = action(end, "sell", { tokens: end.holding });
  assert.equal(sold.sold, 0n);
  assert.equal(sold.holding, 0n);
  assert.equal(
    sold.balance + sold.raised + sold.fills.reduce((v, x) => v + x.fee, 0n),
    startingBalance,
  );
  const pool = action(sold, "community");
  assert.equal(pool.phase, "graduated");
  assert.equal(pool.sold, c.sale);
  assert.equal(pool.balance, sold.balance);
  assert.equal(pool.holding, 0n);
  assert.throws(() => action(pool, "buy", { budget: u("0.1") }));
});
test("integer curve includes tier caps, minimum and the final partial purchase", () => {
  assert.equal(spot(c, c.fixed), c.floor);
  assert.equal(spot(c, c.sale), c.end);
  assert.equal(buy(c, 0n, 1n, true), null);
  assert.equal(buy(c, 0n, u("2"), true).tokens, c.cap);
  assert.equal(buy(c, c.sale - 1n, 1n, false).tokens, 1n);
  assert.equal(buy(c, 0n, u("2"), false).tokens, c.sale);
  for (const x of ["-1", "1e-3", "NaN", "1..23", "0.0000000000000000001"])
    assert.equal(decimal(x), 0n);
  for (const start of [
    0n,
    1n,
    c.fixed - 1n,
    c.fixed,
    c.fixed + 1n,
    c.sale - u("100"),
  ])
    for (const end of [start + 1n, start + u("100"), c.sale]) {
      const a = quote(c, start, end, true),
        b = quote(c, start, end, false);
      assert.ok(a >= b && a - b <= 2n);
    }
});

function graduated() {
  const opened = action(action(action(sealed(), "advance"), "reveal"), "open");
  return action(opened, "community");
}
function swap(book, sell, input) {
  const q = poolQuote(book.pool, sell, input);
  return action(book, "swap", { sell, input, expected: q?.output });
}
test("graduation seeds reserves once, pool buys and sales preserve the completed curve and conserve assets", () => {
  const start = graduated();
  assert.deepEqual(start.pool, { tokens: initialLiquidity, bnb: start.raised });
  let b = start;
  for (let i = 0; i < 20; i++) {
    const previous = b;
    b = swap(b, i % 2 === 1, i % 2 === 1 ? u("10") : u("0.005"));
    assert.equal(b.balance + b.pool.bnb, start.balance + start.pool.bnb);
    assert.equal(b.holding + b.pool.tokens, start.holding + start.pool.tokens);
    assert(
      b.pool.bnb * b.pool.tokens >= previous.pool.bnb * previous.pool.tokens,
    );
    assert.equal(b.sold, c.sale);
    assert.equal(b.raised, start.raised);
    assert.equal(b.phase, "graduated");
  }
  const roundtrip = swap(start, false, u("0.05"));
  const back = swap(roundtrip, true, roundtrip.holding - start.holding);
  assert.equal(back.holding, start.holding);
  assert(back.balance < start.balance);
  assert.equal(roundtrip.fills[0].kind, "poolBuy");
  assert.equal(back.fills[0].kind, "poolSell");
  assert.equal(swap(start, true, start.holding).holding, 0n);
});
test("a pool swap requires a graduated token, positive output, sufficient funds and a current quote", () => {
  const b = graduated(),
    input = u("0.02"),
    { output: expected } = poolQuote(b.pool, false, input);
  assert.throws(() =>
    action(sealed(), "swap", { sell: false, input, expected }),
  );
  assert.throws(() =>
    action(swap(b, false, input), "swap", { sell: false, input, expected }),
  );
  for (const bad of [0n, -1n, b.balance + 1n])
    assert.throws(() => swap(b, false, bad));
  for (const bad of [0n, 1n, b.holding + 1n])
    assert.throws(() => swap(b, true, bad));
  assert.equal(poolQuote({ ...b.pool, tokens: 0n }, false, input), null);
  assert.throws(() => action(b, "community"));
});
