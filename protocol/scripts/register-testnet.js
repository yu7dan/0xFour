// Run only through scripts/testnet.cjs with its isolated fork and operator.
const hre = require("hardhat");
const { connectFork } = require("./lib/demo");
const { registerZeroXFour } = require("./lib/register-zeroxfour");
const fs = require("node:fs");
const path = require("node:path");

async function main() {
  const dir = path.resolve(__dirname, "../../../../deployments");
  if (
    hre.network.name !== "bsctestnet" ||
    process.env.FORK_JSON !== path.join(dir, "testnet-fork.json") ||
    !fs.existsSync(path.join(dir, "testnet.pending")) ||
    fs.existsSync(path.join(dir, "bsc-testnet.json"))
  )
    throw Error("Use the testnet runner");
  const ctx = await connectFork(hre);
  const { ethers } = require("ethers");
  const { deploymentWallet } = require("./lib/deployment-wallet");
  const provider = new ethers.JsonRpcProvider(hre.network.config.url, 97, {
    cacheTimeout: -1,
    pollingInterval: 1200,
  });
  ctx.signer = deploymentWallet(
    ethers,
    provider,
    process.env.DEPLOYER_PRIVATE_KEY,
  );
  ctx.registry = ctx.registry.connect(ctx.signer);
  const { manifest } = await registerZeroXFour(
    hre,
    ctx,
    ctx.fork.config.treasury,
  );
  fs.writeFileSync(
    path.join(dir, "testnet-candidate.json"),
    JSON.stringify(manifest, null, 2),
    { flag: "wx" },
  );
}
main().catch(() => {
  console.error(
    "Registration stopped. Check the deployment history before retrying.",
  );
  process.exitCode = 1;
});
