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
  checkDeposit,
  recoverDeposit,
  checkRefundTerms,
  checkedRefund,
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
  "event SealedCommitted(address indexed token,bytes32 indexed id,bytes32 hash,uint256 amount)",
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
    "event SealedCommitted(address indexed token,bytes32 indexed id,bytes32 hash,uint256 amount)",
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

const savedOrder = {
  committer,
  tokenAddress: token,
  commitHash: hash,
  bucketBnb: "0.05",
};
test("deposit confirmation binds payer, transaction, contract and the reviewed amount to a single order", () => {
  const event = log("SealedCommitted", hash, amount);
  const r = {
    status: 1,
    from: committer,
    to: router,
    hash: depositHash,
    logs: [event],
  };
  assert.equal(checkDeposit(router, savedOrder, depositHash, r), id);
  for (const bad of [
    { status: 0 },
    { from: recipient },
    { to: token },
    { hash: id },
    { logs: [] },
    { logs: [event, event] },
    { logs: [{ ...event, address: token }] },
  ])
    assert.throws(() =>
      checkDeposit(router, savedOrder, depositHash, { ...r, ...bad }),
    );
  for (const patch of [
    { tokenAddress: recipient },
    { commitHash: id },
    { bucketBnb: "0.01" },
  ])
    assert.throws(() =>
      checkDeposit(router, { ...savedOrder, ...patch }, depositHash, r),
    );
});
test("a stored refund stops before signing when the payer, chain record or fee changes", () => {
  const c = {
    status: 1n,
    committer,
    commitHash: hash,
    token,
    bucketAmount: amount,
  };
  const run = (patch = {}, wallet = committer, bps = 200n) =>
    checkRefundTerms(savedOrder, { ...c, ...patch }, wallet, 200n, bps);
  run();
  for (const patch of [
    { status: 2n },
    { status: 3n },
    { committer: recipient },
    { commitHash: id },
    { token: router },
    { bucketAmount: amount - 1n },
  ])
    assert.throws(() => run(patch));
  assert.throws(() => run({}, recipient));
  assert.throws(() => run({}, committer, 201n));
});
test("receipt shows actual native or wrapped refund and rejects unbalanced or mismatched transfers", () => {
  const event = log("ExpiredCommitmentRefunded", committer, amount - fee, fee);
  const wrapped = log("RefundWrapped", committer, wrapper, amount - fee, false);
  assert.equal(checkedRefund(router, order, [event]), "0.049 BNB");
  assert.equal(checkedRefund(router, order, [event, wrapped]), "0.049 WBNB");
  for (const logs of [
    [event, event],
    [event, wrapped, wrapped],
    [log("ExpiredCommitmentRefunded", recipient, amount - fee, fee)],
    [log("ExpiredCommitmentRefunded", committer, amount, fee)],
    [event, log("RefundWrapped", recipient, wrapper, amount - fee, false)],
  ])
    assert.throws(() => checkedRefund(router, order, logs));
});
test("calendar contains only a generic private event and non-overlapping start and closing alerts", () => {
  for (const zh of [true, false]) {
    const calendar = (length, now = 60) =>
      revealCalendar(200, 200 + length, 100, now, crypto.randomUUID(), zh);
    const data = calendar(300);
    assert.equal((data.match(/BEGIN:VALARM/g) || []).length, 2);
    assert.match(data, /TRIGGER:PT0S/);
    assert.match(data, /TRIGGER:PT200S/);
    assert.match(data, /CLASS:PRIVATE/);
    assert.match(data, /TRANSP:TRANSPARENT/);
    assert.doesNotMatch(
      data,
      /https?:|0x[0-9a-f]{40}|0[.]05|BNB|commitId|secret|ADDR/i,
    );
    assert.match(calendar(7200), /TRIGGER:PT6300S/);
    assert.equal(calendar(90).match(/BEGIN:VALARM/g).length, 1);
    assert.throws(() => calendar(300, 400));
  }
});
test("a result must match the saved order, budget, minimum, recipient and a unique outcome", () => {
  const { checkSavedRecord } = require("../web/src/lib/orderCheck.ts");
  const r = {
    ...savedOrder,
    commitId: id,
    stealthAddress: recipient,
    actualSpendBnb: "0.037",
    minTokensOutWei: e.parseEther("35000").toString(),
  };
  const reveal = { recipient, spentBnb: "0.036999", tokens: "36633" };
  const shown = { ...record, reveal };
  checkSavedRecord(r, shown);
  checkSavedRecord(r, { ...record, expiryRefund: {} });
  for (const bad of [
    record,
    { ...shown, expiryRefund: {} },
    { ...shown, token: router },
    { ...shown, commit: { ...record.commit, hash: id } },
    ...[
      { recipient: router },
      { tokens: "34999.99" },
      { spentBnb: "0.037000000000000001" },
    ].map((x) => ({ ...shown, reveal: { ...reveal, ...x } })),
  ])
    assert.throws(() => checkSavedRecord(r, bad));
});

test("recover a mined replacement or a missing wallet reply only from a matching router receipt", async () => {
  const replaced = e.id("original");
  const receipt = {
    status: 1,
    from: committer,
    to: router,
    hash: depositHash,
    logs: [log("SealedCommitted", hash, amount)],
  };
  const rpc = {
    getTransactionReceipt: async (tx) => (tx === depositHash ? receipt : null),
  };
  const found = { state: "confirmed", id, hash: depositHash };
  for (const original of [undefined, replaced])
    assert.deepEqual(
      await recoverDeposit(
        router,
        { ...savedOrder, depositTx: original },
        rpc,
        async () => depositHash,
      ),
      found,
    );
  assert.deepEqual(
    await recoverDeposit(
      router,
      { ...savedOrder, depositTx: depositHash },
      rpc,
      async () => assert.fail(),
    ),
    found,
  );
  assert.deepEqual(
    await recoverDeposit(
      router,
      { ...savedOrder, depositTx: replaced },
      rpc,
      async () => undefined,
    ),
    { state: "pending" },
  );
  receipt.from = recipient;
  await assert.rejects(
    recoverDeposit(router, savedOrder, rpc, async () => depositHash),
  );
});
test("reverted status requires the original transaction, amount and exact deposit call", async () => {
  const draft = { ...savedOrder, depositTx: depositHash };
  const receipt = {
    status: 0,
    from: committer,
    to: router,
    hash: depositHash,
    logs: [],
  };
  const tx = {
    ...receipt,
    value: amount,
    data: new e.Interface([
      "function commitOrder(address,bytes32)",
    ]).encodeFunctionData("commitOrder", [token, hash]),
  };
  const read = (patch = {}, r = draft) =>
    recoverDeposit(
      router,
      r,
      {
        getTransactionReceipt: async () => receipt,
        getTransaction: async () => ({ ...tx, ...patch }),
      },
      async () => depositHash,
    );
  assert.deepEqual(await read(), { state: "reverted" });
  for (const bad of [
    { from: recipient },
    { value: 0n },
    { hash: id },
    { to: token },
    { data: "0x" },
  ])
    await assert.rejects(read(bad));
  await assert.rejects(read({}, savedOrder));
});
