const { test } = require("node:test");
const assert = require("node:assert/strict");
const { ethers: e } = require("../web/node_modules/ethers");
const { parseRoute } = require("../web/src/lib/lifecycle.ts");
const {
  sealedTerms,
  durationSeconds,
  revealCalendar,
} = require("../web/src/lib/terms.ts");
const {
  checkedEvent,
  canRefund,
  checkRecord,
  revealInputs,
} = require("../web/src/lib/orderCheck.ts");
const addr = (n) => e.getAddress(e.toBeHex(n, 20));
const token = addr(1),
  committer = addr(2),
  recipient = addr(3),
  router = addr(4),
  wrapper = addr(5);
const id = e.id("order"),
  hash = e.id("commitment"),
  depositHash = e.id("transaction");
const amount = e.parseEther("0.05"),
  fee = amount / 50n;
const order = {
  id,
  token,
  committer,
  hash,
  depositHash,
  block: 42,
  status: 1,
  amount,
  wrapper,
  now: 200,
  revealEnd: 200,
};
const record = {
  token,
  router,
  commit: {
    id,
    hash,
    txHash: depositHash,
    blockNumber: 42,
    depositBnb: "0.05",
  },
};
const iface = new e.Interface([
  "event SealedRevealed(address indexed token,bytes32 indexed id,address indexed recipient,uint256 spent,uint256 bought,uint256 change)",
  "event ExpiredCommitmentRefunded(address indexed token,bytes32 indexed id,address indexed committer,uint256 refund,uint256 penalty)",
  "event RefundWrapped(address indexed token,bytes32 indexed id,address indexed recipient,address wrapper,uint256 amount,bool isPenalty)",
]);
function log(name, ...args) {
  return {
    address: router,
    ...iface.encodeEventLog(iface.getEvent(name), [token, id, ...args]),
  };
}
test("portfolio routes contain no order identifiers", () => {
  assert.equal(parseRoute("#/portfolio/lookup").view, "lookup");
  assert.equal(parseRoute("#/portfolio/launches").view, "creator");
  assert.equal(parseRoute("#/portfolio/lookup?hash=" + hash).view, "invalid");
});
test("refund controls require the payer and a pending order, starting exactly at expiry", () => {
  assert.ok(canRefund(order, committer));
  assert.ok(!canRefund(order, recipient));
  for (const patch of [{ status: 3 }, { status: 2 }, { now: 199 }])
    assert.ok(!canRefund({ ...order, ...patch }, committer));
});
test("only one event from the expected contract and commitment is accepted", () => {
  const ev = log("SealedRevealed", recipient, amount, 1n, 0n);
  const decode = (logs, i = id) =>
    checkedEvent(logs, router, "SealedRevealed", i);
  assert.equal(decode([ev]).tokensBought, 1n);
  assert.throws(() => decode([ev, ev]));
  assert.throws(() => decode([ev], hash));
  assert.throws(() => decode([{ ...ev, address: recipient }]));
});
test("public budget, change, recipient, status and order hash must reconcile", () => {
  const logs = [log("SealedRevealed", recipient, amount - fee, 100n, fee)];
  const reveal = {
    recipient,
    spentBnb: "0.049",
    tokens: e.formatEther(100n),
    refundBnb: "0.001",
    refundAsset: "BNB",
  };
  const verify = (patch, changes) =>
    checkRecord(
      { ...record, reveal: { ...reveal, ...patch } },
      { ...order, status: 2, ...changes },
      logs,
    );
  verify();
  for (const patch of [
    { recipient: committer },
    { spentBnb: "0.05" },
    { refundBnb: "0.0" },
    { refundAsset: "WBNB" },
    { tokens: "101" },
  ])
    assert.throws(() => verify(patch));
  for (const patch of [{ status: 3 }, { hash: id }, { block: 41 }])
    assert.throws(() => verify({}, patch));
});
test("wrapped fee cannot be mistaken for a wrapped refund and misdirected change fails", () => {
  const paid = log("ExpiredCommitmentRefunded", committer, amount - fee, fee);
  const penalty = log("RefundWrapped", recipient, wrapper, fee, true);
  const change = log("RefundWrapped", committer, wrapper, amount - fee, false);
  const verify = (refundAsset, logs) =>
    checkRecord(
      {
        ...record,
        expiryRefund: { refundAsset, refundBnb: "0.049", feeBnb: "0.001" },
      },
      { ...order, status: 3 },
      logs,
    );
  verify("BNB", [penalty, paid]);
  verify("WBNB", [penalty, change, paid]);
  assert.throws(() => verify("BNB", [change, paid]));
  assert.throws(() => verify("WBNB", [paid]));
  assert.throws(() =>
    verify("WBNB", [
      paid,
      log("RefundWrapped", recipient, wrapper, amount - fee, false),
    ]),
  );
});
test("deposit tiers, project minimum and cap use integer wei even across a one-wei boundary", () => {
  const terms = (input, min = "100") =>
    sealedTerms(input, min, ["0.05", "0.1", "2"], {
      initialPrice: "0.000001",
      remainingForSale: "800000",
      privacy: { maxPerParticipant: "160000" },
      maxBuyAmount: "200000",
      minPurchase: "100",
    });
  assert.equal(terms(".05").bucket, "0.05");
  assert.equal(terms(".050000000000000001").bucket, "0.1");
  assert.equal(terms(".049999999999999999").change, "0.000000000000000001");
  assert.equal(terms(".05", "50000.000000000000000001").tooHigh, true);
  assert.equal(terms(".05", "50000").valid, true);
  assert.equal(terms("1", "160001").tooHigh, true);
  for (const input of [
    "0.000099",
    "2.000000000000000001",
    "0.0100000000000000001",
    "-1",
    "1e-1",
    "Infinity",
    "",
  ])
    assert.equal(terms(input).valid, false);
});
test("duration presets and time-shifted reminder stay independent of receipt data", () => {
  assert.equal(durationSeconds("24", 3600), 86400);
  assert.equal(durationSeconds("5", 60), 300);
  for (const v of ["366", "0", "-1", "1.5", "1e3"])
    assert.equal(durationSeconds(v, 86400), 0);
  const ics = revealCalendar(190, 490, 100, 60, crypto.randomUUID(), false);
  assert.match(ics, /DTSTART:19700101T000130Z\r\nDTEND:19700101T000630Z/);
  assert.doesNotMatch(ics, /0x[0-9a-f]{40}|BNB|https?:|secret|wallet/i);
  assert.throws(() =>
    revealCalendar(190, 490, 100, 390, crypto.randomUUID(), true),
  );
});
test("verified one-time exits match the destination, raw balance, minimum output and exact fee", () => {
  const { checkExit } = require("../web/src/lib/orderCheck.ts");
  const events = new e.Interface([
    "event StealthExited(address indexed token,address indexed stealthOwner,address indexed payoutRecipient,uint256 tokenAmount,uint256 bnbOut,uint256 relayerFee,bool withdrewRawTokens)",
  ]);
  const event = (net, fee, raw = false) => ({
    address: router,
    ...events.encodeEventLog("StealthExited", [
      token,
      committer,
      recipient,
      amount,
      net,
      fee,
      raw,
    ]),
  });
  const order = {
    token,
    stealthOwner: committer,
    payoutRecipient: recipient,
    amount: String(amount),
    relayerFeeBps: 50,
    minBnbOut: "10000",
    withdrawRawTokens: false,
  };
  const verify = (ev, patch) => checkExit({ ...order, ...patch }, [ev], router);
  const sale = event(9950, 50);
  assert.equal(verify(sale).net, e.formatEther(9950n));
  for (const patch of [
    { payoutRecipient: committer },
    { minBnbOut: "10001" },
    { withdrawRawTokens: true },
    { amount: "1" },
  ])
    assert.throws(() => verify(sale, patch));
  assert.throws(() => verify(event(9900, 100)));
  assert.equal(
    verify(event(0, 0, true), {
      withdrawRawTokens: true,
      minBnbOut: "0",
      relayerFeeBps: 0,
    }).net,
    "0.05",
  );
});

test("reveal proof inputs bind the original order, recipient and commitment preimage", () => {
  const iface = new e.Interface([
    "function revealAndBuy(bytes32,address,uint256,uint256,bytes32,(bytes32,uint256[2],uint256[2][2],uint256[2]),bytes,bytes1)",
  ]);
  const salt = e.id("test-only");
  const o = {
    ...order,
    root: e.toBeHex(41, 32),
    hash: e.keccak256(
      e.AbiCoder.defaultAbiCoder().encode(
        ["address", "address", "uint256", "uint256", "bytes32"],
        [token, recipient, amount, 5n, salt],
      ),
    ),
  };
  const encode = (spend = amount, min = 5n, nonce = salt) =>
    iface.encodeFunctionData("revealAndBuy", [
      id,
      recipient,
      spend,
      min,
      nonce,
      [
        e.toBeHex(42, 32),
        [1, 2],
        [
          [3, 4],
          [5, 6],
        ],
        [7, 8],
      ],
      "0x",
      "0x00",
    ]);
  const data = encode();
  assert.deepEqual(revealInputs(o, recipient, data), {
    a: ["1", "2"],
    b: [
      ["3", "4"],
      ["5", "6"],
    ],
    c: ["7", "8"],
    signals: ["41", "1", "42", "3"],
  });
  for (const modified of [
    encode(amount + 1n),
    encode(amount, 6n),
    encode(amount, 5n, e.ZeroHash),
    "0x",
  ]) {
    assert.throws(() => revealInputs(o, recipient, modified));
  }
  assert.throws(() => revealInputs(o, committer, data));
  assert.throws(() => revealInputs({ ...o, token: router }, recipient, data));
  assert.throws(() => revealInputs({ ...o, id: e.ZeroHash }, recipient, data));
});
