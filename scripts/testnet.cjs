// BSC testnet only. Default mode reads the public source and compiles without a key.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");
const { createRequire } = require("node:module");
const root = path.resolve(__dirname, "..");
const upstream = path.join(root, "openfour-docs");
const outputs = path.join(root, "deployments");
const backend = createRequire(path.join(root, "backend/package.json"));
backend("tsx/cjs");
const { ethers } = backend("ethers");
const {
  inspectDeployment,
  validateManifest,
  assertChain,
  ConfigError,
  proofFiles,
  verifyProofFiles,
} = require("../backend/src/deployment.ts");
const { publicRpc } = require("../protocol/scripts/lib/registration-guard.js");
const pin = "079a45e9c3358c9f357c84f336c7d915c9f0e9fc";
const proofDir = path.join(root, "circuits/build");
const manifest = path.join(outputs, "bsc-testnet.json");
const pending = path.join(outputs, "testnet.pending");
const fork = path.join(outputs, "testnet-fork.json");
const candidate = path.join(outputs, "testnet-candidate.json");
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
function check(ok, message) {
  if (!ok) throw new ConfigError(message);
}

function prepare() {
  // Use the pinned toolkit in a separate tree. Never import local .env files,
  // generated artifacts, workbench state or the existing local fork's output.
  const stage = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "four-testnet-")),
  );
  const dev = path.join(stage, "openfour-docs/developer");
  const startup = path.join(dev, "startup");
  const proxy = path.join(dev, "fork-deploy");
  const data = path.join(stage, "deployments");
  fs.mkdirSync(path.dirname(dev));
  fs.mkdirSync(data);
  fs.symlinkSync(
    path.join(root, "circuits"),
    path.join(stage, "circuits"),
    "dir",
  );
  const tar = execFileSync(
    "git",
    [
      "-C",
      upstream,
      "archive",
      pin,
      "developer/startup",
      "developer/fork-deploy",
      "developer/package.json",
    ],
    { maxBuffer: 64 * 1024 * 1024 },
  );
  execFileSync("tar", ["-x", "-C", path.dirname(dev)], { input: tar });
  fs.symlinkSync(
    path.join(upstream, "developer/node_modules"),
    path.join(dev, "node_modules"),
    "dir",
  );
  for (const name of ["scripts", "contracts", "test"])
    fs.cpSync(path.join(root, "protocol", name), path.join(startup, name), {
      recursive: true,
    });
  const verifier = "contracts/verifiers/EligibilityGroth16Verifier.sol";
  fs.mkdirSync(path.dirname(path.join(startup, verifier)), { recursive: true });
  fs.copyFileSync(
    path.join(upstream, "developer/startup", verifier),
    path.join(startup, verifier),
  );
  const file = path.join(proxy, "fork-from-chain.js");
  const src = fs.readFileSync(file, "utf8");
  const target = "const network = await provider.getNetwork();";
  for (const expected of [
    target,
    "new ethers.Wallet(pk, provider);",
    "new ethers.JsonRpcProvider(rpc);",
  ])
    check(src.split(expected).length === 2, "Unexpected toolkit version");
  fs.writeFileSync(
    file,
    src
      .replace(
        "new ethers.Wallet(pk, provider);",
        'require("../startup/scripts/lib/deployment-wallet").deploymentWallet(ethers, provider, pk);',
      )
      .replace(
        target,
        target +
          '\n  if (network.chainId !== 97n) throw Error("Testnet required");',
      )
      .replace(
        "new ethers.JsonRpcProvider(rpc);",
        "new ethers.JsonRpcProvider(rpc, 97, { cacheTimeout: -1, pollingInterval: 1200 });",
      ),
  );
  return { stage, dev, startup, proxy, data };
}

async function run(provider, apply) {
  await assertChain(provider, 97);
  if (fs.existsSync(manifest)) {
    const m = read(manifest);
    verifyProofFiles(proofDir, m.proof);
    check(
      m.rpcUrl === provider._getConnection().url,
      "Unexpected existing RPC",
    );
    console.log(
      "Reusing verified deployment",
      await inspectDeployment(m, "testnet", provider),
    );
    return;
  }
  if (apply)
    check(
      ![pending, candidate, fork].some((f) => fs.existsSync(f)),
      "Prior deployment state found. Inspect it before continuing.",
    );
  const { stage, dev, startup, proxy, data } = prepare();
  const env = {
    HOME: os.homedir(),
    PATH: process.env.PATH,
    RPC_URL: publicRpc,
    BSC_TESTNET_RPC_URL: publicRpc,
    DRY_RUN: "1",
  };
  function node(cwd, args, extra = {}) {
    const test = args.includes("test");
    try {
      execFileSync(process.execPath, args, {
        cwd,
        env: { ...env, ...extra },
        stdio: test ? "inherit" : "pipe",
        timeout: extra.DRY_RUN === "0" ? 1800000 : 600000,
        maxBuffer: 8000000,
      });
    } catch {
      throw new ConfigError(
        test
          ? "Compilation or contract tests failed"
          : cwd === startup
            ? "Registration failed. Check the staged fork and operator."
            : extra.DRY_RUN === "0"
              ? "Developer fork deployment interrupted"
              : "Source inspection failed. Check public RPC availability.",
      );
    }
  }
  const hh = path.join(dev, "node_modules/.bin/hardhat");
  console.log("Checking public source on BSC testnet (97)");
  node(proxy, ["fork-from-chain.js"]);
  console.log("Compiling and testing the isolated preset");
  const proof = proofFiles(proofDir).hashes;
  node(startup, [hh, "test", "--network", "hardhat", "test/zeroxfour.test.js"]);
  verifyProofFiles(proofDir, proof);
  const compiled = read(
    path.join(
      startup,
      "artifacts/contracts/verifiers/EligibilityGroth16Verifier.sol/EligibilityGroth16Verifier.json",
    ),
  );
  proof.verifier = ethers.keccak256(compiled.deployedBytecode);
  if (!apply) {
    console.log("Read-only checks passed. No testnet transactions sent.");
    fs.rmSync(stage, { recursive: true, force: true });
    return;
  }
  const operator = process.env.ZEROXFOUR_OPERATOR;
  const key = process.env.ZEROXFOUR_TESTNET_DEPLOYER_KEY;
  check(
    operator && key && ethers.isAddress(operator),
    "A dedicated testnet operator is required",
  );
  const wallet = new ethers.Wallet(key);
  check(wallet.address === ethers.getAddress(operator), "Operator mismatch");
  check(
    (await provider.getBalance(wallet.address)) >= ethers.parseEther("0.01"),
    "Reserve at least 0.01 tBNB for testnet deployment",
  );
  await assertChain(provider, 97);
  fs.mkdirSync(outputs, { recursive: true });
  const startNonce = await provider.getTransactionCount(operator, "pending");
  check(
    startNonce === (await provider.getTransactionCount(operator)),
    "Pending operator transaction",
  );
  const journal = path.join(outputs, "testnet-transactions");
  fs.mkdirSync(journal, { mode: 0o700 });
  fs.writeFileSync(
    path.join(journal, "start.json"),
    JSON.stringify({ startNonce, operator }),
    { flag: "wx", mode: 0o600 },
  );
  fs.writeFileSync(pending, JSON.stringify({ stage, operator, chainId: 97 }), {
    flag: "wx",
    mode: 0o600,
  });
  // After this point errors leave a journal. Never blindly repeat a broadcast.
  const signer = {
    DEPLOYER_PRIVATE_KEY: key,
    DRY_RUN: "0",
    ZEROXFOUR_OPERATOR: operator,
    ZEROXFOUR_JOURNAL: journal,
  };
  node(proxy, ["fork-from-chain.js"], signer);
  fs.copyFileSync(
    path.join(proxy, "out/fork-deployment.json"),
    fork,
    fs.constants.COPYFILE_EXCL,
  );
  const config = read(fork);
  check(
    config.chainId === 97 && config.deployer === wallet.address,
    "Unexpected fork output",
  );
  const isolatedFork = path.join(data, "testnet-fork.json");
  fs.copyFileSync(fork, isolatedFork);
  fs.copyFileSync(pending, path.join(data, "testnet.pending"));
  await assertChain(provider, 97);
  node(
    startup,
    [
      hh,
      "run",
      "--network",
      "bsctestnet",
      "--no-compile",
      "scripts/register-testnet.js",
    ],
    {
      ...signer,
      FORK_JSON: isolatedFork,
      ZEROXFOUR_REGISTER: "97",
      ZEROXFOUR_OPERATOR: operator,
    },
  );
  const deployed = read(path.join(data, "testnet-candidate.json"));
  fs.writeFileSync(candidate, JSON.stringify({ ...deployed, proof }, null, 2), {
    flag: "wx",
  });
  verifyProofFiles(proofDir, proof);
  const result = await inspectDeployment(read(candidate), "testnet", provider);
  fs.linkSync(candidate, manifest);
  fs.unlinkSync(candidate);
  fs.unlinkSync(pending);
  console.log("Verified deployment", result);
  fs.rmSync(stage, { recursive: true, force: true });
}
async function main() {
  const arg = process.argv[2] || "--check";
  check(
    process.argv.length <= 3 && ["--check", "--apply"].includes(arg),
    "Usage: node scripts/testnet.cjs [--check|--apply]",
  );
  const existing = fs.existsSync(manifest) ? read(manifest) : null;
  if (existing) validateManifest(existing, "testnet");
  const url = existing ? existing.rpcUrl : publicRpc;
  const provider = new ethers.JsonRpcProvider(url, 97, {
    cacheTimeout: -1,
  });
  try {
    await run(provider, arg === "--apply");
  } finally {
    provider.destroy();
  }
}
main().catch((e) => {
  console.error(
    e instanceof ConfigError
      ? e.message
      : "Testnet preparation failed. Check RPC, setup and local deployment state.",
  );
  if (fs.existsSync(pending))
    console.error(
      "Do not resubmit. Reconcile deployments/testnet.pending and on-chain transactions.",
    );
  process.exitCode = 1;
});
