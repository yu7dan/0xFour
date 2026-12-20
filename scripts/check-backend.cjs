const test = require("node:test");
const assert = require("node:assert/strict");
const fromBackend = require("node:module").createRequire(
  require.resolve("../backend/package.json"),
);
fromBackend("tsx/cjs");
const { History } = require("../backend/src/history.ts");
const { RelayQueue, QueueFull } = require("../backend/src/relay.ts");
const {
  assertChain,
  validateManifest,
} = require("../backend/src/deployment.ts");

const hashAt = async (n) => "a" + n;
const head = (number, branch = "a") => ({
  number,
  hash: branch + number,
  parentHash: branch + (number - 1),
});
const row = (blockNumber, index = 0, branch = "a") => ({
  blockNumber,
  index,
  blockHash: branch + blockNumber,
});

test("paginated history preserves old events, sorts and deduplicates logs, then scans only new blocks", async () => {
  const store = new History(1000);
  const ranges = [];
  const page = async (a, b) => {
    ranges.push([a, b]);
    return [row(b, 1), row(a), row(b, 1)];
  };
  const first = await store.read("market", 10, head(6013), hashAt, page);
  assert.equal(first.length, 14);
  assert.deepEqual(first[0], row(10));
  assert.deepEqual(
    ranges,
    Array.from({ length: 7 }, (_, i) => [
      10 + i * 1000,
      Math.min(1009 + i * 1000, 6013),
    ]),
  );
  first.reverse();
  const next = await store.read("market", 10, head(6016), hashAt, page);
  assert.deepEqual(ranges.at(-1), [6014, 6016]);
  assert.deepEqual(next[0], row(10));
  assert.equal(next.length, 16);
});
test("failed middle page does not advance cursor or appear as no trades", async () => {
  const store = new History(5);
  const page = async (a) => [row(a)];
  await store.read("trades", 1, head(5), hashAt, page);
  await assert.rejects(
    store.read("trades", 1, head(19), hashAt, async (a) => {
      if (a === 11) throw Error("RPC");
      return page(a);
    }),
    /RPC/,
  );
  assert.deepEqual(
    await store.read("trades", 1, head(19), hashAt, page),
    [1, 6, 11, 16].map((n) => row(n)),
  );
});
test("identical concurrent scans are shared and different filters stay independent", async () => {
  const store = new History();
  let calls = 0;
  const page = async () => [row(1, ++calls)];
  const read = (key) => store.read(key, 1, head(2), hashAt, page);
  const [a, b, c] = await Promise.all([
    read("exit"),
    read("exit"),
    read("reveal"),
  ]);
  assert.deepEqual(a, b);
  assert.notDeepEqual(b, c);
  assert.equal(calls, 2);
});
test("same height replacement, deeper reorg and chain reset invalidate stale events", async () => {
  const store = new History();
  for (const [n, b] of [
    [30, "a"],
    [30, "b"],
    [40, "c"],
    [5, "d"],
    [6, "e"],
  ]) {
    const events = await store.read(
      "pool",
      1,
      head(n, b),
      async (i) => b + i,
      async (a) => [row(a, 0, b)],
    );
    assert.deepEqual(events, [row(1, 0, b)]);
  }
});
test("inconsistent RPC pages and moving tips are rejected", async () => {
  const store = new History();
  assert.throws(() => new History(0));
  await assert.rejects(
    store.read("k", 1, head(2), hashAt, async () => [row(3)]),
    /range/,
  );
  await assert.rejects(
    store.read(
      "k",
      1,
      head(2),
      async () => "b2",
      async () => [],
    ),
    /Chain changed/,
  );
  assert.deepEqual(
    await store.read("k", 1, head(2), hashAt, async () => [row(2)]),
    [row(2)],
  );
});
test("one relay account serializes reveals and exits including confirmations", async () => {
  const queue = new RelayQueue();
  const events = [];
  const submit = (key) =>
    queue.run(key, async () => {
      events.push(key);
      await new Promise((resolve) => setImmediate(resolve));
      events.push("mined");
      return key;
    });
  assert.deepEqual(
    await Promise.all([submit("reveal"), submit("exit"), submit("reveal")]),
    ["reveal", "exit", "reveal"],
  );
  assert.deepEqual(events, ["reveal", "mined", "exit", "mined"]);
});
test("a rejected simulation frees capacity and does not poison later jobs", async () => {
  const queue = new RelayQueue(2);
  const failure = queue.run("bad", async () => {
    throw Error("invalid proof");
  });
  const ok = queue.run("next", async () => 1);
  const excess = queue.run("busy", async () => 2);
  assert.equal(
    queue.run("next", async () => 3),
    ok,
  );
  await Promise.all([
    assert.rejects(failure, /invalid proof/),
    assert.rejects(excess, QueueFull),
  ]);
  assert.equal(await ok, 1);
  assert.equal(await queue.run("bad", async () => 4), 4);
});
function fixture() {
  const addr = (n) => "0x" + n.toString(16).padStart(40, "0");
  const fields =
    "registry core tools feeRouter wrappedNative router zkVerifier validator curveImpl tradeImpl migrateImpl customDataImpl".split(
      " ",
    );
  return {
    chainId: 31337,
    rpcUrl: "http://127.0.0.1:8545",
    deployBlock: 100,
    presetId: "900040001",
    signerAddress: addr(99),
    addresses: Object.fromEntries(fields.map((key, i) => [key, addr(i + 1)])),
  };
}
test("local and testnet manifests are never interchangeable", () => {
  const m = fixture();
  validateManifest(m, "local");
  assert.throws(() => validateManifest(m, "testnet"));
  m.chainId = 97;
  m.rpcUrl = "https://bsc-testnet.publicnode.com";
  validateManifest(m, "testnet");
  assert.throws(() => validateManifest(m, "local"));
  delete m.addresses.migrateImpl;
  assert.throws(() => validateManifest(m, "testnet"), /migrateImpl/);
});
test("reject unexpected networks, URLs, block cursors, preset and conflicting addresses", () => {
  const m = fixture();
  for (const patch of [
    { chainId: 56 },
    { chainId: 4663 },
    { rpcUrl: "http://127.0.0.1:8545@example.com" },
    { rpcUrl: m.rpcUrl + "?token=x" },
    { deployBlock: -1 },
    { presetId: 1 },
    { addresses: { ...m.addresses, router: m.addresses.core } },
  ])
    assert.throws(() => validateManifest({ ...m, ...patch }, "local"));
});
test("recheck the live RPC chain before writing, even after a correct response", async () => {
  let chain = "0x7a69";
  const provider = {
    send: async (method, args) => {
      assert.equal(method, "eth_chainId");
      assert.deepEqual(args, []);
      return chain;
    },
  };
  await assertChain(provider, 31337);
  for (chain of ["0x38", "0x61", "0x1237", null])
    await assert.rejects(assertChain(provider, 31337), /mismatch/);
});

test("only a split testnet deployment can pin a separate owner", () => {
  const local = fixture();
  const ownerAddress = "0x" + "a".repeat(40);
  assert.throws(() => validateManifest({ ...local, ownerAddress }, "local"));
  const live = {
    ...local,
    chainId: 97,
    rpcUrl: "https://bsc-testnet.publicnode.com",
    ownerAddress,
    treasury: ownerAddress,
  };
  validateManifest(live, "testnet");
  for (const patch of [
    { ownerAddress: null },
    { ownerAddress: live.signerAddress },
    { ownerAddress: "0x" + "0".repeat(40) },
    { treasury: live.signerAddress },
    { deployer: live.signerAddress },
  ]) assert.throws(() => validateManifest({ ...live, ...patch }, "testnet"));
});
