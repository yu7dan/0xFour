// Run with Node 22.18+ from the project root. No wallet, RPC, or deployment needed.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  parseRoute,
  projectLink,
  verifiedStatus,
  orderStatus,
  unresolvedDeposits,
  refundBreakdown,
  getOrderTasks,
} = require("../web/src/lib/lifecycle.ts");
const { pendingMinimums, sealedTerms } = require("../web/src/lib/terms.ts");
const address = "0x" + "Ab".repeat(20);
const p = { commitEnd: 100, revealEnd: 200, lifecyclePhase: 1 };
test("Project links round-trip only the public contract address", () => {
  assert.deepEqual(parseRoute(projectLink(address)), {
    view: "token",
    address: address.toLowerCase(),
  });
  assert.equal(parseRoute("#/portfolio/orders").view, "orders");
  for (const bad of [
    "#/token/abc",
    "#/token/" + address + "/salt",
    "#/token/" + address + "?secret=x",
    "#/token/../api",
  ])
    assert.equal(parseRoute(bad).view, "invalid");
});
test("Unknown statuses and failed reads never offer a transaction", () => {
  assert.equal(orderStatus(undefined, p, 155), "checking");
  assert.equal(orderStatus(-1, p, 155), "unavailable");
  assert.equal(orderStatus(0, p, 155), "unconfirmed");
  assert.equal(orderStatus(1, null, 210), "unavailable");
});
test("An order must match its token, committer and commitment", () => {
  const receipt = {
    committer: address,
    tokenAddress: "0x01",
    commitHash: "0xff",
  };
  const stored = {
    status: 1n,
    token: "0x01",
    commitHash: "0xff",
    committer: address.toLowerCase(),
  };
  assert.equal(verifiedStatus(receipt, stored), 1);
  for (const key of ["token", "committer", "commitHash"])
    assert.equal(verifiedStatus(receipt, { ...stored, [key]: "0x00" }), -1);
});
test("Order deadlines follow block time, including exact transitions", () => {
  const cases = [
    [99, "waiting"],
    [100, "reveal"],
    [199, "reveal"],
    [200, "refund"],
  ];
  for (const [ts, expected] of cases)
    assert.equal(orderStatus(1, p, ts), expected);
  assert.equal(orderStatus(1, { ...p, lifecyclePhase: 3 }, 180), "soldOut");
  assert.equal(orderStatus(1, { ...p, lifecyclePhase: 3 }, 200), "refund");
  assert.equal(orderStatus(2, p, 201), "revealed");
  assert.equal(orderStatus(3, p, 201), "refunded");
});
test("Reveal deadlines take priority, including multiple orders on one token", () => {
  const tokens = [210, 170, 130, 110].map((revealEnd, i) => ({
    address: "T" + i,
    privacy: { ...p, commitEnd: revealEnd - 80, revealEnd },
  }));
  const receipts = [0, 1, 2, 3, 2, 1, 0].map((i, id) => ({
    commitId: String(id),
    tokenAddress: "t" + i,
  }));
  const orders = getOrderTasks(receipts, tokens, [1, 1, 1, 1, 1, 2, 3], 120);
  assert.deepEqual(
    orders.map((t) => t.receipt.commitId),
    ["2", "4", "1", "0", "3"],
  );
});
test("Refund math truncates the penalty in wei using the current contract rate", () => {
  assert.deepEqual(refundBreakdown(50000000000000000n, 200n), {
    refund: 49000000000000000n,
    penalty: 1000000000000000n,
  });
  assert.deepEqual(refundBreakdown(101n, 300n), { refund: 98n, penalty: 3n });
  assert.deepEqual(refundBreakdown(1n, 0n), { refund: 1n, penalty: 0n });
  assert.throws(() => refundBreakdown(1n, -1n));
});
test("Projected fork deadlines agree with the countdown on the device", () => {
  const { scheduleTime } = require("../web/src/lib/lifecycle.ts");
  const device = 1800000000,
    chain = device - 10800;
  assert.equal(
    scheduleTime(chain + 600, chain - device, true),
    scheduleTime(device + 600, 0, true),
  );
});
const { reconcileReveal } = require("../web/src/lib/lifecycle.ts");
const { publicRecord } = require("../web/src/lib/disclosure.ts");
test("a dropped HTTP reply after settlement cannot trigger another submission", async () => {
  let state = "reveal",
    submissions = 0;
  const read = async () => state;
  const send = async () => {
    submissions++;
    state = "revealed";
    throw Error("lost response");
  };
  assert.equal((await reconcileReveal(read, send)).state, "revealed");
  assert.equal((await reconcileReveal(read, send)).attempted, false);
  assert.equal(submissions, 1);
});
test("pending or unknown status never triggers automatic failover", async () => {
  let calls = 0;
  const send = async () => {
    calls++;
    throw Error("offline");
  };
  const pending = await reconcileReveal(async () => "reveal", send);
  assert.equal(pending.state, "reveal");
  assert.equal(pending.error.message, "offline");
  for (const state of [
    "waiting",
    "refund",
    "refunded",
    "unavailable",
    "unconfirmed",
    "soldOut",
  ]) {
    assert.equal(
      (await reconcileReveal(async () => state, send)).attempted,
      false,
    );
  }
  assert.equal(
    (
      await reconcileReveal(async () => {
        throw Error("RPC");
      }, send)
    ).state,
    "unavailable",
  );
  assert.equal(calls, 1);
});
test("a relay success reply is insufficient without a matching on-chain reveal", async () => {
  let read = 0;
  assert.equal(
    (
      await reconcileReveal(
        async () => (++read === 1 ? "reveal" : "unavailable"),
        async () => {},
      )
    ).state,
    "unavailable",
  );
});
test("public export selects one event and excludes pending secrets and unrelated orders", () => {
  const secret = "PRIVATE_VALUE";
  const meta = {
    salt: secret,
    stealthAddress: secret,
    actualSpendBnb: secret,
    witness: { secretDec: secret },
    stealthPrivateKey: secret,
  };
  const detail = {
    token: { address, privacy: { authorizedRouter: address } },
    commits: [
      { commitId: "a", bucketAmount: "0.05", ...meta },
      { commitId: "b", ...meta },
    ],
    reveals: [{ commitId: "b", quoteSpent: secret }],
    refunds: [],
  };
  const pending = publicRecord(detail, "a", 31337);
  assert.equal(pending.reveal, null);
  assert.equal(pending.commit.depositBnb, "0.05");
  assert(!JSON.stringify(pending).includes(secret));
  assert.equal(publicRecord(detail, "missing", 31337), null);
  detail.reveals.push({ commitId: "a", quoteSpent: "0.03", ...meta });
  const revealed = publicRecord(detail, "a", 31337);
  assert.equal(revealed.reveal.spentBnb, "0.03");
  assert(!JSON.stringify(revealed).includes(secret));
  detail.reveals = [];
  detail.refunds = [
    { commitId: "a", refundedAmount: "0.049", penaltyAmount: "0.001", ...meta },
  ];
  const refunded = publicRecord(detail, "a", 31337);
  assert.equal(refunded.expiryRefund.refundBnb, "0.049");
  assert(!JSON.stringify(refunded).includes(secret));
});

test("a reveal opening within five minutes moves above refunds but never above active reveals", () => {
  const tokens = [
    { commitEnd: 1400, revealEnd: 2000 },
    { commitEnd: 500, revealEnd: 750 },
    { commitEnd: 1100, revealEnd: 1500 },
    { commitEnd: 900, revealEnd: 1800 },
  ].map((times, i) => ({ address: "t" + i, privacy: { ...p, ...times } }));
  const receipts = tokens.map((t, i) => ({
    commitId: String(i),
    tokenAddress: t.address,
  }));
  const at = (when) =>
    getOrderTasks(receipts, tokens, [1, 1, 1, 1], when).map((t) => [
      t.receipt.commitId,
      t.state,
    ]);
  assert.deepEqual(at(1000), [
    ["3", "reveal"],
    ["2", "waiting"],
    ["1", "refund"],
    ["0", "waiting"],
  ]);
  assert.deepEqual(at(1100), [
    ["2", "reveal"],
    ["3", "reveal"],
    ["0", "waiting"],
    ["1", "refund"],
  ]);
  assert.deepEqual(
    getOrderTasks(receipts, tokens, [-1, 2, 3, undefined], 1000),
    [],
  );
});
test("calendar projection stays stable between polls and adjusts immediately after a fork jump or rollback", () => {
  const { clockProjection } = require("../web/src/lib/lifecycle.ts");
  const baseline = clockProjection(null, 1100, 100);
  assert.equal(baseline.offset, 1000);
  const next = clockProjection(baseline, 1110, 116);
  assert.equal(next.offset, 1000);
  assert.equal(clockProjection(next, 1810, 120).offset, 1690);
  assert.equal(clockProjection(next, 1100, 111).offset, 989);
});

test("ambiguous deposits require review while rejected and reverted attempts do not", () => {
  assert.equal(orderStatus(-3, p, 120), "declined");
  assert.equal(orderStatus(-2, p, 120), "reverted");
  const draft = (id) => ({ commitId: id, commitHash: id });
  const unknown = draft("a"),
    sent = { ...draft("b"), depositTx: "test" };
  const receipts = [
    unknown,
    sent,
    { ...draft("c"), declined: true },
    draft("d"),
    { ...draft("e"), commitId: "confirmed" },
  ];
  assert.deepEqual(unresolvedDeposits(receipts, { a: -1, b: 0, d: -2 }), [
    unknown,
    sent,
  ]);
  assert.deepEqual(unresolvedDeposits(receipts, { a: 1, b: 2, d: 3 }), []);
});

const tokenA = "0x" + "11".repeat(20);
const tokenB = "0x" + "22".repeat(20);
const walletA = "0x" + "Aa".repeat(20);
const walletB = "0x" + "Bb".repeat(20);
const pendingReceipt = (id, minTokensOutWei, extra = {}) => ({
  commitId: id,
  commitHash: "hash-" + id,
  tokenAddress: tokenA,
  committer: walletA,
  minTokensOutWei,
  ...extra,
});

test("pending minimums count confirmed distinct receipts for the same project and wallet", () => {
  const receipts = [
    pendingReceipt("a", "1000000000000000000"),
    pendingReceipt("b", "2500000000000000000"),
    pendingReceipt("a", "1000000000000000000"),
    pendingReceipt("c", "3000000000000000000", { committer: walletB }),
    pendingReceipt("d", "4000000000000000000", { tokenAddress: tokenB }),
    pendingReceipt("e", "5000000000000000000"),
    pendingReceipt("f", "6000000000000000000"),
    pendingReceipt("g", "7000000000000000000"),
    pendingReceipt("h", "8000000000000000000"),
    pendingReceipt("i", "9000000000000000000"),
  ];
  const statuses = {
    a: 1,
    b: 1,
    c: 1,
    d: 1,
    e: 0,
    f: -2,
    g: 2,
    h: 3,
    i: -1,
  };
  assert.equal(
    pendingMinimums(receipts, statuses, {
      tokenAddress: tokenA,
      committer: walletA,
      gated: false,
    }),
    3500000000000000000n,
  );
  assert.equal(
    pendingMinimums(
      [
        pendingReceipt("x", "10", { commitHash: "same" }),
        pendingReceipt("y", "20", { commitHash: "same" }),
      ],
      { x: 1, y: 1 },
      { tokenAddress: tokenA, committer: walletA, gated: false },
    ),
    10n,
  );
});

test("gated pending minimums only count receipts matching the current ZK identity", () => {
  const receipts = [
    pendingReceipt("g1", "100", { witness: { secretDec: "secret-a" } }),
    pendingReceipt("g2", "200", { witness: { secretDec: "secret-b" } }),
    pendingReceipt("g3", "300"),
    pendingReceipt("g4", "400", {
      committer: walletB,
      witness: { secretDec: "secret-a" },
    }),
    pendingReceipt("g5", "500", {
      tokenAddress: tokenB,
      witness: { secretDec: "secret-a" },
    }),
    pendingReceipt("g6", "600", { witness: { secretDec: "secret-a" } }),
    pendingReceipt("g7", "700", { witness: { secretDec: "secret-a" } }),
  ];
  const statuses = {
    g1: 1,
    g2: 1,
    g3: 1,
    g4: 1,
    g5: 1,
    g6: 0,
    g7: -2,
  };
  assert.equal(
    pendingMinimums(receipts, statuses, {
      tokenAddress: tokenA,
      committer: walletA,
      gated: true,
      zkSecretDec: "secret-a",
    }),
    100n,
  );
  assert.equal(
    pendingMinimums(receipts, statuses, {
      tokenAddress: tokenA,
      committer: walletA,
      gated: true,
      zkSecretDec: "secret-c",
    }),
    0n,
  );
});

test("pending minimum sums preserve base-unit precision", () => {
  const huge = "123456789012345678901234567890123456789";
  const receipts = [
    pendingReceipt("p1", huge),
    pendingReceipt("p2", "1"),
    pendingReceipt("p3", "999999999999999999"),
  ];
  assert.equal(
    pendingMinimums(
      receipts,
      { p1: 1, p2: 1, p3: 1 },
      { tokenAddress: tokenA, committer: walletA, gated: false },
    ),
    BigInt(huge) + 1n + 999999999999999999n,
  );
});

test("sealed ceilings deduct pending minimums and cap by remaining sale amount", () => {
  const tiers = ["0.01", "0.1", "0.5", "1.0", "2.0"];
  const base = {
    address: tokenA,
    initialPrice: "0.0001",
    remainingForSale: "10000",
    maxBuyAmount: "10000",
    minPurchase: "1",
    privacy: { maxPerParticipant: "1000" },
  };
  const token = (extra = {}) => ({
    ...base,
    ...extra,
    privacy: { ...base.privacy, ...(extra.privacy || {}) },
  });
  const pending = 400n * 10n ** 18n;
  const atCap = sealedTerms("1", "600", tiers, token(), pending);
  assert.equal(atCap.remainingCap, 600n * 10n ** 18n);
  assert.equal(atCap.ceiling, 600n * 10n ** 18n);
  assert.equal(atCap.capExceeded, false);
  assert.equal(atCap.valid, true);
  assert.equal(
    sealedTerms("1", "600.000000000000000001", tiers, token(), pending)
      .capExceeded,
    true,
  );
  assert.equal(
    sealedTerms("1", "600.000000000000000001", tiers, token(), pending).valid,
    false,
  );
  assert.equal(sealedTerms("1", "1000", tiers, token(), 0n).valid, true);
  assert.equal(
    sealedTerms("1", "1000.000000000000000001", tiers, token(), 0n).valid,
    false,
  );
  const scarce = sealedTerms(
    "1",
    "500",
    tiers,
    token({ remainingForSale: "500" }),
    100n * 10n ** 18n,
  );
  assert.equal(scarce.ceiling, 500n * 10n ** 18n);
  assert.equal(scarce.valid, true);
  assert.equal((scarce.ceiling * 90n) / 100n, 450n * 10n ** 18n);
  assert.equal((scarce.ceiling * 95n) / 100n, 475n * 10n ** 18n);
  assert.equal((scarce.ceiling * 99n) / 100n, 495n * 10n ** 18n);
  assert.equal(
    sealedTerms(
      "1",
      "500.000000000000000001",
      tiers,
      token({ remainingForSale: "500" }),
      100n * 10n ** 18n,
    ).valid,
    false,
  );
  const fullCap = sealedTerms(
    "1",
    "1",
    tiers,
    token(),
    1000n * 10n ** 18n,
  );
  assert.equal(fullCap.ceiling, 0n);
  assert.equal(fullCap.capExceeded, true);
  assert.equal(fullCap.valid, false);
});
