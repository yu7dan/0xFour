#!/usr/bin/env node
"use strict";

// Read-only BSC Testnet (chainId 97) beta health monitor.
// Loads no private keys, sends no transactions, never prints raw error stacks or secrets.
const fs = require("node:fs");
const http = require("node:http");
const https = require("node:https");
const path = require("node:path");
const { createRequire } = require("node:module");

const fromBackend = createRequire(require.resolve("../backend/package.json"));
fromBackend("tsx/cjs");
const { ethers } = fromBackend("ethers");
const {
  ConfigError,
  validateManifest,
  assertChain,
} = require("../backend/src/deployment.ts");

const EXPECTED_CHAIN_ID = 97;
const EXPECTED_PCS_TESTNET_ROUTER =
  "0xD99D1c33F9fC3444f8101754aBC46c52416550D1";
const DEFAULT_HEALTH_URL = "http://127.0.0.1:4100/api/health";
const DEFAULT_MANIFEST_PATH = path.resolve(
  __dirname,
  "../deployments/bsc-testnet.json",
);
const DEFAULT_MIN_BALANCE_WEI = "100000000000000000"; // 0.1 tBNB in integer wei
const DEFAULT_MAX_BLOCK_AGE_SEC = 120;
const DEFAULT_MAX_BLOCK_LAG = 20;
const DEFAULT_TIMEOUT_MS = 8000;
const MAX_FUTURE_SKEW_SEC = 30;
const KNOWN_NON_READY_STATES = new Set([
  "busy",
  "paused",
  "unfunded",
  "unknown",
]);

class MonitorError extends Error {
  constructor(check, message, exitCode = 1) {
    super(message);
    this.name = "MonitorError";
    this.check = check;
    this.exitCode = exitCode;
  }
}

function parseWeiInt(raw, label = "min-balance-wei") {
  const str = String(raw ?? "").trim();
  if (!/^\d+$/.test(str)) {
    throw new MonitorError(
      "config",
      `Invalid ${label}: expected non-negative integer wei`,
      2,
    );
  }
  return BigInt(str);
}

function parsePositiveInt(raw, label) {
  const str = String(raw ?? "").trim();
  if (!/^\d+$/.test(str)) {
    throw new MonitorError(
      "config",
      `Invalid ${label}: expected positive integer`,
      2,
    );
  }
  const num = Number(str);
  if (!Number.isSafeInteger(num) || num <= 0) {
    throw new MonitorError("config", `Invalid ${label}: out of range`, 2);
  }
  return num;
}

function validateHealthUrl(raw) {
  let url;
  try {
    url = new URL(String(raw || "").trim());
  } catch {
    throw new MonitorError("config", "Invalid health URL", 2);
  }
  if (url.username || url.password) {
    throw new MonitorError(
      "config",
      "Health URL must not embed credentials",
      2,
    );
  }
  if (url.search || url.hash) {
    throw new MonitorError(
      "config",
      "Health URL must not contain query or hash",
      2,
    );
  }
  const isLoopback =
    url.hostname === "127.0.0.1" ||
    url.hostname === "::1" ||
    url.hostname === "[::1]";
  if (url.protocol === "http:" && !isLoopback) {
    throw new MonitorError(
      "config",
      "Plain HTTP health URL is only allowed for loopback 127.0.0.1",
      2,
    );
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new MonitorError("config", "Unsupported health URL protocol", 2);
  }
  if (url.pathname !== "/api/health") {
    throw new MonitorError("config", "Health URL path must be /api/health", 2);
  }
  return url;
}

function parseArgs(argv, env = {}) {
  const opts = {
    manifestPath:
      env.BETA_MANIFEST_PATH ||
      (env.ZEROXFOUR_STATE_DIR
        ? path.join(env.ZEROXFOUR_STATE_DIR, "deployments", "bsc-testnet.json")
        : DEFAULT_MANIFEST_PATH),
    healthUrl: env.BETA_HEALTH_URL || DEFAULT_HEALTH_URL,
    minBalanceWei: env.BETA_MIN_BALANCE_WEI || DEFAULT_MIN_BALANCE_WEI,
    maxBlockAgeSec:
      env.BETA_MAX_BLOCK_AGE_SEC || String(DEFAULT_MAX_BLOCK_AGE_SEC),
    maxBlockLag: env.BETA_MAX_BLOCK_LAG || String(DEFAULT_MAX_BLOCK_LAG),
    timeoutMs: env.BETA_TIMEOUT_MS || String(DEFAULT_TIMEOUT_MS),
    json: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      opts.help = true;
      continue;
    }
    if (arg === "--json") {
      opts.json = true;
      continue;
    }
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) {
      throw new MonitorError("config", "Missing option value", 2);
    }
    if (arg === "--manifest") {
      opts.manifestPath = path.resolve(next);
      i++;
    } else if (arg === "--health-url") {
      opts.healthUrl = next;
      i++;
    } else if (arg === "--min-balance-wei") {
      opts.minBalanceWei = next;
      i++;
    } else if (arg === "--max-block-age-sec") {
      opts.maxBlockAgeSec = next;
      i++;
    } else if (arg === "--max-block-lag") {
      opts.maxBlockLag = next;
      i++;
    } else if (arg === "--timeout-ms") {
      opts.timeoutMs = next;
      i++;
    } else {
      throw new MonitorError("config", "Unknown monitor option", 2);
    }
  }

  if (opts.help) return opts;

  return {
    manifestPath: opts.manifestPath,
    healthUrl: validateHealthUrl(opts.healthUrl).toString(),
    minBalanceWei: parseWeiInt(opts.minBalanceWei, "min-balance-wei"),
    maxBlockAgeSec: parsePositiveInt(opts.maxBlockAgeSec, "max-block-age-sec"),
    maxBlockLag: parsePositiveInt(opts.maxBlockLag, "max-block-lag"),
    timeoutMs: parsePositiveInt(opts.timeoutMs, "timeout-ms"),
    json: opts.json,
    help: false,
  };
}

// Direct node:http / node:https GET so localhost 127.0.0.1:4100 bypasses proxy env vars
// and works cleanly behind an access-controlled reverse proxy on the host machine.
function fetchHealthJson(urlString, timeoutMs, market = false) {
  const url = validateHealthUrl(urlString);
  const transport = url.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const req = transport.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || (url.protocol === "https:" ? 443 : 80),
        path: market ? "/api/tokens" : url.pathname,
        method: "GET",
        headers: { Accept: "application/json" },
        timeout: timeoutMs,
      },
      (res) => {
        res.on("error", () =>
          reject(
            new MonitorError("health_http", "Health response interrupted"),
          ),
        );
        const chunks = [];
        let bytes = 0;
        const maxBytes = market ? 4 * 1024 * 1024 : 256 * 1024;
        res.on("data", (chunk) => {
          bytes += chunk.length;
          if (bytes > maxBytes) {
            req.destroy();
            reject(
              new MonitorError(
                "health_http",
                "Health response exceeded size limit",
              ),
            );
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          if (res.statusCode !== 200) {
            reject(
              new MonitorError(
                "health_http",
                `Health endpoint returned HTTP ${res.statusCode || 0}`,
              ),
            );
            return;
          }
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
            resolve(parsed);
          } catch {
            reject(
              new MonitorError(
                "health_json",
                "Health response is not valid JSON",
              ),
            );
          }
        });
      },
    );
    req.on("timeout", () => {
      req.destroy();
      reject(new MonitorError("health_http", "Health request timed out"));
    });
    req.on("error", () => {
      reject(new MonitorError("health_http", "Cannot reach health endpoint"));
    });
    req.end();
  });
}

function safeRelayStatusLabel(value) {
  if (typeof value !== "string") return "missing";
  if (KNOWN_NON_READY_STATES.has(value) || value === "ready") return value;
  return "invalid";
}

function normalizeNonZeroAddress(value, field) {
  if (
    typeof value !== "string" ||
    !ethers.isAddress(value) ||
    value.toLowerCase() === ethers.ZeroAddress
  ) {
    throw new MonitorError("address", `Invalid or zero address for ${field}`);
  }
  return ethers.getAddress(value);
}

function loadManifestFile(manifestPath) {
  if (!fs.existsSync(manifestPath)) {
    throw new MonitorError("manifest", "Deployment manifest file not found", 2);
  }
  try {
    return JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch {
    throw new MonitorError(
      "manifest",
      "Deployment manifest is not valid JSON",
      2,
    );
  }
}

async function runMonitor(options) {
  const nowSec =
    typeof options.nowSec === "number"
      ? options.nowSec
      : Math.floor(Date.now() / 1000);
  const minBalanceWei =
    typeof options.minBalanceWei === "bigint"
      ? options.minBalanceWei
      : parseWeiInt(options.minBalanceWei, "min-balance-wei");
  const maxBlockAgeSec = options.maxBlockAgeSec ?? DEFAULT_MAX_BLOCK_AGE_SEC;
  const maxBlockLag = options.maxBlockLag ?? DEFAULT_MAX_BLOCK_LAG;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  // 1. Validate deployment manifest against strict testnet (chainId 97) schema
  const manifest =
    options.manifest !== undefined
      ? options.manifest
      : loadManifestFile(options.manifestPath);

  let expectedAddresses;
  try {
    expectedAddresses = validateManifest(manifest, "testnet");
  } catch (err) {
    throw new MonitorError(
      "manifest",
      err instanceof ConfigError ? err.message : "Invalid testnet manifest",
    );
  }

  const signerAddress = normalizeNonZeroAddress(
    manifest.signerAddress,
    "manifest.signerAddress",
  );
  const treasuryAddress = manifest.treasury
    ? normalizeNonZeroAddress(manifest.treasury, "manifest.treasury")
    : null;
  const deployerAddress = manifest.deployer
    ? normalizeNonZeroAddress(manifest.deployer, "manifest.deployer")
    : null;

  // 2. Fetch /api/health (supports localhost 127.0.0.1:4100 behind proxy or injected mock)
  let health;
  try {
    health = options.fetchHealth
      ? await options.fetchHealth(options.healthUrl, timeoutMs)
      : await fetchHealthJson(options.healthUrl, timeoutMs);
  } catch (err) {
    if (err instanceof MonitorError) throw err;
    throw new MonitorError("health_http", "Health endpoint request failed");
  }

  if (!health || typeof health !== "object" || Array.isArray(health)) {
    throw new MonitorError(
      "health_json",
      "Health response must be a JSON object",
    );
  }
  if (health.ok !== true) {
    throw new MonitorError("health_ok", "Health endpoint reported ok != true");
  }

  // 3. Strict chainId (97), presetId, rpcUrl, deployBlock, pcsRouter & contract addresses
  if (
    health.chainId !== EXPECTED_CHAIN_ID ||
    manifest.chainId !== EXPECTED_CHAIN_ID
  ) {
    throw new MonitorError("chain", "Health chainId mismatch (expected 97)");
  }
  if (health.network !== "bsc-testnet" || manifest.network !== "bsc-testnet")
    throw new MonitorError("network", "Expected BSC testnet deployment");
  if (String(health.presetId) !== String(manifest.presetId)) {
    throw new MonitorError("preset", "Health presetId does not match manifest");
  }
  if (health.rpcUrl !== manifest.rpcUrl) {
    throw new MonitorError("rpc_url", "Health rpcUrl does not match manifest");
  }
  if (
    !Number.isSafeInteger(health.deployBlock) ||
    health.deployBlock !== manifest.deployBlock
  ) {
    throw new MonitorError(
      "deploy_block",
      "Health deployBlock does not match manifest",
    );
  }
  const pcsRouter = normalizeNonZeroAddress(
    health.pcsRouter,
    "health.pcsRouter",
  );
  if (pcsRouter !== EXPECTED_PCS_TESTNET_ROUTER) {
    throw new MonitorError(
      "pcs_router",
      "Unexpected PancakeSwap V2 testnet router",
    );
  }

  if (!health.addresses || typeof health.addresses !== "object") {
    throw new MonitorError(
      "addresses",
      "Health response missing addresses map",
    );
  }
  for (const [key, expectedAddr] of Object.entries(expectedAddresses)) {
    const actualAddr = normalizeNonZeroAddress(
      health.addresses[key],
      `health.addresses.${key}`,
    );
    if (actualAddr !== expectedAddr) {
      throw new MonitorError("addresses", `Address mismatch for ${key}`);
    }
  }

  // 4. Strict relayer status check: ONLY "ready" passes
  const relayStatus = safeRelayStatusLabel(health.relayStatus);
  if (health.relayStatus !== "ready") {
    throw new MonitorError(
      "relay_status",
      `Relayer status is not ready (${relayStatus})`,
    );
  }

  // 5. Independent relayer account check
  const relayerAddress = normalizeNonZeroAddress(
    health.relayerAddress,
    "health.relayerAddress",
  );
  if (relayerAddress === signerAddress) {
    throw new MonitorError(
      "relayer_account",
      "Relayer account must be independent from Core signer",
    );
  }
  if (
    manifest.ownerAddress &&
    relayerAddress === normalizeNonZeroAddress(manifest.ownerAddress, "manifest.ownerAddress")
  ) {
    throw new MonitorError("relayer_account", "Relayer cannot be the owner");
  }
  if (deployerAddress && relayerAddress === deployerAddress) {
    throw new MonitorError(
      "relayer_account",
      "Relayer account must be independent from deployer",
    );
  }
  if (treasuryAddress && relayerAddress === treasuryAddress) {
    throw new MonitorError(
      "relayer_account",
      "Relayer account must be independent from treasury",
    );
  }
  if (Object.values(expectedAddresses).includes(relayerAddress)) {
    throw new MonitorError(
      "relayer_account",
      "Relayer account collides with protocol contract address",
    );
  }

  // 6. Health block freshness check
  if (
    !Number.isSafeInteger(health.blockNumber) ||
    health.blockNumber < manifest.deployBlock
  ) {
    throw new MonitorError(
      "block_freshness",
      "Invalid or outdated health blockNumber",
    );
  }
  if (
    !Number.isSafeInteger(health.blockTimestamp) ||
    health.blockTimestamp <= 0
  ) {
    throw new MonitorError("block_freshness", "Invalid health blockTimestamp");
  }
  const healthBlockAgeSec = nowSec - health.blockTimestamp;
  if (healthBlockAgeSec > maxBlockAgeSec) {
    throw new MonitorError(
      "block_freshness",
      `Health block is stale (${healthBlockAgeSec}s > ${maxBlockAgeSec}s)`,
    );
  }
  if (health.blockTimestamp - nowSec > MAX_FUTURE_SKEW_SEC) {
    throw new MonitorError(
      "block_freshness",
      "Health blockTimestamp is too far in the future",
    );
  }

  // 7. Read-only RPC verification: chainId === 97, latest block freshness/lag, actual relayer tBNB balance
  const ownsProvider = !options.provider;
  const connection = new ethers.FetchRequest(manifest.rpcUrl);
  connection.timeout = timeoutMs;
  const provider =
    options.provider ||
    new ethers.JsonRpcProvider(connection, EXPECTED_CHAIN_ID, {
      cacheTimeout: -1,
    });

  try {
    try {
      await assertChain(provider, EXPECTED_CHAIN_ID);
    } catch (err) {
      throw new MonitorError(
        "rpc_chain",
        err instanceof ConfigError
          ? err.message
          : "RPC chainId verification failed",
      );
    }

    let latestBlock;
    let balanceWei;
    try {
      [latestBlock, balanceWei] = await Promise.all([
        provider.getBlock("latest"),
        provider.getBalance(relayerAddress),
      ]);
    } catch {
      throw new MonitorError(
        "rpc_read",
        "Failed to read latest block or relayer balance from RPC",
      );
    }

    if (
      !latestBlock ||
      !Number.isSafeInteger(latestBlock.number) ||
      !Number.isSafeInteger(latestBlock.timestamp)
    ) {
      throw new MonitorError("rpc_read", "RPC returned invalid latest block");
    }
    if (latestBlock.number < manifest.deployBlock) {
      throw new MonitorError(
        "rpc_block",
        "RPC head block is behind deployBlock",
      );
    }
    const rpcBlockAgeSec = nowSec - latestBlock.timestamp;
    if (rpcBlockAgeSec < -MAX_FUTURE_SKEW_SEC)
      throw new MonitorError(
        "rpc_block",
        "RPC head timestamp is in the future",
      );
    if (rpcBlockAgeSec > maxBlockAgeSec) {
      throw new MonitorError(
        "rpc_block",
        `RPC head block is stale (${rpcBlockAgeSec}s > ${maxBlockAgeSec}s)`,
      );
    }
    const blockLag = latestBlock.number - health.blockNumber;
    if (blockLag < -maxBlockLag)
      throw new MonitorError("block_freshness", "API far ahead of RPC head");
    if (blockLag > maxBlockLag) {
      throw new MonitorError(
        "block_freshness",
        `Health block lags RPC head by ${blockLag} blocks (> ${maxBlockLag})`,
      );
    }

    if (typeof balanceWei !== "bigint" || balanceWei < 0n) {
      throw new MonitorError(
        "relayer_balance",
        "Invalid relayer balance returned by RPC",
      );
    }
    if (balanceWei < minBalanceWei) {
      throw new MonitorError(
        "relayer_balance",
        `Relayer tBNB balance ${balanceWei.toString()} wei is below minimum ${minBalanceWei.toString()} wei`,
      );
    }

    // A responsive signer does not imply that market history is available.
    let market;
    try {
      market = options.fetchMarket
        ? await options.fetchMarket()
        : await fetchHealthJson(options.healthUrl, timeoutMs, true);
    } catch {
      throw new MonitorError("market", "Market list request failed");
    }
    if (
      !Array.isArray(market?.tokens) ||
      !Number.isSafeInteger(market.blockTimestamp) ||
      Math.abs(market.blockTimestamp - latestBlock.timestamp) > maxBlockAgeSec
    )
      throw new MonitorError("market", "Invalid or stale market list");
    return {
      ok: true,
      marketSize: market.tokens.length,
      chainId: EXPECTED_CHAIN_ID,
      presetId: String(manifest.presetId),
      relayStatus,
      relayerAddress,
      relayerBalanceWei: balanceWei.toString(),
      minBalanceWei: minBalanceWei.toString(),
      healthBlockNumber: health.blockNumber,
      rpcBlockNumber: latestBlock.number,
      blockLag,
      blockAgeSec: healthBlockAgeSec,
    };
  } finally {
    if (ownsProvider && typeof provider.destroy === "function") {
      provider.destroy();
    }
  }
}

function formatSafeError(err) {
  if (err instanceof MonitorError) {
    return {
      ok: false,
      check: err.check,
      error: err.message,
      exitCode: err.exitCode,
    };
  }
  if (err instanceof ConfigError) {
    return {
      ok: false,
      check: "config",
      error: err.message,
      exitCode: 2,
    };
  }
  return {
    ok: false,
    check: "internal",
    error: "Beta monitor check failed due to an unexpected runtime error",
    exitCode: 1,
  };
}

function printUsage() {
  console.log(
    [
      "Usage: node scripts/monitor-beta.cjs [options]",
      "",
      "Read-only BSC Testnet (chainId 97) beta health monitor.",
      "",
      "Options:",
      `  --manifest <path>           Manifest path (default: deployments/bsc-testnet.json)`,
      `  --health-url <url>          Health endpoint (default: ${DEFAULT_HEALTH_URL})`,
      `  --min-balance-wei <int>     Minimum relayer tBNB balance in integer wei (default: ${DEFAULT_MIN_BALANCE_WEI})`,
      `  --max-block-age-sec <int>   Max allowed block age in seconds (default: ${DEFAULT_MAX_BLOCK_AGE_SEC})`,
      `  --max-block-lag <int>       Max allowed block lag vs RPC head (default: ${DEFAULT_MAX_BLOCK_LAG})`,
      `  --timeout-ms <int>          HTTP timeout in ms (default: ${DEFAULT_TIMEOUT_MS})`,
      "  --json                      Print JSON result",
      "  --help, -h                  Show this help",
    ].join("\n"),
  );
}

async function main(argv = process.argv.slice(2), env = process.env) {
  let jsonOutput = argv.includes("--json");
  try {
    const opts = parseArgs(argv, env);
    jsonOutput = opts.json;
    if (opts.help) {
      printUsage();
      return 0;
    }
    const result = await runMonitor(opts);
    if (jsonOutput) {
      console.log(JSON.stringify(result));
    } else {
      console.log(
        `OK chainId=${result.chainId} preset=${result.presetId} relay=${result.relayStatus} relayer=${result.relayerAddress} balanceWei=${result.relayerBalanceWei} minWei=${result.minBalanceWei} block=${result.healthBlockNumber}/${result.rpcBlockNumber} age=${result.blockAgeSec}s`,
      );
    }
    return 0;
  } catch (err) {
    const safe = formatSafeError(err);
    if (jsonOutput) {
      console.error(
        JSON.stringify({ ok: false, check: safe.check, error: safe.error }),
      );
    } else {
      console.error(`FAIL [${safe.check}] ${safe.error}`);
    }
    return safe.exitCode;
  }
}

if (require.main === module) {
  main().then((code) => {
    process.exitCode = code;
  });
}

module.exports = {
  MonitorError,
  DEFAULT_HEALTH_URL,
  DEFAULT_MIN_BALANCE_WEI,
  parseArgs,
  parseWeiInt,
  validateHealthUrl,
  runMonitor,
  formatSafeError,
  main,
};
