#!/usr/bin/env node
"use strict";

// Strictly offline unit tests for scripts/monitor-beta.cjs using injected fake data.
// Performs zero network or RPC calls and reads no key files.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const path = require("node:path");
const {
  MonitorError,
  DEFAULT_HEALTH_URL,
  parseArgs,
  parseWeiInt,
  validateHealthUrl,
  runMonitor,
  formatSafeError,
} = require("./monitor-beta.cjs");

const NOW_SEC = 1_800_000_000;
const PCS_TESTNET_ROUTER = "0xD99D1c33F9fC3444f8101754aBC46c52416550D1";
const RPC_URL = "https://bsc-testnet-rpc.publicnode.com";

function addr(n) {
  return "0x" + n.toString(16).padStart(40, "0");
}

function makeFixture() {
  const manifest = {
    network: "bsc-testnet",
    chainId: 97,
    rpcUrl: RPC_URL,
    deployBlock: 50_000_000,
    deployedAt: "2026-12-18T00:00:00.000Z",
    presetId: "900040001",
    signerAddress: addr(0x1001),
    treasury: addr(0x1002),
    deployer: addr(0x1001),
    addresses: {
      registry: addr(0x2001),
      core: addr(0x2002),
      router: addr(0x2003),
      tools: addr(0x2004),
      feeRouter: addr(0x2005),
      wrappedNative: addr(0x2006),
      validator: addr(0x2007),
      zkVerifier: addr(0x2008),
      curveImpl: addr(0x2009),
      tradeImpl: addr(0x200a),
      customDataImpl: addr(0x200b),
      migrateImpl: addr(0x200c),
    },
  };

  const health = {
    ok: true,
    network: "bsc-testnet",
    chainId: 97,
    rpcUrl: RPC_URL,
    deployBlock: 50_000_000,
    deployedAt: manifest.deployedAt,
    presetId: "900040001",
    relayerAddress: addr(0x3001),
    relayStatus: "ready",
    pcsRouter: PCS_TESTNET_ROUTER,
    addresses: { ...manifest.addresses },
    blockNumber: 50_000_100,
    blockTimestamp: NOW_SEC - 12,
  };

  const provider = {
    async send(method) {
      if (method === "eth_chainId") return "0x61"; // 97
      throw new Error("unexpected rpc method");
    },
    async getBlock(tag) {
      assert.equal(tag, "latest");
      return { number: 50_000_102, timestamp: NOW_SEC - 6 };
    },
    async getBalance() {
      return 250_000_000_000_000_000n; // 0.25 tBNB
    },
  };

  return { manifest, health, provider };
}

async function expectFail(fn, expectedCheck, expectedSubstring) {
  let caught = null;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  assert.ok(
    caught instanceof MonitorError,
    `Expected MonitorError, got ${caught}`,
  );
  assert.equal(
    caught.check,
    expectedCheck,
    `Expected check=${expectedCheck}, got ${caught.check} (${caught.message})`,
  );
  if (expectedSubstring) {
    assert.ok(
      caught.message.includes(expectedSubstring),
      `Expected "${caught.message}" to include "${expectedSubstring}"`,
    );
  }
}

const { test } = require("node:test");
test("1. Happy path on chainId 97 passes with ready relayer and exact summary", async () => {
  const { manifest, health, provider } = makeFixture();
  const res = await runMonitor({
    manifest,
    healthUrl: DEFAULT_HEALTH_URL,
    minBalanceWei: 250_000_000_000_000_000n, // exact boundary == balance
    nowSec: NOW_SEC,
    fetchMarket: async () => ({ tokens: [], blockTimestamp: NOW_SEC }),
    fetchHealth: async (u) => {
      assert.equal(u, "http://127.0.0.1:4100/api/health");
      return health;
    },
    provider,
  });
  assert.equal(res.ok, true);
  assert.equal(res.chainId, 97);
  assert.equal(res.presetId, "900040001");
  assert.equal(res.relayStatus, "ready");
  assert.equal(res.relayerBalanceWei, "250000000000000000");
  assert.equal(res.blockLag, 2);
  assert.equal(res.blockAgeSec, 12);
});

test("2. Rejects non-97 chainId across manifest, health, and RPC", async () => {
  const f1 = makeFixture();
  f1.manifest.chainId = 31337;
  await expectFail(
    () =>
      runMonitor({
        ...f1,
        healthUrl: DEFAULT_HEALTH_URL,
        minBalanceWei: 1n,
        nowSec: NOW_SEC,
        fetchHealth: async () => f1.health,
      }),
    "manifest",
  );

  const f2 = makeFixture();
  f2.health.chainId = 31337;
  await expectFail(
    () =>
      runMonitor({
        ...f2,
        healthUrl: DEFAULT_HEALTH_URL,
        minBalanceWei: 1n,
        nowSec: NOW_SEC,
        fetchHealth: async () => f2.health,
      }),
    "chain",
  );

  const f3 = makeFixture();
  f3.provider.send = async () => "0x38"; // BSC mainnet 56
  await expectFail(
    () =>
      runMonitor({
        ...f3,
        healthUrl: DEFAULT_HEALTH_URL,
        minBalanceWei: 1n,
        nowSec: NOW_SEC,
        fetchHealth: async () => f3.health,
      }),
    "rpc_chain",
  );
});

test("3. Rejects presetId, rpcUrl, pcsRouter, and contract address mismatches", async () => {
  const f1 = makeFixture();
  f1.health.presetId = "900040002";
  await expectFail(
    () =>
      runMonitor({
        ...f1,
        healthUrl: DEFAULT_HEALTH_URL,
        minBalanceWei: 1n,
        nowSec: NOW_SEC,
        fetchHealth: async () => f1.health,
      }),
    "preset",
  );

  const f2 = makeFixture();
  f2.health.addresses.router = addr(0x9999);
  await expectFail(
    () =>
      runMonitor({
        ...f2,
        healthUrl: DEFAULT_HEALTH_URL,
        minBalanceWei: 1n,
        nowSec: NOW_SEC,
        fetchHealth: async () => f2.health,
      }),
    "addresses",
    "router",
  );

  const f3 = makeFixture();
  f3.health.pcsRouter = addr(0x8888);
  await expectFail(
    () =>
      runMonitor({
        ...f3,
        healthUrl: DEFAULT_HEALTH_URL,
        minBalanceWei: 1n,
        nowSec: NOW_SEC,
        fetchHealth: async () => f3.health,
      }),
    "pcs_router",
  );

  const f4 = makeFixture();
  f4.health.rpcUrl = "https://bsc-testnet.publicnode.com";
  await expectFail(
    () =>
      runMonitor({
        ...f4,
        healthUrl: DEFAULT_HEALTH_URL,
        minBalanceWei: 1n,
        nowSec: NOW_SEC,
        fetchHealth: async () => f4.health,
      }),
    "rpc_url",
  );
});

test("4. Rejects stale blocks, future timestamps, and excessive RPC lag", async () => {
  const f1 = makeFixture();
  f1.health.blockTimestamp = NOW_SEC - 121;
  await expectFail(
    () =>
      runMonitor({
        ...f1,
        healthUrl: DEFAULT_HEALTH_URL,
        minBalanceWei: 1n,
        maxBlockAgeSec: 120,
        nowSec: NOW_SEC,
        fetchHealth: async () => f1.health,
      }),
    "block_freshness",
    "stale",
  );

  const f2 = makeFixture();
  f2.health.blockTimestamp = NOW_SEC + 60;
  await expectFail(
    () =>
      runMonitor({
        ...f2,
        healthUrl: DEFAULT_HEALTH_URL,
        minBalanceWei: 1n,
        nowSec: NOW_SEC,
        fetchHealth: async () => f2.health,
      }),
    "block_freshness",
    "future",
  );

  const f3 = makeFixture();
  f3.provider.getBlock = async () => ({
    number: 50_000_200,
    timestamp: NOW_SEC - 3,
  });
  await expectFail(
    () =>
      runMonitor({
        ...f3,
        healthUrl: DEFAULT_HEALTH_URL,
        minBalanceWei: 1n,
        maxBlockLag: 20,
        nowSec: NOW_SEC,
        fetchHealth: async () => f3.health,
      }),
    "block_freshness",
    "lags",
  );

  const f4 = makeFixture();
  f4.provider.getBlock = async () => ({
    number: 50_000_102,
    timestamp: NOW_SEC - 300,
  });
  await expectFail(
    () =>
      runMonitor({
        ...f4,
        healthUrl: DEFAULT_HEALTH_URL,
        minBalanceWei: 1n,
        maxBlockAgeSec: 120,
        nowSec: NOW_SEC,
        fetchHealth: async () => f4.health,
      }),
    "rpc_block",
    "stale",
  );
});

test("5. Enforces independent relayer account (distinct from signer, treasury, contracts)", async () => {
  const f1 = makeFixture();
  f1.health.relayerAddress = f1.manifest.signerAddress;
  await expectFail(
    () =>
      runMonitor({
        ...f1,
        healthUrl: DEFAULT_HEALTH_URL,
        minBalanceWei: 1n,
        nowSec: NOW_SEC,
        fetchHealth: async () => f1.health,
      }),
    "relayer_account",
    "signer",
  );

  const split = makeFixture();
  split.manifest.deployer = split.manifest.treasury;
  split.manifest.ownerAddress = split.health.relayerAddress;
  await expectFail(
    () => runMonitor({
      ...split,
      healthUrl: DEFAULT_HEALTH_URL,
      minBalanceWei: 1n,
      nowSec: NOW_SEC,
      fetchHealth: async () => split.health,
    }),
    "relayer_account",
    "owner",
  );

  const f2 = makeFixture();
  f2.health.relayerAddress = f2.manifest.treasury;
  await expectFail(
    () =>
      runMonitor({
        ...f2,
        healthUrl: DEFAULT_HEALTH_URL,
        minBalanceWei: 1n,
        nowSec: NOW_SEC,
        fetchHealth: async () => f2.health,
      }),
    "relayer_account",
    "treasury",
  );

  const f3 = makeFixture();
  f3.health.relayerAddress = f3.manifest.addresses.router;
  await expectFail(
    () =>
      runMonitor({
        ...f3,
        healthUrl: DEFAULT_HEALTH_URL,
        minBalanceWei: 1n,
        nowSec: NOW_SEC,
        fetchHealth: async () => f3.health,
      }),
    "relayer_account",
    "contract",
  );
});

test("6. Strictly requires health.relayStatus === 'ready' (rejects busy/paused/unfunded/unknown/missing)", async () => {
  for (const badStatus of [
    "busy",
    "paused",
    "unfunded",
    "unknown",
    undefined,
    "",
    "READY",
    "degraded",
  ]) {
    const f = makeFixture();
    f.health.relayStatus = badStatus;
    await expectFail(
      () =>
        runMonitor({
          ...f,
          healthUrl: DEFAULT_HEALTH_URL,
          minBalanceWei: 1n,
          nowSec: NOW_SEC,
          fetchHealth: async () => f.health,
        }),
      "relay_status",
    );
  }
});

test("7. Enforces configurable integer-wei minimum tBNB balance", async () => {
  const f = makeFixture();
  f.provider.getBalance = async () => 99_999_999_999_999_999n; // min - 1 wei
  await expectFail(
    () =>
      runMonitor({
        ...f,
        healthUrl: DEFAULT_HEALTH_URL,
        minBalanceWei: 100_000_000_000_000_000n,
        nowSec: NOW_SEC,
        fetchHealth: async () => f.health,
      }),
    "relayer_balance",
    "below minimum",
  );

  assert.equal(parseWeiInt("0"), 0n);
  assert.equal(parseWeiInt("500000000000000000"), 500_000_000_000_000_000n);
  for (const badWei of ["0.1", "-10", "0x10", "1e18", "abc", ""]) {
    assert.throws(() => parseWeiInt(badWei), MonitorError);
  }
});

test("8. Supports localhost 127.0.0.1:4100 behind proxy and rejects unsafe health URLs", async () => {
  const parsed = parseArgs(
    [
      "--health-url",
      "http://127.0.0.1:4100/api/health",
      "--min-balance-wei",
      "50000000000000000",
      "--json",
    ],
    {},
  );
  assert.equal(parsed.healthUrl, "http://127.0.0.1:4100/api/health");
  assert.equal(parsed.minBalanceWei, 50_000_000_000_000_000n);
  assert.equal(parsed.json, true);

  assert.equal(
    validateHealthUrl("https://beta.example.com/api/health").hostname,
    "beta.example.com",
  );
  assert.throws(
    () => validateHealthUrl("http://beta.example.com/api/health"),
    MonitorError,
  );
  assert.throws(
    () => validateHealthUrl("https://user:pass@beta.example.com/api/health"),
    MonitorError,
  );
  assert.throws(
    () => validateHealthUrl("http://127.0.0.1:4100/api/health?token=secret"),
    MonitorError,
  );
});

test("9. Sanitizes raw exceptions and never leaks sensitive error strings", async () => {
  const f = makeFixture();
  const leakedSecret = "SUPER_SECRET_TOKEN_XYZ_987";
  f.provider.getBalance = async () => {
    throw new Error(
      `ECONNREFUSED https://admin:${leakedSecret}@private-rpc.internal/key`,
    );
  };
  await expectFail(
    () =>
      runMonitor({
        ...f,
        healthUrl: DEFAULT_HEALTH_URL,
        minBalanceWei: 1n,
        nowSec: NOW_SEC,
        fetchHealth: async () => f.health,
      }),
    "rpc_read",
  );

  const safeUnexpected = formatSafeError(
    new Error(`raw failure ${leakedSecret}`),
  );
  assert.equal(safeUnexpected.ok, false);
  assert.equal(safeUnexpected.exitCode, 1);
  assert.ok(!safeUnexpected.error.includes(leakedSecret));

  // Also verify CLI exits non-zero on invalid wei argument without printing raw stack trace
  const cli = path.resolve(__dirname, "./monitor-beta.cjs");
  let status = 0;
  let stderr = "";
  try {
    execFileSync(process.execPath, [cli, "--min-balance-wei", "0.5"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    status = err.status;
    stderr = String(err.stderr || "");
  }
  assert.equal(status, 2);
  assert.ok(stderr.includes("FAIL [config]"));
  assert.ok(!stderr.includes("at parseWeiInt"));
});

test("RPC time, network and restored deployment paths are checked", async () => {
  const f = makeFixture();
  const run = () =>
    runMonitor({
      ...f,
      minBalanceWei: 1n,
      nowSec: NOW_SEC,
      fetchHealth: async () => f.health,
    });
  f.health.network = "local";
  await expectFail(run, "network");
  f.health.network = "bsc-testnet";
  f.provider.getBlock = async () => ({
    number: 50000102,
    timestamp: NOW_SEC + 99,
  });
  await expectFail(run, "rpc_block");
  f.provider.getBlock = async () => ({
    number: 50000001,
    timestamp: NOW_SEC - 2,
  });
  await expectFail(run, "block_freshness");
  assert.equal(
    parseArgs([], { ZEROXFOUR_STATE_DIR: "/srv/demo" }).manifestPath,
    "/srv/demo/deployments/bsc-testnet.json",
  );
});

test("a healthy relay cannot hide a failed or stale event index", async () => {
  const f = makeFixture();
  for (const result of [
    null,
    { error: "503" },
    { tokens: [], blockTimestamp: NOW_SEC - 900 },
  ]) {
    await expectFail(
      () =>
        runMonitor({
          ...f,
          minBalanceWei: 1n,
          nowSec: NOW_SEC,
          fetchHealth: async () => f.health,
          fetchMarket: async () => {
            if (!result) throw Error("offline");
            return result;
          },
        }),
      "market",
    );
  }
});
