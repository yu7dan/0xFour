"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const ROOT = path.join(__dirname, "..");
const ROUTER = "0x385c033e75f8000461b00c7472f56a8c6ef100d9";
const TOPIC =
  "0x9c4a0c95f3fb9a6c213f4fef85e90938bc01a14735e7d8fb16b3d354b73aebc2";
const TX = "0x" + "11".repeat(32);
const OTHER = "0x" + "99".repeat(32);
const RECEIPT_BLOCK_HASH = "0x" + "22".repeat(32);
const HEAD_BLOCK_HASH = "0x" + "33".repeat(32);
const TOKEN = "0x" + "aa".repeat(20);
const COMMITTER = "0x" + "bb".repeat(20);
const COMMIT_ID = "0x" + "44".repeat(32);
const COMMIT_HASH = "0x" + "55".repeat(32);
const BUCKET = 10_000_000_000_000_000n;
const DEPOSITED_AT = 1700000000;
const RECEIPT_BLOCK = 149617841;
const HEAD_BLOCK = 149617900;

let loaded;
function load() {
  if (!loaded) {
    loaded = Promise.all([
      import(pathToFileURL(path.join(ROOT, "docs/live/order.mjs")).href),
      import(pathToFileURL(path.join(ROOT, "docs/verify-testnet.mjs")).href),
    ]).then(([order, verify]) => ({
      lookupOrder: order.lookupOrder,
      registration: verify.registration,
    }));
  }
  return loaded;
}

const hex = (n) => "0x" + n.toString(16);
const word = (a) => "0x" + a.slice(2).padStart(64, "0");
const wordNum = (n) => n.toString(16).padStart(64, "0");

function defaultLog(overrides = {}) {
  return {
    address: ROUTER,
    topics: [TOPIC, word(TOKEN), COMMIT_ID],
    data: "0x" + COMMIT_HASH.slice(2) + wordNum(BUCKET),
    ...overrides,
  };
}

function commitmentData({
  committer = COMMITTER,
  token = TOKEN,
  commitHash = COMMIT_HASH,
  bucket = BUCKET,
  depositedAt = DEPOSITED_AT,
  status = 1,
} = {}) {
  return (
    "0x" +
    [
      word(committer).slice(2),
      word(token).slice(2),
      commitHash.slice(2),
      wordNum(bucket),
      wordNum(BigInt(depositedAt)),
      wordNum(BigInt(status)),
    ].join("")
  );
}

function defaultReceipt() {
  return {
    status: "0x1",
    transactionHash: TX,
    from: "0x" + "cc".repeat(20),
    to: ROUTER,
    blockHash: RECEIPT_BLOCK_HASH,
    blockNumber: hex(RECEIPT_BLOCK),
    logs: [defaultLog()],
  };
}

const defaultHead = () => ({
  number: hex(HEAD_BLOCK),
  hash: HEAD_BLOCK_HASH,
});
const defaultReceiptBlock = () => ({
  number: hex(RECEIPT_BLOCK),
  hash: RECEIPT_BLOCK_HASH,
});

function makeRead(options = {}) {
  const calls = [];
  const read = async (method, params) => {
    calls.push({ method, params });
    if (options.onCall) {
      const custom = options.onCall(method, params, calls);
      if (custom !== undefined) return custom;
    }
    if (method === "eth_getTransactionReceipt")
      return options.receipt === undefined
        ? defaultReceipt()
        : options.receipt;
    if (method === "eth_getBlockByNumber") {
      const tag = String(params?.[0] ?? "").toLowerCase();
      if (tag === "latest")
        return options.head === undefined ? defaultHead() : options.head;
      if (tag === hex(RECEIPT_BLOCK))
        return options.receiptBlock === undefined
          ? defaultReceiptBlock()
          : options.receiptBlock;
      if (tag === hex(HEAD_BLOCK))
        return options.headAfter === undefined
          ? options.head === undefined
            ? defaultHead()
            : options.head
          : options.headAfter;
      return null;
    }
    if (method === "eth_call")
      return options.commitment === undefined
        ? commitmentData()
        : options.commitment;
    return null;
  };
  read.calls = calls;
  return read;
}

test("lookupOrder returns verified commitment data", async () => {
  const { lookupOrder, registration } = await load();
  const read = makeRead();
  const order = await lookupOrder(TX, read);

  assert.deepEqual(order, {
    token: TOKEN,
    commitId: COMMIT_ID,
    payer: COMMITTER,
    bucket: "0.01",
    status: 1,
    depositedAt: DEPOSITED_AT,
    block: RECEIPT_BLOCK,
    checkedAt: HEAD_BLOCK,
  });
  assert.notEqual(order.payer, defaultReceipt().from);
  assert.equal(read.calls[0].method, "eth_getTransactionReceipt");
  assert.deepEqual(read.calls[0].params, [TX]);

  const call = read.calls.find((item) => item.method === "eth_call");
  assert.ok(call);
  assert.equal(
    call.params[0].to.toLowerCase(),
    registration.router.toLowerCase(),
  );
  assert.equal(call.params[0].data, "0x839df945" + COMMIT_ID.slice(2));
  assert.equal(call.params[1], hex(HEAD_BLOCK));
});

test("lookupOrder reports status and exact bucket without exponent", async () => {
  const { lookupOrder } = await load();
  for (const [status, bucket, expected] of [
    [2, 500_000_000_000_000_000n, "0.5"],
    [3, 2_000_000_000_000_000_000n, "2"],
    [1, 1n, "0.000000000000000001"],
  ]) {
    const read = makeRead({
      receipt: {
        ...defaultReceipt(),
        logs: [
          defaultLog({
            data: "0x" + COMMIT_HASH.slice(2) + wordNum(bucket),
          }),
        ],
      },
      commitment: commitmentData({ status, bucket }),
    });
    const order = await lookupOrder(TX, read);
    assert.equal(order.status, status);
    assert.equal(order.bucket, expected);
  }
});

test("lookupOrder rejects commitment mismatches", async () => {
  const { lookupOrder } = await load();
  for (const commitment of [
    commitmentData({ token: "0x" + "12".repeat(20) }),
    commitmentData({ commitHash: "0x" + "66".repeat(32) }),
    commitmentData({ bucket: 500_000_000_000_000_000n }),
    commitmentData({ status: 0 }),
  ]) {
    await assert.rejects(
      lookupOrder(TX, makeRead({ commitment })),
      /mismatch|status/i,
    );
  }
});

test("lookupOrder rejects the wrong router", async () => {
  const { lookupOrder } = await load();
  const wrong = "0x" + "dd".repeat(20);

  await assert.rejects(
    lookupOrder(
      TX,
      makeRead({ receipt: { ...defaultReceipt(), to: wrong } }),
    ),
    /router/i,
  );
  await assert.rejects(
    lookupOrder(
      TX,
      makeRead({
        receipt: { ...defaultReceipt(), logs: [defaultLog({ address: wrong })] },
      }),
    ),
    /SealedCommitted/,
  );
});

test("lookupOrder rejects invalid hashes without RPC", async () => {
  const { lookupOrder } = await load();
  for (const bad of [
    "0x123",
    "abc",
    "",
    null,
    undefined,
    "0x" + "zz".repeat(32),
  ]) {
    const read = makeRead();
    await assert.rejects(lookupOrder(bad, read), /Invalid transaction hash/);
    assert.equal(read.calls.length, 0);
  }
});

test("lookupOrder rejects duplicate SealedCommitted events", async () => {
  const { lookupOrder } = await load();
  const log = defaultLog();
  const receipt = { ...defaultReceipt(), logs: [log, { ...log }] };
  await assert.rejects(
    lookupOrder(TX, makeRead({ receipt })),
    /duplicate/i,
  );
});

test("lookupOrder rejects canonical block mismatches", async () => {
  const { lookupOrder } = await load();
  await assert.rejects(
    lookupOrder(
      TX,
      makeRead({
        receiptBlock: { ...defaultReceiptBlock(), hash: OTHER },
      }),
    ),
    /canonical/i,
  );
  await assert.rejects(
    lookupOrder(
      TX,
      makeRead({
        headAfter: { ...defaultHead(), hash: OTHER },
      }),
    ),
    /canonical/i,
  );
});

test("lookupOrder rejects failed, unrelated or unavailable data", async () => {
  const { lookupOrder } = await load();
  await assert.rejects(
    lookupOrder(
      TX,
      makeRead({ receipt: { ...defaultReceipt(), status: "0x0" } }),
    ),
    /failed/i,
  );
  await assert.rejects(
    lookupOrder(
      TX,
      makeRead({ receipt: { ...defaultReceipt(), transactionHash: OTHER } }),
    ),
    /does not match transaction/,
  );
  await assert.rejects(
    lookupOrder(TX, makeRead({ receipt: null })),
    /Receipt unavailable/,
  );
  await assert.rejects(
    lookupOrder(TX, makeRead({ commitment: "0x" })),
    /Commitment unavailable/,
  );
});
