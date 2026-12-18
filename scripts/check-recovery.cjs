// Offline restart and loss-of-reply scenarios. No wallet or network required.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const backend = require("node:module").createRequire(
  require.resolve("../backend/package.json"),
);
backend("tsx/cjs");
const { ethers: e } = backend("ethers");
const {
  RelayJournal,
  RelayPending,
} = require("../backend/src/relayJournal.ts");
const router = e.getAddress(e.toBeHex(9, 20));
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "order-restart-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const wallet = e.Wallet.createRandom(),
    file = path.join(dir, "97-" + wallet.address + ".json");
  wallet.populateTransaction = async (tx) => ({
    ...tx,
    gasPrice: 1n,
    gasLimit: 50000n,
    type: 0,
  });
  const state = {
    nonce: 0,
    pending: 0,
    balance: 100000n,
    chain: "0x61",
    calls: 0,
    block: "block-one",
  };
  const rpc = {
    send: async () => state.chain,
    getTransactionCount: async (_, tag) =>
      tag === "latest" ? state.nonce : state.pending,
    getBalance: async () => state.balance,
    getTransactionReceipt: async (hash) =>
      state.receipt?.hash === hash ? state.receipt : null,
    getBlock: async () => ({ hash: state.block }),
    broadcastTransaction: async (raw) => {
      const hash = e.keccak256(raw);
      state.calls++;
      state.hash = hash;
      const stored = JSON.parse(fs.readFileSync(file));
      assert.deepEqual(stored, { hash, nonce: state.nonce });
      assert.equal(fs.statSync(file).mode & 0o777, 0o600);
      assert.equal(e.Transaction.from(raw).from, wallet.address);
      if (state.drop) throw Error("Response lost");
      state.pending++;
      return { hash };
    },
    waitForTransaction: async () => {
      if (state.timeout) throw Error("No confirmation");
      mine(state.revert ? 0 : 1);
      return state.receipt;
    },
  };
  function mine(status = 1) {
    state.receipt = {
      status,
      hash: state.hash,
      from: wallet.address,
      to: router,
      blockHash: state.block,
      blockNumber: 42,
    };
    state.nonce++;
    state.pending = state.nonce;
  }
  return {
    state,
    file,
    mine,
    open: () => new RelayJournal(dir, rpc, wallet, 97, router),
  };
}
test("a lost RPC response leaves only a hash and nonce, and a restart cannot resend", async (t) => {
  const { state, open, file, mine } = fixture(t);
  state.drop = true;
  await assert.rejects(open().send("0x1234"), RelayPending);
  assert.ok(fs.existsSync(file));
  assert.equal(await open().status(), "paused");
  await assert.rejects(open().send("0x5678"), RelayPending);
  assert.equal(state.calls, 1);
  mine();
  state.drop = false;
  assert.equal(await open().status(), "ready");
  assert.equal((await open().send("0xabcd")).status, 1);
  assert.equal(state.calls, 2);
  assert.equal(state.nonce, 2);
  assert.ok(!fs.existsSync(file));
});
test("late, noncanonical, wrong router and lagging nonce receipts stay paused", async (t) => {
  const { state, open, mine } = fixture(t);
  state.timeout = true;
  await assert.rejects(open().send("0x12"), RelayPending);
  await assert.rejects(open().send("0x34"), RelayPending);
  mine();
  state.block = "another-block";
  assert.equal(await open().status(), "paused");
  state.block = "block-one";
  state.receipt.to = state.receipt.from;
  assert.equal(await open().status(), "paused");
  state.receipt.to = router;
  state.nonce = 0;
  state.pending = 0;
  assert.equal(await open().status(), "paused");
  assert.equal(state.calls, 1);
});
test("a confirmed revert releases the journal without reporting a fill", async (t) => {
  const { state, file, open } = fixture(t);
  state.revert = true;
  await assert.rejects(open().send("0xaa"), /reverted/);
  assert.ok(!fs.existsSync(file));
  assert.equal(await open().status(), "ready");
  state.revert = false;
  assert.equal((await open().send("0xbb")).status, 1);
});
test("wrong chain, insufficient funds, unowned pending nonce or corrupt journal prevent all broadcasts", async (t) => {
  const { state, open, file } = fixture(t);
  state.chain = "0x38";
  await assert.rejects(open().send("0xaa"), /mismatch/);
  state.chain = "0x61";
  state.balance = 0n;
  assert.equal(await open().status(), "unfunded");
  await assert.rejects(open().send("0xaa"), /budget/);
  state.balance = 100000n;
  state.pending = 7;
  await assert.rejects(open().send("0xaa"), RelayPending);
  state.pending = 0;
  fs.writeFileSync(file, "{");
  assert.equal(await open().status(), "paused");
  await assert.rejects(open().send("0xaa"), RelayPending);
  assert.equal(fs.readFileSync(file, "utf8"), "{");
  assert.equal(state.calls, 0);
});
test("concurrent journal reservations cannot both broadcast", async (t) => {
  const { state, open } = fixture(t);
  const jobs = await Promise.allSettled([
    open().send("0x11"),
    open().send("0x22"),
  ]);
  assert.equal(jobs.filter((j) => j.status === "fulfilled").length, 1);
  assert.equal(state.calls, 1);
});
