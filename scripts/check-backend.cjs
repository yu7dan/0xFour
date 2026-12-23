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

function rotationFixture() {
  const { plan } = require("./rotate-testnet.cjs");
  const original = { ...fixture(), chainId: 97, rpcUrl: "https://bsc-testnet.publicnode.com" };
  const online = "0x" + "1".repeat(40);
  const change = plan(original, online, false);
  const hash = "0x" + "2".repeat(64);
  const blockHash = "0x" + "3".repeat(64);
  const record = { hash, nonce: 4 };
  const receipt = { hash, blockHash, blockNumber: 100, status: 1 };
  const sent = { ...receipt, ...change.tx, nonce: 4, chainId: 97n, value: 0n };
  const node = {
    getTransactionCount: () => 4,
    getBalance: () => 100000000000000n,
    estimateGas: () => 45000n,
    call: () => "0x",
    getBlock: () => ({ hash: blockHash, timestamp: Math.floor(Date.now()/1000) }),
    getTransactionReceipt: () => receipt,
    getTransaction: () => sent,
  };
  return { original, online, change, record, receipt, sent, node };
}

test("rotation preserves deployment and rollback restores original signer", () => {
  const { plan } = require("./rotate-testnet.cjs");
  const { original, online, change } = rotationFixture();
  const back = plan(original, online, true);
  assert.equal(original.ownerAddress, undefined);
  assert.deepEqual(change.after, back.before);
  assert.deepEqual(back.after, original);
  assert.deepEqual(change.undo, back.tx);
  assert.equal(change.tx.from, back.tx.from);
  assert.throws(() => plan(original, original.signerAddress, false));
});

test("rotation requires two fresh matching nodes and a rollback reserve", async () => {
  const { preflight } = require("./rotate-testnet.cjs");
  const { change, node } = rotationFixture();
  const inspect = m => {
    assert.equal(m, change.before);
    return { blockNumber: 112 };
  };
  const request = await preflight([node, node], change, inspect);
  assert.equal(request.chainId, 97);
  assert.equal(request.nonce, 4);
  for (const patch of [
    { getTransactionCount: (_, tag) => tag === "pending" ? 5 : 4 },
    { getTransactionCount: () => 5 },
    { getBlock: () => ({ hash: "other", timestamp: Date.now()/1000 }) },
    { getBalance: () => 0n },
    { estimateGas: () => 100001n },
    { call: () => "0x01" },
  ]) await assert.rejects(preflight([node, { ...node, ...patch }], change, inspect));
  await assert.rejects(preflight([node], change, inspect));
});

test("rotation recovery requires canonical matching calldata, nonce and depth", async () => {
  const { reconcile } = require("./rotate-testnet.cjs");
  const { change, node, sent, record, receipt } = rotationFixture();
  const inspect = m => {
    assert.equal(m, change.after);
    return { blockNumber: 112 };
  };
  assert.equal(await reconcile([node, node], change, record, inspect), change.after);
  for (const patch of [
    { getTransactionReceipt: () => null },
    { getTransactionReceipt: () => ({ ...receipt, status: 0 }) },
    { getTransaction: () => ({ ...sent, data: change.undo.data }) },
    { getTransaction: () => ({ ...sent, nonce: 5 }) },
    { getTransaction: () => ({ ...sent, chainId: 56n }) },
    { getBlock: () => ({ hash: "reorg" }) },
  ]) await assert.rejects(reconcile([node, { ...node, ...patch }], change, record, inspect));
  await assert.rejects(reconcile([node, node], change, record, () => ({ blockNumber: 111 })));
});

test("lost broadcast response cannot trigger a second submission or overwrite edits", async (t) => {
  const { submitOnce, activate } = require("./rotate-testnet.cjs");
  const { ethers } = fromBackend("ethers");
  const fs = require("node:fs");
  const path = require("node:path");
  const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "rotation-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "active.json");
  const journal = path.join(dir, "journal.json");
  const { change } = rotationFixture();
  const raw = await ethers.Wallet.createRandom().signTransaction({
    chainId: 97, nonce: 7, to: change.tx.to, data: change.tx.data,
  });
  let sends = 0;
  const rpc = { send() {
    sends++;
    assert.deepEqual(JSON.parse(fs.readFileSync(journal)), { hash: ethers.keccak256(raw), nonce: 7 });
    throw Error("lost response");
  }};
  await assert.rejects(submitOnce(rpc, journal, raw), /lost response/);
  await assert.rejects(submitOnce(rpc, journal, raw), /EEXIST/);
  assert.equal(sends, 1);
  fs.writeFileSync(file, "{}");
  assert.throws(() => activate(file, change));
  assert.equal(fs.readFileSync(file, "utf8"), "{}");
  fs.writeFileSync(file, JSON.stringify(change.before));
  activate(file, change);
  activate(file, change);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), change.after);
});

test("launch backfill bounds concurrent pages and extends queued heads without rescanning", async () => {
  const store = new History(10, 4, 3);
  const ranges = [];
  let active = 0, peak = 0;
  const page = async (a, b) => {
    ranges.push([a, b]);
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setTimeout(resolve, a === 1 ? 10 : 1));
    active--;
    return [row(b, 1), row(a), row(a)];
  };
  const read = n => store.read("launch", 1, head(n), hashAt, page);
  const [first, second, third] = await Promise.all([read(41), read(44), read(44)]);
  assert.equal(peak, 3);
  assert.deepEqual(ranges, [[1,10],[11,20],[21,30],[31,40],[41,41],[42,44]]);
  assert.deepEqual(first.map(x => x.blockNumber), [1,10,11,20,21,30,31,40,41,41]);
  assert.deepEqual(second, [...first, row(42), row(44, 1)]);
  assert.deepEqual(third, second);
});

test("failed parallel window drains before retry and never publishes a partial cursor", async () => {
  const store = new History(5, 4, 3);
  let drained = false;
  const failed = store.read("launch", 1, head(20), hashAt, async a => {
    if (a === 6) throw Error("missing page");
    if (a === 11) {
      await new Promise(resolve => setImmediate(resolve));
      drained = true;
    }
    return [row(a)];
  });
  const retry = store.read("launch", 1, head(21), hashAt, async a => {
    assert.ok(drained);
    return [row(a)];
  });
  await assert.rejects(failed, /missing page/);
  assert.deepEqual(await retry, [1,6,11,16,21].map(n => row(n)));
  for (const bad of [row(NaN), row(22, -1), row(22, 0.1), row(27)]) {
    await assert.rejects(store.read("launch", 1, head(30), hashAt, async a =>
      a === 22 ? [bad] : []), /range/);
  }
});

test("queued replacement branch discards the just-finished backfill", async () => {
  const store = new History(5, 4, 3);
  const read = (n, branch) => store.read("launch", 1, head(n, branch),
    async height => branch + height, async a => [row(a, 0, branch)]);
  const [, replaced] = await Promise.all([read(10, "a"), read(11, "b")]);
  assert.deepEqual(replaced, [1, 6, 11].map(n => row(n, 0, "b")));
});

test("market-only handlers distinguish an empty chain from an RPC failure and expose no writes", async () => {
  const { Hono } = fromBackend("hono");
  const { createMarketApi } = require("../backend/src/markets.ts");
  const deployment = fixture();
  const block = {
    number: 145,
    timestamp: 1_800_000_000,
    hash: "0x" + "7".repeat(64),
    parentHash: "0x" + "6".repeat(64),
  };
  let online = false;
  const rpc = {
    get provider() { return this; },
    async getBlock() { return { ...block }; },
    async getLogs() {
      if (!online) throw Error("Blocked RPC");
      return [];
    },
  };
  const { app } = createMarketApi(deployment, rpc, "https://example.test", ".");
  const mounted = new Hono().route("/", app);
  const get = () => mounted.request("/api/tokens");
  assert.equal((await get()).status, 503);
  online = true;
  const ready = await get();
  assert.equal(ready.status, 200);
  assert.deepEqual(await ready.json(), { tokens: [], blockTimestamp: block.timestamp });
  assert.equal((await mounted.request("/api/tokens/nope")).status, 400);
  assert.equal((await mounted.request("/api/tokens/" + deployment.addresses.core)).status, 404);
  for (const route of ["tokens", "create-sign", "metadata", "upload", "relay/reveal", "dev/advance-time"]) {
    const res = await mounted.request("/api/" + route, { method: "POST" });
    assert.equal(res.status, 404);
  }
  block.number++;
  block.parentHash = block.hash;
  block.hash = "0x" + "8".repeat(64);
  online = false;
  assert.equal((await get()).status, 503);
});

test("only content-matched, locally mirrored sample metadata is available on chain 97", async () => {
  const { createMarketApi } = require("../backend/src/markets.ts");
  const fixture = require("../docs/live/metadata/9c90066d55b8a300.json");
  const uri = "https://yu7dan.github.io/0xFour/live/metadata/9c90066d55b8a300.json";
  const read = (chainId, link) => createMarketApi({ chainId }, {}, "https://test.example", "").fetchMetadataSafe(link);
  assert.deepEqual(await read(97, uri), fixture);
  assert.equal(await read(31337, uri), null);
  for (const url of [uri + "?test", uri.replace("yu7dan", "foreign"), uri.replace("9c90", "aaaa"), uri.replace("9c90", "../9c90")])
    assert.equal(await read(97, url), null);
});

const { marketFailover } = require("../backend/src/markets.ts");
const marketSource = (read, check = async () => {}) => ({ check, read });
const tokensPath = "/api/tokens";

test("market fallback is read-only, never retries valid empty results, bad input or not-found", async () => {
  let reads = 0, secondary = 0;
  const app = marketFailover(marketSource(async path => {
    reads++;
    return path === tokensPath ? Response.json({ tokens: [] }) : new Response(null, { status: 404 });
  }), marketSource(async () => { secondary++; throw Error("unexpected"); }));
  assert.equal((await app.request(tokensPath + "/invalid")).status, 400);
  assert.equal((await app.request(tokensPath, { method: "POST" })).status, 404);
  assert.equal((await app.request("/api/create-sign")).status, 404);
  assert.equal(reads, 0);
  assert.deepEqual(await (await app.request(tokensPath)).json(), { tokens: [] });
  assert.equal((await app.request(tokensPath + "/" + fixture().addresses.core)).status, 404);
  assert.equal(reads, 2);
  assert.equal(secondary, 0);
});

test("failover validates each endpoint and retries a whole public detail path, without a query or headers", async () => {
  const calls = [];
  const detail = tokensPath + "/" + fixture().addresses.core;
  const primary = marketSource(async () => { calls.push("unreachable"); }, async () => {
    calls.push("bad deployment");
    throw Error("mismatched signer");
  });
  const alternate = marketSource(async (...args) => {
    calls.push(args);
    return Response.json({ token: "alternate" });
  }, async () => { calls.push("verified"); });
  const app = marketFailover(primary, alternate);
  const result = await app.request(detail + "?debug=1", { headers: { "X-Private": "unrelated" } });
  assert.deepEqual(await result.json(), { token: "alternate" });
  assert.deepEqual(calls, ["bad deployment", "verified", [detail]]);
  await app.request(tokensPath);
  assert.deepEqual(calls.slice(3), ["verified", [tokensPath]]);
});

test("slow nodes share one deadline, failed reads cannot look like an empty launchpad", async () => {
  const stuck = marketSource(() => new Promise(() => {}));
  const bad = marketSource(async () => new Response(null, { status: 503 }));
  const healthy = marketSource(async () => Response.json({ confirmed: true }));
  const wrong = marketSource(healthy.read, async () => { throw Error("wrong chain"); });
  for (const [a,b] of [[bad, wrong], [stuck, stuck], [bad, bad]]) {
    const response = await marketFailover(a,b,40,5).request(tokensPath);
    assert.equal(response.status, 503);
    assert.equal((await response.json()).tokens, undefined);
  }
  for (const first of [stuck, bad]) {
    const response = await marketFailover(first, healthy,100,5).request(tokensPath);
    assert.deepEqual(await response.json(), { confirmed: true });
  }
});

test("an empty log cursor from one market node never substitutes for a different node's page", async () => {
  const { snapshot } = require("../backend/src/history.ts");
  const h = head(10);
  const node = () => ({ getBlock: async () => h });
  const filter = { fragment: { name: "TokenCreated" }, getTopicFilter: async () => ["0x1234"] };
  let calls = 0;
  const scan = (rpc, logs) => snapshot(rpc,h).logs({
    target: "sample", queryFilter: async () => { calls++; return logs; },
  }, filter, 1);
  assert.deepEqual(await scan(node(), []), []);
  const expected = [row(6,0)];
  assert.deepEqual(await scan(node(), expected), expected);
  assert.equal(calls, 2);
});

test("a pruned block is isolated and disclosed instead of failing the whole scan", async () => {
  const pruned = () =>
    Object.assign(Error("could not coalesce error"), {
      info: { error: { code: 4444, message: "pruned history unavailable" } },
    });
  const store = new History(5);
  const ranges = [];
  const events = [1, 6, 12, 16];
  const page = async (a, b) => {
    ranges.push([a, b]);
    if (a <= 12 && b >= 12) throw pruned();
    return events.filter((n) => n >= a && n <= b).map((n) => row(n));
  };
  const rows = await store.read("market", 1, head(19), hashAt, page);
  assert.deepEqual(rows.map((r) => r.blockNumber), [1, 6, 16]);
  assert.deepEqual(store.missing("market"), [12]);
  // The failing page was split until only the unreadable block remained.
  assert(ranges.some(([a, b]) => a === 12 && b === 12));
  // A non-pruned failure still rejects and does not advance the cursor.
  const errors = new History(5);
  await assert.rejects(
    errors.read("market", 1, head(19), hashAt, async (a, b) => {
      if (a <= 12 && b >= 12) throw Error("transport down");
      return events.filter((n) => n >= a && n <= b).map((n) => row(n));
    }),
    /transport down/,
  );
  assert.deepEqual(errors.missing("market"), []);
});

test("pruned gaps carry forward with new heads and heal once the node recovers", async () => {
  const pruned = () =>
    Object.assign(Error("pruned"), {
      error: { code: "4444", message: "pruned history unavailable" },
    });
  const store = new History(5);
  let broken = true;
  const events = [1, 6, 12, 16, 21, 26];
  const page = async (a, b) => {
    if (broken && a <= 12 && b >= 12) throw pruned();
    return events.filter((n) => n >= a && n <= b).map((n) => row(n));
  };
  const first = await store.read("launches", 1, head(19), hashAt, page);
  assert.deepEqual(first.map((r) => r.blockNumber), [1, 6, 16]);
  assert.deepEqual(store.missing("launches"), [12]);
  // New head: still pruned, gap kept, new rows appended.
  const next = await store.read("launches", 1, head(24), hashAt, page);
  assert.deepEqual(next.map((r) => r.blockNumber), [1, 6, 16, 21]);
  assert.deepEqual(store.missing("launches"), [12]);
  // Node recovers: the previously hidden block joins the snapshot.
  broken = false;
  const healed = await store.read("launches", 1, head(26), hashAt, page);
  assert.deepEqual(healed.map((r) => r.blockNumber), [1, 6, 12, 16, 21, 26]);
  assert.deepEqual(store.missing("launches"), []);
});

test("a snapshot reports the union of pruned blocks from its own streams", async () => {
  const { snapshot } = require("../backend/src/history.ts");
  const h = head(20);
  const node = () => ({ getBlock: async () => h });
  const filter = (name, topic) => ({
    fragment: { name },
    getTopicFilter: async () => [topic],
  });
  // queryFilter is called as (filter, start, end) by the snapshot reader.
  const prunedPage = async (_filter, a, b) => {
    if (a <= 12 && b >= 12)
      throw Object.assign(Error("pruned"), { code: 4444 });
    return [];
  };
  const snap = snapshot(node(), h);
  await snap.logs(
    { target: "sample-TokenCreated", queryFilter: prunedPage },
    filter("TokenCreated", "0x12"),
    1,
  );
  assert.deepEqual(snap.missing(), [12]);
  // Another stream with no gaps does not hide the first stream's gap.
  await snap.logs(
    { target: "sample-TradeExecuted", queryFilter: async () => [] },
    filter("TradeExecuted", "0x34"),
    1,
  );
  assert.deepEqual(snap.missing(), [12]);
});

test("a pruned block is filled from verified block receipts", async () => {
  const { snapshot } = require("../backend/src/history.ts");
  const { ethers } = fromBackend("ethers");
  const iface = new ethers.Interface([
    "event Ping(address indexed who, uint256 value)",
  ]);
  const event = iface.getEvent("Ping");
  const contractAddress = "0x" + "11".repeat(20);
  const who = "0x" + "22".repeat(20);
  const data = ethers.AbiCoder.defaultAbiCoder().encode(["uint256"], [42n]);
  const topics = [event.topicHash, ethers.zeroPadValue(who, 32)];
  const filter = {
    fragment: event,
    getTopicFilter: async () => [event.topicHash, null],
  };
  const ticket = (n) => "0x" + String(n).padStart(64, "b");
  async function run(block, patch = {}) {
    const hash = ticket(block);
    const tx = "0x" + String(block).padStart(64, "a");
    const main = {
      _network: { chainId: 97n },
      async send() {
        return "0x61";
      },
      async getBlock(n) {
        if (n === block)
          return {
            number: n,
            hash: patch.mainHash ?? hash,
            transactions: patch.mainTxs ?? [tx],
          };
        if (n === block + 8)
          return { number: n, hash: "0x" + "cc".repeat(32), transactions: [] };
        return { number: n, hash: "0x" + "c" + String(n).padStart(63, "0"), transactions: [] };
      },
    };
    const receipts = {
      async send(method) {
        if (method === "eth_chainId") return "0x61";
        if (method === "eth_getBlockReceipts") return patch.receipts ?? [{
          transactionHash: tx,
          blockHash: hash,
          blockNumber: "0x" + block.toString(16),
          status: "0x1",
          logs: [{
            address: patch.logAddress ?? contractAddress,
            topics: patch.logTopics ?? topics,
            data,
            transactionHash: tx,
            blockNumber: "0x" + block.toString(16),
            blockHash: hash,
            logIndex: "0x10",
            transactionIndex: "0x0",
          }],
        }];
        throw Error("unexpected " + method);
      },
      async getBlock(n) {
        return {
          number: n,
          hash: patch.backfillHash ?? hash,
          transactions: patch.backfillTxs ?? [tx],
        };
      },
    };
    const contract = {
      target: contractAddress,
      interface: iface,
      async queryFilter(_filter, from, to) {
        if (from <= block && to >= block)
          throw Object.assign(Error("could not coalesce"), {
            info: { error: { code: 4444, message: "pruned history unavailable" } },
          });
        return [];
      },
    };
    const head = { number: block + 8, hash: "0x" + "cc".repeat(32), parentHash: "0x" + "cd".repeat(32) };
    const view = snapshot(main, head, { provider: receipts });
    const rows = await view.logs(contract, filter, 1);
    return { rows, missing: view.missing() };
  }

  // Verified receipts restore the block: parsed event, original log index.
  const ok = await run(41);
  assert.equal(ok.rows.length, 1);
  assert.equal(ok.rows[0].blockNumber, 41);
  assert.equal(ok.rows[0].index, 0x10);
  assert.equal(ok.rows[0].args.who.toLowerCase(), who.toLowerCase());
  assert.equal(ok.rows[0].args.value, 42n);
  assert.deepEqual(ok.missing, []);

  // A different canonical hash on the source is never used.
  const wrongHash = await run(42, { backfillHash: "0x" + "ee".repeat(32) });
  assert.deepEqual(wrongHash.rows, []);
  assert.deepEqual(wrongHash.missing, [42]);

  // The history node's own block hash changing mid-read is rejected too.
  const movedHash = await run(43, { mainHash: "0x" + "ef".repeat(32) });
  assert.deepEqual(movedHash.rows, []);
  assert.deepEqual(movedHash.missing, [43]);

  // A different transaction list cannot be stitched onto this block.
  const wrongTxs = await run(44, { backfillTxs: ["0x" + "f".repeat(64)] });
  assert.deepEqual(wrongTxs.rows, []);
  assert.deepEqual(wrongTxs.missing, [44]);

  // A receipt that does not belong to the block is rejected.
  const foreign = await run(45, {
    receipts: [{
      transactionHash: "0x" + "f".repeat(64),
      blockHash: ticket(45),
      blockNumber: "0x2d",
      status: "0x1",
      logs: [],
    }],
  });
  assert.deepEqual(foreign.rows, []);
  assert.deepEqual(foreign.missing, [45]);

  // Logs from another contract or topic do not satisfy this filter.
  const otherContract = await run(46, { logAddress: "0x" + "99".repeat(20) });
  assert.deepEqual(otherContract.rows, []);
});

test("backfill stops at its per-snapshot budget and leaves the rest as gaps", async () => {
  const { snapshot } = require("../backend/src/history.ts");
  const { ethers } = fromBackend("ethers");
  const iface = new ethers.Interface([
    "event Ping(address indexed who, uint256 value)",
  ]);
  const event = iface.getEvent("Ping");
  const contractAddress = "0x" + "11".repeat(20);
  const head = { number: 20, hash: "0x" + "cc".repeat(32), parentHash: "0x" + "cd".repeat(32) };
  const hashes = new Map();
  for (const n of [10, 16]) hashes.set(n, "0x" + String(n).padStart(64, "0"));
  let receipts = 0;
  const makeMain = () => ({
    _network: { chainId: 97n },
    async send() { return "0x61"; },
    async getBlock(n) {
      if (n === head.number) return { number: n, hash: head.hash, transactions: [] };
      const hash = hashes.get(n) ?? "0x" + "c" + String(n).padStart(63, "0");
      return { number: n, hash, transactions: [] };
    },
  });
  const receiptsProvider = {
    async send(method, params) {
      if (method === "eth_chainId") return "0x61";
      receipts++;
      return [];
    },
    async getBlock(n) {
      return { number: n, hash: hashes.get(n), transactions: [] };
    },
  };
  const contract = {
    target: contractAddress,
    interface: iface,
    async queryFilter(_filter, from, to) {
      for (const n of [10, 16])
        if (from <= n && n <= to)
          throw Object.assign(Error("pruned"), { code: 4444 });
      return [];
    },
  };
  const filter = {
    fragment: event,
    getTopicFilter: async () => [event.topicHash, null],
  };
  const view = snapshot(makeMain(), head, { provider: receiptsProvider, maxBlocks: 1 });
  assert.deepEqual(await view.logs(contract, filter, 1), []);
  assert.equal(receipts, 1, "only one block was filled");
  assert.deepEqual(view.missing(), [16]);

  // A fresh provider starts its own scan: with no budget both blocks stay gaps.
  const again = snapshot(makeMain(), head, { provider: receiptsProvider, maxBlocks: 0 });
  assert.deepEqual(await again.logs(contract, filter, 1), []);
  assert.deepEqual(again.missing(), [10, 16]);
});
