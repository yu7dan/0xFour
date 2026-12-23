const { test } = require("node:test");
const assert = require("node:assert/strict");
const { ethers: e } = require("../web/node_modules/ethers");
const { parseRoute } = require("../web/src/lib/lifecycle.ts");
const {
  buildOrderQueue,
  filterOrderQueue,
  formatExactBnb,
  parseExactBnb,
} = require("../web/src/lib/orderQueue.ts");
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

const { reviewTrade, fresh, verifyTrade } = require("../web/src/lib/trade.ts");
const tradeInfo = {
  addresses: { core: addr(10), router, wrappedNative: wrapper },
  pcsRouter: addr(11),
};
const tradeEvents = new e.Interface([
  "event TradeExecuted(address indexed token,address indexed trader,uint256 indexed presetId,bool isBuy,address quoteAsset,address vault,uint256 requestedTokenAmount,uint256 tokenAmount,uint256 curveQuoteAmount,uint256 traderQuoteAmount,uint256 lastPrice,uint256 slippageLimit,uint256 protocolFee,uint256 taxFee,uint256 devFee,uint256 antiSniperFee,uint256 totalRaised,uint256 remainingForSale)",
  "event StealthAnnouncement(address indexed token,address indexed stealthRecipient,bytes ephemeralPubKey,bytes1 indexed viewTag,uint256 tokenAmount)",
  "event Swap(address indexed sender,uint amount0In,uint amount1In,uint amount0Out,uint amount1Out,address indexed to)",
  "event Withdrawal(address indexed src,uint wad)",
  "event Deposit(address indexed dst,uint wad)",
  "event Transfer(address indexed from,address indexed to,uint value)",
]);
function eventAt(address, name, ...values) {
  return {
    address,
    ...tradeEvents.encodeEventLog(tradeEvents.getEvent(name), values),
  };
}
function tradeFixture(
  sell = false,
  pair = null,
  oneTime = undefined,
  asset = token,
) {
  const core = tradeInfo.addresses.core,
    pcs = tradeInfo.pcsRouter;
  const trade = reviewTrade(
    {
      sell,
      input: sell ? 300n : 105n,
      output: sell ? 95n : 300n,
      fee: 5n,
      at: 1000,
    },
    100n,
  );
  const context = { trader: committer, token: asset, hash, pair, oneTime };
  const wallet = oneTime ? router : committer;
  const vault = pair ?? addr(29);
  const logs = [
    eventAt(
      asset,
      "Transfer",
      sell ? wallet : vault,
      sell ? vault : wallet,
      300n,
    ),
  ];
  if (!pair) {
    logs.push(
      eventAt(
        core,
        "TradeExecuted",
        asset,
        wallet,
        900040001n,
        !sell,
        wrapper,
        vault,
        300n,
        300n,
        100n,
        sell ? 95n : 105n,
        1n,
        sell ? trade.minimum : trade.input,
        2n,
        0n,
        3n,
        0n,
        500n,
        500n,
      ),
    );
    if (oneTime)
      logs.push(
        eventAt(
          router,
          "StealthAnnouncement",
          asset,
          oneTime,
          "0x02",
          "0x01",
          300n,
        ),
      );
  } else {
    const first = BigInt(asset) < BigInt(wrapper);
    const ins = sell ? [300n, 0n] : [0n, 105n],
      outs = sell ? [0n, 95n] : [300n, 0n];
    logs.push(
      eventAt(
        pair,
        "Swap",
        pcs,
        ...(first ? ins : ins.reverse()),
        ...(first ? outs : outs.reverse()),
        sell ? pcs : wallet,
      ),
    );
    logs.push(
      eventAt(wrapper, sell ? "Withdrawal" : "Deposit", pcs, sell ? 95n : 105n),
    );
  }
  const receipt = {
    from: committer,
    to: pair ? pcs : oneTime ? router : core,
    hash,
    status: 1,
    fee: 1n,
    blockNumber: 42,
    logs,
  };
  return { trade, context, receipt };
}
test("review snapshots the minimum, rejects dust and expires without changing the price", () => {
  const quote = { input: 10n, output: 1001n, fee: 0n, sell: false, at: 1000 };
  const reviewed = reviewTrade(quote, 50n);
  quote.output = 800n;
  assert.equal(reviewed.minimum, 995n);
  assert.equal(reviewed.output, 1001n);
  assert(fresh(reviewed, 60999));
  assert(!fresh(reviewed, 61000));
  assert(!fresh(reviewed, 999));
  for (const bps of [-1n, 10000n]) assert.throws(() => reviewTrade(quote, bps));
  assert.throws(() => reviewTrade({ ...quote, output: 1n }, 100n));
});
test("curve and V2 receipts check both directions, both reserve orders, transfers, fees and slippage", () => {
  for (const pair of [null, addr(12)])
    for (const sell of [true, false])
      for (const asset of [token, addr(30)]) {
        const { trade, context, receipt } = tradeFixture(
          sell,
          pair,
          undefined,
          asset,
        );
        const fill = verifyTrade(tradeInfo, trade, context, receipt);
        assert.equal(fill.spent, trade.input);
        assert.equal(fill.received, trade.output);
        assert.equal(fill.fee, pair ? undefined : 5n);
        for (const patch of [
          { from: recipient },
          { status: 0 },
          { to: recipient },
          { hash: id },
          { logs: receipt.logs.slice(1) },
          { logs: receipt.logs.slice(0, -1) },
          { logs: [...receipt.logs, receipt.logs[0]] },
        ]) {
          assert.throws(() =>
            verifyTrade(tradeInfo, trade, context, { ...receipt, ...patch }),
          );
        }
        for (const patch of [
          { minimum: trade.output + 1n },
          { input: trade.input - 1n },
          { sell: !sell },
        ])
          assert.throws(() =>
            verifyTrade(tradeInfo, { ...trade, ...patch }, context, receipt),
          );
      }
});
test("a one-time buy is credited only with a matching router announcement", () => {
  const { trade, context, receipt } = tradeFixture(false, null, recipient);
  assert.equal(
    verifyTrade(tradeInfo, trade, context, receipt).oneTime,
    recipient,
  );
  assert.throws(() =>
    verifyTrade(tradeInfo, trade, { ...context, oneTime: committer }, receipt),
  );
  assert.throws(() =>
    verifyTrade(tradeInfo, trade, context, {
      ...receipt,
      logs: receipt.logs.slice(0, -1),
    }),
  );
});

test("last curve fill keeps its original venue and unused budget when liquidity migrates", () => {
  const { trade, context, receipt } = tradeFixture();
  const core = tradeInfo.addresses.core;
  const original = tradeEvents.decodeEventLog(
    "TradeExecuted",
    receipt.logs[1].data,
    receipt.logs[1].topics,
  );
  const fields = [...original];
  fields[11] = 500n;
  receipt.logs[1] = eventAt(core, "TradeExecuted", ...fields);
  receipt.logs.push(eventAt(token, "Transfer", addr(29), addr(12), 600n));
  const fill = verifyTrade(
    tradeInfo,
    { ...trade, input: 500n },
    context,
    receipt,
  );
  assert.equal(fill.venue, "curve");
  assert.equal(fill.spent, 105n);
  assert.equal(fill.unspent, 395n);
  assert.equal(fill.received, 300n);
  assert.throws(() => verifyTrade(tradeInfo, trade, context, receipt));
});

test("stalled market reads time out, release paired requests and allow recovery", async () => {
  const { marketReader } = require("../web/src/lib/marketRead.ts");
  const reader = marketReader(15);
  const first = reader.begin();
  assert.equal(reader.busy(), true);
  const replacement = reader.begin();
  assert.equal(first.signal.aborted, true);
  first.finish();
  assert.equal(first.current(), false);
  assert.equal(replacement.current(), true);
  await new Promise(resolve => replacement.signal.addEventListener("abort", resolve, { once: true }));
  assert.equal(replacement.current(), true); // timeout is reportable
  replacement.finish();
  assert.equal(reader.busy(), false);
  const recovered = reader.begin();
  assert.equal(recovered.signal.aborted, false);
  recovered.finish();
  assert.equal(recovered.signal.aborted, true);
  const abandoned = reader.begin();
  reader.cancel();
  assert.equal(abandoned.current(), false);
  assert.equal(abandoned.signal.aborted, true);
  abandoned.finish();
});

test("order queue phases respect exact commit and reveal block boundaries", () => {
  const privacy = (patch = {}) => ({
    commitEnd: 100,
    revealEnd: 200,
    lifecyclePhase: 1,
    ...patch,
  });
  const qToken = (address, patch) => ({ address, symbol: "Q", privacy: privacy(patch) });
  const a = addr(101);
  const token = qToken(a);
  const receipt = {
    tokenAddress: a,
    tokenSymbol: "Q",
    commitId: e.id("boundary"),
    commitHash: e.id("boundary-hash"),
    committer,
    bucketBnb: "0.05",
    actualSpendBnb: "0.05",
    createdAt: 1,
  };
  const statuses = { [receipt.commitId]: 1 };
  const phaseAt = (block, tok = token) =>
    buildOrderQueue([receipt], [tok], statuses, block).items[0];
  assert.equal(phaseAt(99).phase, "waiting");
  assert.equal(phaseAt(99).deadline, 100);
  assert.equal(phaseAt(100).phase, "reveal");
  assert.equal(phaseAt(199).phase, "reveal");
  assert.equal(phaseAt(199).deadline, 200);
  assert.equal(phaseAt(200).phase, "refund");
  assert.equal(phaseAt(200).deadline, 200);
  const soldOut = qToken(a, { lifecyclePhase: 3 });
  assert.equal(phaseAt(150, soldOut).phase, "soldOut");
  assert.equal(phaseAt(200, soldOut).phase, "refund");
});

test("order queue keeps unknown and stale states distinct from zero amounts", () => {
  const a = addr(102);
  const token = {
    address: a,
    symbol: "Q",
    privacy: { commitEnd: 100, revealEnd: 200, lifecyclePhase: 1 },
  };
  const base = (n) => ({
    tokenAddress: a,
    tokenSymbol: "Q",
    commitId: e.id("unknown-" + n),
    commitHash: e.id("unknown-hash-" + n),
    committer,
    bucketBnb: "0.05",
    actualSpendBnb: "0.05",
    createdAt: n,
  });
  const checking = base(1);
  const unconfirmed = base(2);
  const unavailable = base(3);
  const statuses = {
    [unconfirmed.commitId]: 0,
    [unavailable.commitId]: -1,
  };
  const q = buildOrderQueue(
    [checking, unconfirmed, unavailable],
    [token],
    statuses,
    100,
  );
  assert.equal(q.items.length, 3);
  assert.ok(
    q.items.every(
      (item) =>
        item.phase === "unknown" &&
        !item.confirmed &&
        item.amount === null &&
        item.deadline === null,
    ),
  );
  assert.equal(q.phases.unknown.count, 3);
  assert.equal(q.phases.unknown.amount, null);
  assert.equal(q.totals.unknownCount, 3);
  assert.equal(q.totals.confirmedCount, 0);
  assert.equal(q.totals.amount, null);
  const missingToken = base(4);
  const stale = buildOrderQueue(
    [missingToken],
    [],
    { [missingToken.commitId]: 1 },
    100,
  );
  assert.equal(stale.items[0].state, "unavailable");
  assert.equal(stale.items[0].phase, "unknown");
  const confirmed = base(5);
  const mixed = buildOrderQueue(
    [confirmed, unavailable],
    [token],
    { [confirmed.commitId]: 1, [unavailable.commitId]: -1 },
    100,
  );
  assert.equal(mixed.totals.amount, "0.05");
  assert.equal(mixed.totals.unknownCount, 1);
  assert.equal(mixed.phases.unknown.amount, null);
});

test("order queue deduplicates repeated, draft and recovered receipts", () => {
  const a = addr(103);
  const token = {
    address: a,
    symbol: "Q",
    privacy: { commitEnd: 100, revealEnd: 200, lifecyclePhase: 1 },
  };
  const receipt = {
    tokenAddress: a,
    tokenSymbol: "Q",
    commitId: e.id("dup-id"),
    commitHash: e.id("dup-hash"),
    depositTx: e.id("dup-tx"),
    committer,
    bucketBnb: "0.1",
    actualSpendBnb: "0.1",
    createdAt: 1,
  };
  const statuses = { [receipt.commitId]: 1 };
  const q = buildOrderQueue([receipt, { ...receipt }, { ...receipt }], [token], statuses, 100);
  assert.equal(q.items.length, 1);
  assert.equal(q.totals.amount, "0.1");
  const draft = {
    ...receipt,
    commitId: e.id("draft-hash"),
    commitHash: e.id("draft-hash"),
    depositTx: undefined,
    bucketBnb: "0.2",
    actualSpendBnb: "0.2",
  };
  const recovered = {
    ...draft,
    commitId: e.id("recovered-id"),
    depositTx: e.id("recovered-tx"),
  };
  const q2 = buildOrderQueue(
    [draft, recovered],
    [token],
    { [draft.commitId]: -1, [recovered.commitId]: 1 },
    100,
  );
  assert.equal(q2.items.length, 1);
  assert.equal(q2.items[0].receipt.commitId, recovered.commitId);
  assert.equal(q2.totals.amount, "0.2");
});

test("order queue sorts each phase by deadline urgency and totals only confirmed pending deposits", () => {
  const mkToken = (n, patch) => ({
    address: addr(110 + n),
    symbol: "T" + n,
    privacy: {
      commitEnd: 100,
      revealEnd: 200,
      lifecyclePhase: 1,
      ...patch,
    },
  });
  const mkReceipt = (n, token, bucketBnb = "0.05") => ({
    tokenAddress: token.address,
    tokenSymbol: token.symbol,
    commitId: e.id("sort-" + n),
    commitHash: e.id("sort-hash-" + n),
    committer,
    bucketBnb,
    actualSpendBnb: bucketBnb,
    createdAt: n,
  });
  const revealLate = mkToken(1, { commitEnd: 100, revealEnd: 300 });
  const revealSoon = mkToken(2, { commitEnd: 90, revealEnd: 250 });
  const revealFirst = mkToken(3, { commitEnd: 80, revealEnd: 200 });
  const waitingLate = mkToken(4, { commitEnd: 120, revealEnd: 400 });
  const waitingSoon = mkToken(5, { commitEnd: 110, revealEnd: 400 });
  const refundLate = mkToken(6, { commitEnd: 50, revealEnd: 90 });
  const refundSoon = mkToken(7, { commitEnd: 50, revealEnd: 80 });
  const soldLate = mkToken(8, { commitEnd: 50, revealEnd: 300, lifecyclePhase: 3 });
  const soldSoon = mkToken(9, { commitEnd: 50, revealEnd: 250, lifecyclePhase: 3 });
  const unknownToken = mkToken(10, { commitEnd: 100, revealEnd: 200 });
  const items = [
    mkReceipt(1, revealLate, "0.01"),
    mkReceipt(2, revealSoon, "0.05"),
    mkReceipt(3, revealFirst, "0.5"),
    mkReceipt(4, waitingLate, "0.1"),
    mkReceipt(5, waitingSoon, "0.2"),
    mkReceipt(6, refundLate, "1"),
    mkReceipt(7, refundSoon, "2"),
    mkReceipt(8, soldLate, "0.01"),
    mkReceipt(9, soldSoon, "0.05"),
    mkReceipt(10, unknownToken, "0.5"),
  ];
  const tokens = [
    revealLate,
    revealSoon,
    revealFirst,
    waitingLate,
    waitingSoon,
    refundLate,
    refundSoon,
    soldLate,
    soldSoon,
    unknownToken,
  ];
  const statuses = {};
  for (const r of items.slice(0, 9)) statuses[r.commitId] = 1;
  const q = buildOrderQueue(items, tokens, statuses, 100);
  assert.deepEqual(
    filterOrderQueue(q, "reveal").map((x) => x.deadline),
    [200, 250, 300],
  );
  assert.deepEqual(
    filterOrderQueue(q, "refund").map((x) => x.deadline),
    [80, 90],
  );
  assert.deepEqual(
    filterOrderQueue(q, "waiting").map((x) => x.deadline),
    [110, 120],
  );
  assert.deepEqual(
    filterOrderQueue(q, "soldOut").map((x) => x.deadline),
    [250, 300],
  );
  assert.deepEqual(
    q.items.map((x) => x.phase),
    [
      "reveal",
      "reveal",
      "reveal",
      "refund",
      "refund",
      "waiting",
      "waiting",
      "soldOut",
      "soldOut",
      "unknown",
    ],
  );
  assert.equal(filterOrderQueue(q, "unknown").length, 1);
  assert.equal(filterOrderQueue(q, "all").length, 10);
  assert.equal(q.totals.amount, "3.92");
  assert.equal(q.totals.confirmedCount, 9);
  assert.equal(q.totals.unknownCount, 1);
  assert.equal(q.totals.actionableCount, 5);
  assert.equal(q.phases.unknown.amount, null);
  assert.equal(formatExactBnb(parseExactBnb("0.010000000000000001")), "0.010000000000000001");
  assert.equal(parseExactBnb("0.0000000000000000001"), null);
});

test("only matching, renderable project snapshots can resume the trading form", () => {
  const { validMarketPage, validProject } = require("../web/src/lib/marketRead.ts");
  const { ts, markets } = require("../docs/markets/fork.json");
  const page = { tokens: markets.map((m) => m.token), blockTimestamp: ts };
  assert.equal(validMarketPage(page), true);
  assert.equal(validMarketPage({ ...page, tokens: [] }), true);
  for (const tokens of [null, {}, [null], [{ address: page.tokens[0].address }]])
    assert.equal(validMarketPage({ ...page, tokens }), false);
  for (const market of markets) {
    const snapshot = { ...market, blockTimestamp: ts, activity: [] };
    const addr = market.token.address.toLowerCase();
    assert.equal(validProject(snapshot, addr), true);
    assert.equal(validProject(snapshot, "0x" + "f".repeat(40)), false);
    for (const patch of [
      { token: null },
      { token: { ...market.token, privacy: { lifecyclePhase: 10 } } },
      { blockTimestamp: 0 },
      { activity: null },
      { candles: {} },
    ]) assert.equal(validProject({ ...snapshot, ...patch }, addr), false);
  }
});
