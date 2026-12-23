// Run with Node 22.18+ from the project root. No wallet or chain needed.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const { ethers } = require("../web/node_modules/ethers");
const {
  portfolioScope,
  collectBalances,
  loadPortfolio,
  portfolioStatus,
  beginPortfolio,
  settlePortfolio,
  fundsReading,
  tokenReading,
  positionReading,
  portfolioErrorText,
} = require("../web/src/lib/portfolio.ts");

const account = "0x" + "11".repeat(20);
const otherAccount = "0x" + "22".repeat(20);
const tokenA = "0x" + "aa".repeat(20);
const tokenB = "0x" + "bb".repeat(20);
const router = "0x" + "33".repeat(20);
const stealth1 = "0x" + "44".repeat(20);
const stealth2 = "0x" + "55".repeat(20);
const health = {
  ok: true,
  network: "test",
  chainId: 31337,
  rpcUrl: "http://127.0.0.1:8545",
  deployBlock: 1,
  presetId: "900040001",
  relayerAddress: router,
  pcsRouter: router,
  blockNumber: 100,
  blockTimestamp: 1,
  deployedAt: "2026-01-01T00:00:00.000Z",
  addresses: {
    registry: router,
    core: router,
    tools: router,
    feeRouter: router,
    wrappedNative: router,
    router,
    zkVerifier: router,
    validator: router,
    curveImpl: router,
    tradeImpl: router,
    customDataImpl: router,
  },
};
const tokens = [{ address: tokenA }, { address: tokenB }];
const positions = [
  {
    id: `${tokenA}-${stealth1}`.toLowerCase(),
    tokenAddress: tokenA,
    stealthAddress: stealth1,
    // Extra fields must never enter the scope.
    stealthPrivateKey: "0x" + "99".repeat(32),
    tokenSymbol: "AAA",
  },
  {
    id: `${tokenB}-${stealth2}`.toLowerCase(),
    tokenAddress: tokenB,
    stealthAddress: stealth2,
    stealthPrivateKey: "0x" + "88".repeat(32),
    tokenSymbol: "BBB",
  },
];

test("scope requires a health payload and account, and never carries secrets", () => {
  assert.equal(portfolioScope(null, account, tokens, positions), "");
  assert.equal(portfolioScope(health, "", tokens, positions), "");
  const scope = portfolioScope(health, account, tokens, positions);
  for (const secret of [
    positions[0].stealthPrivateKey,
    positions[0].stealthPrivateKey.slice(2),
    "88".repeat(32),
  ])
    assert(!scope.includes(secret));
  assert(!scope.includes("stealthPrivateKey"));
  const parsed = JSON.parse(scope);
  assert.equal(parsed.account, account);
  assert.deepEqual(Object.keys(parsed.positions[0]).sort(), [
    "id",
    "stealthAddress",
    "tokenAddress",
  ]);
});

test("scope is stable across ordering and casing but changes with every dependency", () => {
  const scope = portfolioScope(health, account, tokens, positions);
  assert.equal(
    portfolioScope(health, account, [...tokens].reverse(), [...positions].reverse()),
    scope,
  );
  const upper = (a) => "0x" + a.slice(2).toUpperCase();
  assert.equal(
    portfolioScope(health, upper(account), tokens, positions),
    scope,
  );
  const changes = [
    [health, otherAccount, tokens, positions],
    [{ ...health, chainId: 97 }, account, tokens, positions],
    [{ ...health, deployedAt: "2026-01-02T00:00:00.000Z" }, account, tokens, positions],
    [{ ...health, rpcUrl: "http://127.0.0.1:8546" }, account, tokens, positions],
    [
      { ...health, addresses: { ...health.addresses, router: stealth1 } },
      account,
      tokens,
      positions,
    ],
    [health, account, tokens.slice(0, 1), positions],
    [health, account, tokens, positions.slice(0, 1)],
    [
      health,
      account,
      tokens,
      [{ ...positions[0], stealthAddress: stealth2 }, positions[1]],
    ],
  ];
  for (const args of changes)
    assert.notEqual(portfolioScope(...args), scope);
});

const scopeFor = () => portfolioScope(health, account, tokens, positions);

test("balances distinguish a verified zero from a failed read", async () => {
  const scope = scopeFor();
  const block = 1234;
  const seen = [];
  const result = await collectBalances(scope, block, async (contract, owner, at, token) => {
    seen.push({ contract, owner, at, token });
    assert.equal(at, block);
    if (contract === null) return 1_500_000_000_000_000_000n;
    if (contract === tokenA) return 0n;
    if (contract === tokenB) throw Error("rpc down");
    if (token === positions[0].tokenAddress) return 3_000_000_000_000_000_000n;
    throw Error("rpc down");
  });
  assert.equal(result.block, block);
  assert.equal(result.funds, 1_500_000_000_000_000_000n);
  assert.equal(result.balances[tokenA], 0n);
  assert.equal(result.balances[tokenB], null);
  assert.equal(result.balances[positions[0].id], 3_000_000_000_000_000_000n);
  assert.equal(result.balances[positions[1].id], null);
  assert.equal(portfolioStatus(result), "partial");
  // One wallet read per token, one router read per one-time position.
  assert.equal(seen.length, 5);
  assert.deepEqual(
    seen.filter((s) => s.token).map((s) => [s.contract, s.owner, s.token]),
    [
      [router, stealth1, tokenA],
      [router, stealth2, tokenB],
    ],
  );
});

test("all reads failing is unavailable, all zeros is ready", async () => {
  const scope = scopeFor();
  const failed = await collectBalances(scope, 7, async () => {
    throw Error("offline");
  });
  assert.equal(failed.funds, null);
  assert.deepEqual({ ...failed.balances }, {
    [tokenA]: null,
    [tokenB]: null,
    [positions[0].id]: null,
    [positions[1].id]: null,
  });
  assert.equal(portfolioStatus(failed), "unavailable");

  const empty = await collectBalances(scope, 7, async () => 0n);
  assert.equal(empty.funds, 0n);
  assert.equal(portfolioStatus(empty), "ready");

  const invalid = await collectBalances(scope, 7, async () => -1n);
  assert.equal(portfolioStatus(invalid), "unavailable");
  const nonBigInt = await collectBalances(scope, 7, async () => 12);
  assert.equal(nonBigInt.funds, null);
});

test("aborting collectBalances rejects instead of reporting unknown balances", async () => {
  const scope = scopeFor();
  const controller = new AbortController();
  let reads = 0;
  const many = Array.from({ length: 30 }, (_, i) => ({
    address: "0x" + String(i + 1).padStart(40, "0"),
  }));
  const bigScope = portfolioScope(health, account, many, []);
  await assert.rejects(
    collectBalances(
      bigScope,
      10,
      async () => {
        reads++;
        if (reads === 1) controller.abort();
        return 1n;
      },
      controller.signal,
    ),
    (error) => error.name === "AbortError",
  );
  // The first batch was already in flight; the next batch never starts.
  assert(reads <= 24, `expected at most one batch, saw ${reads}`);
  assert(scope !== bigScope);
});

test("view state tracks loading, partial, ready, unavailable and stale replies", () => {
  let view = beginPortfolio(scopeFor(), 1);
  assert.equal(view.status, "loading");
  assert.deepEqual(fundsReading(view), { state: "loading" });
  assert.equal(beginPortfolio("", 0).status, "idle");

  const portfolio = {
    scope: view.scope,
    block: 5,
    funds: 1n,
    balances: { [tokenA]: 0n, [tokenB]: null, [positions[0].id]: null, [positions[1].id]: 2n },
  };
  // A late reply for another scope or an older request is ignored.
  const staleScope = beginPortfolio(scopeFor(), 1);
  assert.equal(
    settlePortfolio(staleScope, portfolioScope(health, otherAccount, tokens, positions), 1, { portfolio }),
    staleScope,
  );
  const staleRequest = beginPortfolio(scopeFor(), 2);
  assert.equal(settlePortfolio(staleRequest, scopeFor(), 1, { portfolio }), staleRequest);
  const failedOnce = settlePortfolio(staleRequest, scopeFor(), 2, { error: "late" });
  assert.equal(failedOnce.status, "unavailable");
  // A second response for an already-settled request cannot overwrite it.
  assert.equal(settlePortfolio(failedOnce, scopeFor(), 2, { portfolio }), failedOnce);

  view = settlePortfolio(view, scopeFor(), 1, { portfolio });
  assert.equal(view.status, "partial");
  assert.equal(view.request, 1);
  assert.deepEqual(fundsReading(view), { state: "known", value: 1n });
  assert.deepEqual(tokenReading(view, tokenA.toUpperCase().replace("0X", "0x")), {
    state: "known",
    value: 0n,
  });
  assert.deepEqual(tokenReading(view, tokenB), { state: "unknown" });
  assert.deepEqual(positionReading(view, positions[1].id), {
    state: "known",
    value: 2n,
  });
  assert.deepEqual(positionReading(view, positions[0].id), { state: "unknown" });

  const ready = settlePortfolio(beginPortfolio(scopeFor(), 3), scopeFor(), 3, {
    portfolio: { ...portfolio, balances: { [tokenA]: 0n }, funds: 0n },
  });
  assert.equal(ready.status, "ready");
  assert.deepEqual(fundsReading(ready), { state: "known", value: 0n });

  const failed = settlePortfolio(beginPortfolio(scopeFor(), 4), scopeFor(), 4, {
    error: portfolioErrorText(Error("rpc unreachable")),
  });
  assert.equal(failed.status, "unavailable");
  assert.equal(failed.portfolio, null);
  assert.equal(failed.error, "rpc unreachable");
  assert.deepEqual(tokenReading(failed, tokenA), { state: "unknown" });
});

// Minimal JSON-RPC test server. It answers only the calls the portfolio reader
// makes, so unexpected traffic fails loudly.
function rpcServer(state) {
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", async () => {
      const parsed = JSON.parse(body);
      const batch = Array.isArray(parsed);
      const requests = batch ? parsed : [parsed];
      const answers = [];
      for (const call of requests) {
        if (state.delay) await new Promise((r) => setTimeout(r, state.delay));
        answers.push(answer(state, call));
      }
      const payload = JSON.stringify(batch ? answers : answers[0]);
      if (!res.writableEnded) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(payload);
      }
    });
  });
  return server;
}

function answer(state, call) {
  const id = call.id;
  const reply = (result) => ({ jsonrpc: "2.0", id, result });
  const fail = (message = "rpc error") => ({
    jsonrpc: "2.0",
    id,
    error: { code: -32000, message },
  });
  state.methods.push(call.method);
  const params = call.params || [];
  if (call.method === "eth_chainId") return reply("0x" + state.chainId.toString(16));
  if (call.method === "eth_getBlockByNumber") {
    state.blockRequests.push(params[0]);
    // A reorg changes the hash of the pinned block after the head was read.
    const reorged = state.reorg && state.blockRequests.length > 1;
    const hash = reorged ? "0x" + "cd".repeat(32) : state.blockHash;
    const number = params[0] === "latest" ? state.block : params[0];
    return reply({
      baseFeePerGas: "0x0",
      difficulty: "0x0",
      extraData: "0x",
      gasLimit: "0x1c9c380",
      gasUsed: "0x0",
      hash,
      logsBloom: "0x" + "00".repeat(256),
      miner: "0x" + "00".repeat(20),
      mixHash: "0x" + "00".repeat(32),
      nonce: "0x0000000000000000",
      number,
      parentHash: "0x" + "ab".repeat(32),
      receiptsRoot: "0x" + "00".repeat(32),
      sha3Uncles: "0x" + "00".repeat(32),
      size: "0x0",
      stateRoot: "0x" + "00".repeat(32),
      timestamp: "0x65000000",
      totalDifficulty: "0x0",
      transactions: [],
      transactionsRoot: "0x" + "00".repeat(32),
      uncles: [],
    });
  }
  if (call.method === "eth_getBalance") {
    state.blockTags.push(params[1]);
    if (state.failBalance) return fail();
    if (state.delayBalance) return new Promise(() => {});
    return reply(ethers.toQuantity(state.funds));
  }
  if (call.method === "eth_call") {
    state.blockTags.push(params[1]);
    const data = params[0].data;
    const selector = data.slice(0, 10);
    if (selector === "0x70a08231") {
      const owner = "0x" + data.slice(10 + 24, 10 + 64).toLowerCase();
      const key = "token:" + params[0].to.toLowerCase() + ":" + owner;
      if (state.failCalls.has(key) || state.failAllCalls) return fail();
      return reply(
        ethers.AbiCoder.defaultAbiCoder().encode(
          ["uint256"],
          [state.calls[key] ?? 0n],
        ),
      );
    }
    if (selector === state.stealthSelector) {
      const token = "0x" + data.slice(10 + 24, 10 + 64).toLowerCase();
      const owner = "0x" + data.slice(10 + 64 + 24, 10 + 128).toLowerCase();
      const key = "pos:" + token + ":" + owner;
      if (state.failCalls.has(key) || state.failAllCalls) return fail();
      return reply(
        ethers.AbiCoder.defaultAbiCoder().encode(
          ["uint256"],
          [state.calls[key] ?? 0n],
        ),
      );
    }
    return fail("unexpected call " + selector);
  }
  return fail("unexpected method " + call.method);
}

async function withRpc(patch, run) {
  const tokenIface = new ethers.Interface([
    "function balanceOf(address) view returns (uint256)",
  ]);
  const state = {
    chainId: 31337,
    block: 108,
    blockHash: "0x" + "ef".repeat(32),
    funds: ethers.parseEther("1.5"),
    calls: {},
    failCalls: new Set(),
    failBalance: false,
    failAllCalls: false,
    reorg: false,
    delay: 0,
    methods: [],
    blockRequests: [],
    blockTags: [],
    stealthSelector: ethers.id("stealthBalances(address,address)").slice(0, 10),
    ...patch,
  };
  // Confirm the selector helper matches the contract ABI used by the reader.
  assert.equal(
    tokenIface.getFunction("balanceOf").selector,
    "0x70a08231",
  );
  const server = rpcServer(state);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port + "/rpc";
  const serverHealth = { ...health, rpcUrl: url };
  try {
    await run({ state, url, health: serverHealth });
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
}

test("loadPortfolio pins both position types to one block and keeps partial failures", async () => {
  await withRpc(
    {
      calls: {
        ["token:" + tokenB + ":" + account]: ethers.parseEther("5"),
        ["pos:" + tokenA + ":" + stealth1]: ethers.parseEther("3"),
      },
      failCalls: new Set(["pos:" + tokenB + ":" + stealth2]),
    },
    async ({ state, health: h }) => {
      const scope = portfolioScope(h, account, tokens, positions);
      const result = await loadPortfolio(scope, new AbortController().signal);
      assert.equal(result.block, state.block);
      assert.equal(result.funds, ethers.parseEther("1.5"));
      assert.equal(result.balances[tokenA], 0n);
      assert.equal(result.balances[tokenB], ethers.parseEther("5"));
      assert.equal(result.balances[positions[0].id], ethers.parseEther("3"));
      assert.equal(result.balances[positions[1].id], null);
      assert.equal(portfolioStatus(result), "partial");
      // Every balance read used the pinned block number, never "latest".
      assert.deepEqual([...new Set(state.blockTags)], ["0x" + state.block.toString(16)]);
      // The head is read first and re-read by number to detect a reorg.
      assert.deepEqual(state.blockRequests, ["latest", "0x" + state.block.toString(16)]);
    },
  );
});

test("loadPortfolio reports an outage as unavailable, not as zero balances", async () => {
  await withRpc({ failBalance: true, failAllCalls: true }, async ({ health: h }) => {
    const result = await loadPortfolio(
      portfolioScope(h, account, tokens, positions),
      new AbortController().signal,
    );
    assert.equal(result.funds, null);
    assert.deepEqual(Object.values(result.balances), [null, null, null, null]);
    assert.equal(portfolioStatus(result), "unavailable");
  });
});

test("loadPortfolio rejects a wrong chain and a replaced block", async () => {
  await withRpc({ chainId: 56 }, async ({ health: h }) => {
    await assert.rejects(
      loadPortfolio(portfolioScope(h, account, tokens, positions), new AbortController().signal),
      /Unexpected portfolio chain/,
    );
  });
  await withRpc({ reorg: true }, async ({ health: h }) => {
    await assert.rejects(
      loadPortfolio(portfolioScope(h, account, tokens, positions), new AbortController().signal),
      /Portfolio block replaced/,
    );
  });
});

test("aborting a slow load stops promptly without reporting results", async () => {
  await withRpc({ delay: 0 }, async ({ health: h }) => {
    const controller = new AbortController();
    // A slow server: hold every response until the request is aborted.
    const slow = rpcServer({
      delay: 0,
      methods: [],
      blockRequests: [],
      blockTags: [],
    });
    const pending = [];
    slow.removeAllListeners("request");
    slow.on("request", (req, res) => {
      pending.push(res);
    });
    slow.listen(0, "127.0.0.1");
    await once(slow, "listening");
    const url = "http://127.0.0.1:" + slow.address().port + "/rpc";
    const slowHealth = { ...h, rpcUrl: url };
    const started = Date.now();
    let settled;
    const loading = loadPortfolio(
      portfolioScope(slowHealth, account, tokens, positions),
      controller.signal,
    ).then(
      (value) => (settled = { value }),
      (error) => (settled = { error }),
    );
    setTimeout(() => controller.abort(), 80);
    await loading;
    const elapsed = Date.now() - started;
    assert(settled && settled.error, "aborted load must reject");
    assert(
      settled.error.name === "AbortError" || /abort/i.test(settled.error.message),
      "expected abort error, got " + settled.error.message,
    );
    assert(elapsed < 1500, "abort took " + elapsed + "ms");
    slow.closeAllConnections?.();
    await new Promise((resolve) => slow.close(resolve));
  });
});

test("an already-aborted signal makes no request", async () => {
  await withRpc({}, async ({ state, health: h }) => {
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(
      loadPortfolio(portfolioScope(h, account, tokens, positions), controller.signal),
      (error) => error.name === "AbortError",
    );
    assert.deepEqual(state.methods, []);
  });
});

test("scope parsing rejects empty or malformed input", async () => {
  for (const bad of ["", "{", JSON.stringify({ chain: 1 }), JSON.stringify({ chain: "1" })]) {
    await assert.rejects(
      loadPortfolio(bad, new AbortController().signal),
      /portfolio scope/i,
    );
  }
});
