// Read-only. No account or environment file is loaded.
const fs = require("node:fs");
const path = require("node:path");
const fromBackend = require("node:module").createRequire(
  require.resolve("../backend/package.json"),
);
fromBackend("tsx/cjs");
const { statePaths } = require("../backend/src/state.ts");
const { JsonRpcProvider } = fromBackend("ethers");
const {
  ConfigError,
  validateManifest,
  inspectDeployment,
  verifyProofFiles,
} = require("../backend/src/deployment.ts");

// Exercise the production handlers in memory without starting a listener,
// accepting writes, loading accounts or requiring a funded relayer.
async function checkMarkets(m, profile, data, expected) {
  const {
    createMarketApi,
    testnetMarkets,
  } = require("../backend/src/markets.ts");
  const { configuration } = require("../backend/src/runtime.ts");
  const { checkVolume } = require("../backend/src/state.ts");
  const testnet = profile === "testnet";
  const origin = process.env.ZEROXFOUR_WEB_ORIGIN;
  const { api } = configuration({
    ZEROXFOUR_PROFILE: profile,
    ZEROXFOUR_WEB_ORIGIN: origin,
    PUBLIC_BASE_URL: testnet ? origin : undefined,
  });
  if (testnet && process.env.ZEROXFOUR_STATE_DIR)
    checkVolume(process.env.ZEROXFOUR_STATE_DIR, api);
  const provider = testnet ? null : new JsonRpcProvider(m.rpcUrl, undefined, {
    cacheTimeout: -1,
  });
  const metadata = path.join(data, "metadata");
  const markets = testnet
    ? testnetMarkets(m, api, metadata)
    : createMarketApi(m, provider, api, metadata);
  try {
    const { app } = markets;
    const start = performance.now();
    const list = await app.request("/api/tokens");
    if (!list.ok) throw new ConfigError("Could not load market data");
    const { tokens, blockTimestamp, historyGaps } = await list.json();
    if (
      !Array.isArray(tokens) ||
      !Number.isSafeInteger(blockTimestamp) ||
      blockTimestamp <= 0
    )
      throw new ConfigError("Incomplete market response");
    if (
      historyGaps !== undefined &&
      (!Array.isArray(historyGaps) ||
        !historyGaps.every((n) => Number.isSafeInteger(n) && n > 0))
    )
      throw new ConfigError("Incomplete history gap report");
    const listMs = Math.round(performance.now() - start);
    // Limit full detail probes to one project per visible phase.
    // Optional expectation: a named project must be listed, with its detail.
    for (const want of expected) {
      const token = tokens.find(
        (t) =>
          (want.address
            ? t.address.toLowerCase() === want.address.toLowerCase()
            : true) &&
          (want.symbol ? t.symbol === want.symbol : true),
      );
      if (!token)
        throw new ConfigError(
          "Expected project missing from market list: " +
            (want.address || want.symbol),
        );
      const detail = await app.request("/api/tokens/" + token.address);
      const body = await detail.json().catch(() => ({}));
      if (
        detail.status !== 200 ||
        body.token?.address?.toLowerCase() !== token.address.toLowerCase() ||
        body.token?.symbol !== token.symbol ||
        !Array.isArray(body.activity)
      )
        throw new ConfigError(
          "Expected project detail unavailable: " + token.address,
        );
      console.log("Expected project present", {
        address: token.address,
        symbol: token.symbol,
        phase: token.privacy?.lifecyclePhase ?? null,
        activity: body.activity.length,
        commits: Array.isArray(body.commits) ? body.commits.length : null,
        trades: Array.isArray(body.trades) ? body.trades.length : null,
      });
    }
    const phases = new Set();
    for (const token of tokens) {
      const phase = token.privacy?.lifecyclePhase ?? 2;
      const stage = phase < 2 ? "sealed" : phase === 2 ? "curve" : "pool";
      if (phases.has(stage)) continue;
      const detail = await app.request("/api/tokens/" + token.address);
      if (!detail.ok) throw new ConfigError("Project data unavailable");
      const body = await detail.json();
      if (
        body.token?.address !== token.address ||
        !Array.isArray(body.activity)
      )
        throw new ConfigError("Project data mismatch");
      phases.add(stage);
    }
    console.log("Market checks passed", {
      chainId: m.chainId,
      launches: tokens.length,
      listMs,
      checkedStages: [...phases],
      historyGaps: historyGaps ?? [],
    });
  } finally {
    provider?.destroy();
    markets.close?.();
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const profile = argv[0] || "local";
  let markets = false;
  const expected = [];
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--markets") markets = true;
    else if (arg === "--expect" && argv[i + 1]) {
      const value = argv[++i];
      expected.push(
        /^0x[0-9a-fA-F]{40}$/.test(value)
          ? { address: value }
          : { symbol: value },
      );
    } else
      throw new ConfigError(
        "Usage: node scripts/check-deployment.cjs [local|testnet] [--markets] [--expect <address|symbol>]...",
      );
  }
  if (!["local", "testnet"].includes(profile))
    throw new ConfigError(
      "Usage: node scripts/check-deployment.cjs [local|testnet] [--markets] [--expect <address|symbol>]...",
    );
  if (expected.length && !markets)
    throw new ConfigError("--expect requires --markets");
  const file = profile === "local" ? "local-fork.json" : "bsc-testnet.json";
  const { manifest, proof, data } = statePaths(
    path.resolve(__dirname, ".."),
    profile,
    process.env.ZEROXFOUR_STATE_DIR,
  );
  if (!fs.existsSync(manifest))
    throw new ConfigError("Missing deployments/" + file);
  const m = JSON.parse(fs.readFileSync(manifest, "utf8"));
  validateManifest(m, profile);
  if (profile === "testnet") verifyProofFiles(proof, m.proof);
  const provider = new JsonRpcProvider(m.rpcUrl, undefined, {
    cacheTimeout: -1,
  });
  try {
    console.log(
      "Deployment checks passed",
      await inspectDeployment(m, profile, provider),
    );
  } finally {
    provider.destroy();
  }
  if (markets) await checkMarkets(m, profile, data, expected);
}
main().catch((err) => {
  console.error(
    err instanceof ConfigError
      ? err.message
      : "Cannot verify deployment. Check JSON, contract interfaces and RPC availability.",
  );
  process.exitCode = 1;
});
