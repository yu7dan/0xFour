// Offline tests for docs/live/chain.mjs. No network access.
const { test, before, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const CORE = "0xc3f3328a49302f7fa9a5494f641fde2b9eb89265";
const TOPIC =
  "0x7dae4dcd1b20eb0445e7cc1d02b3e2e7f32fa63081a0e764732c269f2b8f228f";
const PRESET_TOPIC =
  "0x" + BigInt(900040001).toString(16).padStart(64, "0");
const HEAD = 10000;
const TO = HEAD - 3;
const FROM = TO - 5000 + 1;

const realFetch = globalThis.fetch;
let api;

before(async () => {
  api = await import(
    pathToFileURL(path.join(__dirname, "..", "docs", "live", "chain.mjs")).href
  );
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

function reply(body, result) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ jsonrpc: "2.0", id: body.id, result }),
  };
}

function blockFor(number, hash) {
  return {
    number: "0x" + number.toString(16),
    hash,
    timestamp: "0x" + (1700000000 + number).toString(16),
  };
}

function hashFor(number) {
  return "0x" + number.toString(16).padStart(64, "0");
}

function addressTopic(address) {
  return "0x" + "0".repeat(24) + address.slice(2).toLowerCase();
}

let txCounter = 0;
function makeLog(block, logIndex, token, creator, overrides = {}) {
  txCounter += 1;
  return {
    address: CORE,
    topics: [TOPIC, PRESET_TOPIC, addressTopic(creator), addressTopic(token)],
    data: "0x00",
    blockNumber: "0x" + block.toString(16),
    transactionHash: "0x" + txCounter.toString(16).padStart(64, "0"),
    transactionIndex: "0x0",
    blockHash: hashFor(block),
    logIndex: "0x" + logIndex.toString(16),
    removed: false,
    ...overrides,
  };
}

function installMarketMock(config) {
  let endReads = 0;
  let inflight = 0;
  let maxInflight = 0;
  const pagesSeen = [];
  const mock = async (url, options) => {
    assert.equal(options.method, "POST");
    assert.equal(options.credentials, "omit");
    assert.equal(options.referrerPolicy, "no-referrer");
    const body = JSON.parse(options.body);
    if (body.method === "eth_chainId")
      return reply(body, config.wrongChain ? "0x1" : "0x61");
    if (body.method === "eth_blockNumber")
      return reply(body, "0x" + config.head.toString(16));
    if (body.method === "eth_getBlockByNumber") {
      const number = Number(BigInt(body.params[0]));
      if (number === config.to) {
        endReads += 1;
        const hash = config.reorg
          ? endReads === 1
            ? hashFor(111)
            : hashFor(222)
          : hashFor(number);
        return reply(body, blockFor(number, hash));
      }
      return reply(body, blockFor(number, hashFor(number)));
    }
    if (body.method === "eth_getLogs") {
      const filter = body.params[0];
      assert.equal(filter.address.toLowerCase(), CORE);
      assert.deepEqual(
        filter.topics.map((t) => t.toLowerCase()),
        [TOPIC, PRESET_TOPIC],
      );
      const start = Number(BigInt(filter.fromBlock));
      const end = Number(BigInt(filter.toBlock));
      pagesSeen.push({ start, end });
      if (config.failPageStart === start) throw new Error("RPC unavailable");
      inflight += 1;
      maxInflight = Math.max(maxInflight, inflight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inflight -= 1;
      const logs = (config.logs || []).filter((log) => {
        const block = Number(BigInt(log.blockNumber));
        return block >= start && block <= end;
      });
      if (config.malformedPageStart === start && config.malformedLog)
        logs.push(config.malformedLog);
      return reply(body, logs);
    }
    throw new Error("Unexpected method " + body.method);
  };
  mock.pagesSeen = pagesSeen;
  mock.maxInflight = () => maxInflight;
  mock.endReads = () => endReads;
  return mock;
}

test("readMarket happy path validates range, filters, and ordering", async () => {
  const tokenA = "0x" + "aa".repeat(20);
  const creatorA = "0x" + "11".repeat(20);
  const tokenB = "0x" + "bb".repeat(20);
  const creatorB = "0x" + "22".repeat(20);
  const tokenC = "0x" + "cc".repeat(20);
  const creatorC = "0x" + "33".repeat(20);
  const logs = [
    makeLog(5100, 1, tokenA, creatorA),
    makeLog(7200, 2, tokenB, creatorB),
    makeLog(9800, 3, tokenC, creatorC),
  ];
  const fetchMock = installMarketMock({ head: HEAD, to: TO, logs });
  globalThis.fetch = fetchMock;

  const result = await api.readMarket();
  assert.equal(result.from, FROM);
  assert.equal(result.to, TO);
  assert.equal(result.timestamp, 1700000000 + TO);
  assert.deepEqual(
    result.projects.map((p) => [p.token, p.creator, p.block]),
    [
      [tokenC, creatorC, 9800],
      [tokenB, creatorB, 7200],
      [tokenA, creatorA, 5100],
    ],
  );
  for (const project of result.projects)
    assert.match(project.tx, /^0x[0-9a-f]{64}$/);

  assert.equal(fetchMock.pagesSeen.length, 5);
  for (const page of fetchMock.pagesSeen)
    assert.ok(page.end - page.start + 1 <= 1000);
  assert.equal(fetchMock.pagesSeen[0].start, FROM);
  assert.equal(fetchMock.pagesSeen.at(-1).end, TO);
  assert.ok(fetchMock.maxInflight() <= 3);
  assert.equal(fetchMock.endReads(), 2);
});

test("readMarket throws when any log page fails", async () => {
  const fetchMock = installMarketMock({
    head: HEAD,
    to: TO,
    logs: [],
    failPageStart: 6998,
  });
  globalThis.fetch = fetchMock;
  await assert.rejects(api.readMarket(), /RPC unavailable/);
});

test("readMarket rejects wrong chain", async () => {
  const fetchMock = installMarketMock({
    head: HEAD,
    to: TO,
    wrongChain: true,
    logs: [],
  });
  globalThis.fetch = fetchMock;
  await assert.rejects(api.readMarket(), /chain/i);
  await assert.rejects(api.rpc("eth_getBalance", ["0x" + "11".repeat(20), "latest"]), /chain/i);
});

test("readMarket rejects malformed logs", async () => {
  const token = "0x" + "aa".repeat(20);
  const creator = "0x" + "11".repeat(20);
  const bad = makeLog(6500, 1, token, creator, {
    transactionHash: "0x1234",
  });
  const fetchMock = installMarketMock({
    head: HEAD,
    to: TO,
    logs: [],
    malformedPageStart: 5998,
    malformedLog: bad,
  });
  globalThis.fetch = fetchMock;
  await assert.rejects(api.readMarket(), /transaction hash/i);
});

test("readMarket rejects a reorg during scan", async () => {
  const fetchMock = installMarketMock({
    head: HEAD,
    to: TO,
    reorg: true,
    logs: [],
  });
  globalThis.fetch = fetchMock;
  await assert.rejects(api.readMarket(), /chain changed/i);
});

test("readMarket rejects duplicate log records", async () => {
  const log = makeLog(
    5100,
    1,
    "0x" + "aa".repeat(20),
    "0x" + "11".repeat(20),
  );
  globalThis.fetch = installMarketMock({
    head: HEAD,
    to: TO,
    logs: [log, log],
  });
  await assert.rejects(api.readMarket(), /duplicate/i);
});

test("readMarket retries a transport failure on one log host", async () => {
  const table = [];
  const token = "0x" + "aa".repeat(20);
  const creator = "0x" + "11".repeat(20);
  const log = makeLog(5100, 1, token, creator);
  const primary = "https://bsc-testnet-rpc.publicnode.com";
  const fallback = "https://bsc-testnet.publicnode.com";
  globalThis.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    table.push({ url, method: body.method });
    assert.ok(url === primary || url === fallback);
    if (body.method === "eth_chainId") return reply(body, "0x61");
    if (url === primary) throw new Error("RPC unavailable");
    if (body.method === "eth_blockNumber")
      return reply(body, "0x" + HEAD.toString(16));
    if (body.method === "eth_getBlockByNumber") {
      const number = Number(BigInt(body.params[0]));
      return reply(body, blockFor(number, hashFor(number)));
    }
    if (body.method === "eth_getLogs") {
      const filter = body.params[0];
      const start = Number(BigInt(filter.fromBlock));
      const end = Number(BigInt(filter.toBlock));
      return reply(
        body,
        start <= 5100 && 5100 <= end ? [log] : [],
      );
    }
    throw new Error("Unexpected method " + body.method);
  };

  const result = await api.readMarket();
  assert.deepEqual(result.projects.map((p) => p.block), [5100]);
  const primaryCalls = table.filter((call) => call.url === primary);
  const fallbackCalls = table.filter((call) => call.url === fallback);
  assert.deepEqual(
    primaryCalls.map((call) => call.method),
    ["eth_chainId", "eth_blockNumber"],
  );
  assert.equal(fallbackCalls[0].method, "eth_chainId");
  assert.equal(fallbackCalls[1].method, "eth_blockNumber");
  assert.equal(
    fallbackCalls.filter((call) => call.method === "eth_getLogs").length,
    5,
  );
  assert.equal(
    fallbackCalls.filter((call) => call.method === "eth_getBlockByNumber")
      .length,
    2,
  );
});

test("readMarket checks chain on the fallback log host", async () => {
  const calls = [];
  const primary = "https://bsc-testnet-rpc.publicnode.com";
  const fallback = "https://bsc-testnet.publicnode.com";
  globalThis.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url, method: body.method });
    assert.ok(url === primary || url === fallback);
    if (body.method === "eth_chainId")
      return reply(body, url === primary ? "0x61" : "0x1");
    throw new Error("RPC unavailable");
  };
  await assert.rejects(api.readMarket(), /chain/i);
  assert.deepEqual(
    calls
      .filter((call) => call.url === fallback)
      .map((call) => call.method),
    ["eth_chainId"],
  );
});

test("rpc checks chain on the actual fallback endpoint", async () => {
  const addr = "0x" + "11".repeat(20);
  const calls = [];
  globalThis.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url, method: body.method });
    const primary = url.includes("dataseed");
    if (body.method === "eth_chainId")
      return reply(body, primary ? "0x61" : "0x1");
    if (body.method === "eth_getBalance") {
      if (primary) throw new Error("primary down");
      return reply(body, "0x1");
    }
    throw new Error("Unexpected method " + body.method);
  };
  await assert.rejects(
    api.rpc("eth_getBalance", [addr, "latest"]),
    /chain/i,
  );
  assert.ok(
    calls.some(
      (call) => call.method === "eth_getBalance" && call.url.includes("dataseed"),
    ),
  );
  assert.ok(
    calls.some(
      (call) => call.method === "eth_chainId" && call.url.includes("data-seed"),
    ),
  );
});

test("rpc rejects invalid JSON-RPC version and mismatched response id", async () => {
  const addr = "0x" + "11".repeat(20);
  for (const field of ["version", "id"]) {
    globalThis.fetch = async (url, options) => {
      const body = JSON.parse(options.body);
      const response = {
        jsonrpc: "2.0",
        id: body.id,
        result: body.method === "eth_chainId" ? "0x61" : "0x1",
      };
      if (field === "version") response.jsonrpc = "1.0";
      if (field === "id") response.id = body.id + 1;
      return { ok: true, status: 200, json: async () => response };
    };
    await assert.rejects(
      api.rpc("eth_getBalance", [addr, "latest"]),
      /RPC response/i,
    );
  }
});

test("readBalance validates address, uses fallback, and formats exact tBNB", async () => {
  const addr1 = "0x" + "11".repeat(20);
  const addr0 = "0x" + "22".repeat(20);
  const addrWei = "0x" + "33".repeat(20);
  const balances = new Map([
    [addr1, 1500000000000000000n],
    [addr0, 0n],
    [addrWei, 1n],
  ]);
  const seenUrls = [];
  globalThis.fetch = async (url, options) => {
    seenUrls.push(url);
    assert.equal(options.credentials, "omit");
    assert.equal(options.referrerPolicy, "no-referrer");
    const body = JSON.parse(options.body);
    if (url.includes("dataseed")) throw new Error("primary down");
    if (body.method === "eth_chainId") return reply(body, "0x61");
    if (body.method === "eth_getBalance") {
      const value = balances.get(body.params[0].toLowerCase());
      if (value === undefined) throw new Error("Unknown address");
      return reply(body, "0x" + value.toString(16));
    }
    throw new Error("Unexpected method " + body.method);
  };

  assert.equal(await api.readBalance(addr1), "1.5");
  assert.equal(await api.readBalance(addr0), "0");
  assert.equal(await api.readBalance(addrWei), "0.000000000000000001");
  assert.ok(seenUrls.some((url) => url.includes("dataseed")));
  assert.ok(seenUrls.some((url) => url.includes("data-seed")));
  await assert.rejects(api.readBalance("0x1234"), /address/i);
});
