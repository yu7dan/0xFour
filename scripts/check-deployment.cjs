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

async function main() {
  const profile = process.argv[2] || "local";
  if (!["local", "testnet"].includes(profile) || process.argv.length > 3)
    throw new ConfigError(
      "Usage: node scripts/check-deployment.cjs [local|testnet]",
    );
  const file = profile === "local" ? "local-fork.json" : "bsc-testnet.json";
  const { manifest, proof } = statePaths(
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
}
main().catch((err) => {
  console.error(
    err instanceof ConfigError
      ? err.message
      : "Cannot verify deployment. Check JSON, contract interfaces and RPC availability.",
  );
  process.exitCode = 1;
});
