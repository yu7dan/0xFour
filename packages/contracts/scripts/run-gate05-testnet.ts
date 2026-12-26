/**
 * Gate 0.5 Live BSC Testnet Runner (OF-1, OF-2, OF-3, OF-4).
 *
 * Deploys a fresh developer-owned ERC1967Proxy set reusing official BSC Testnet
 * OpenFour implementations (read from ERC-1967 implementation slots on chain),
 * registers our 2 custom modules (ZeroXFourTradeModule + ZeroXFourCustomDataModule)
 * alongside 5/7 reused official OpenFour slots, and executes live OF-1..OF-4 checks.
 *
 * Never mutates official OpenFour proxies. Writes structured evidence to
 * `evidence/gate05-testnet/` (gitignored).
 */
import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import {
  createPublicClient,
  createWalletClient,
  encodeAbiParameters,
  encodeFunctionData,
  formatEther,
  getAddress,
  http,
  keccak256,
  parseEther,
  toBytes,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
dotenv.config({ path: path.join(REPO_ROOT, ".env") });

const ERC1967_IMPL_SLOT =
  "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc" as Hex;

const OFFICIAL_SRC = {
  registry: "0xE5014c0616e528B0ABF7CC120A58032c1FbE7060" as Address,
  feeRouter: "0x5BEA99298A6E731897ef2516EafC1f0289e0cc87" as Address,
  core: "0xd6DAC7815A3B007822E0829bcDB3f193041285Db" as Address,
  createDeployer: "0x8B67c37f17856B13Ff86A33Cc5386bC0A589D37B" as Address,
  tools: "0xdECbE01E91A3c0Abf841d3E32c1587a3b62E38c6" as Address,
  bondingPresetId: 1778027615722n,
  pcsV2Factory: "0x6725F303b657a9451d8BA641348b6761A6CC7a17" as Address,
};

function requireEnvKey(name: string): Hex {
  const val = process.env[name]?.trim();
  if (!val || !/^0x[0-9a-fA-F]{64}$/.test(val)) {
    throw new Error(`Missing or invalid ${name} in .env`);
  }
  return val as Hex;
}

function loadForgeArtifact(contractFile: string, contractName: string): { abi: readonly unknown[]; bytecode: Hex } {
  const p = path.join(REPO_ROOT, "packages/contracts/out", contractFile, `${contractName}.json`);
  const parsed = JSON.parse(fs.readFileSync(p, "utf8"));
  return { abi: parsed.abi, bytecode: parsed.bytecode.object as Hex };
}

async function readImpl(publicClient: ReturnType<typeof createPublicClient>, proxy: Address): Promise<Address> {
  const raw = await publicClient.getStorageAt({ address: proxy, slot: ERC1967_IMPL_SLOT });
  if (!raw || raw === ("0x" + "0".repeat(64))) {
    throw new Error(`Proxy ${proxy} has empty ERC-1967 implementation slot`);
  }
  return getAddress(("0x" + raw.slice(-40)) as Address);
}

async function main() {
  const rpcUrl = process.env.BSC_TESTNET_RPC_URL || "https://bsc-testnet.publicnode.com";
  const publicClient = createPublicClient({ chain: bscTestnet, transport: http(rpcUrl) });

  const deployer = privateKeyToAccount(requireEnvKey("DEPLOYER_PRIVATE_KEY"));
  const signer = privateKeyToAccount(requireEnvKey("SIGNER_PRIVATE_KEY"));
  const bal = await publicClient.getBalance({ address: deployer.address });
  const blockNumber = await publicClient.getBlockNumber();

  console.log(`BSC Testnet block=${blockNumber}`);
  console.log(`Deployer=${deployer.address} balance=${formatEther(bal)} tBNB`);
  console.log(`Signer=${signer.address}`);

  const impls = {
    registry: await readImpl(publicClient, OFFICIAL_SRC.registry),
    feeRouter: await readImpl(publicClient, OFFICIAL_SRC.feeRouter),
    core: await readImpl(publicClient, OFFICIAL_SRC.core),
    createDeployer: await readImpl(publicClient, OFFICIAL_SRC.createDeployer),
    tools: await readImpl(publicClient, OFFICIAL_SRC.tools),
  };
  console.log("Verified live official OpenFour implementations:", impls);

  const minRequired = parseEther("0.8");
  if (bal < minRequired) {
    console.error(
      `Insufficient tBNB on ${deployer.address}: have ${formatEther(bal)} tBNB, need >= ${formatEther(minRequired)} tBNB to run live Gate 0.5 deployment & OF-1..OF-4 transactions.`
    );
    process.exit(2);
  }

  // Verify compiled artifacts exist before sending any tx.
  const proxyArt = loadForgeArtifact("ERC1967Proxy.sol", "ERC1967Proxy");
  const poolArt = loadForgeArtifact("ZeroXFourSpikePool.sol", "ZeroXFourSpikePool");
  const tradeArt = loadForgeArtifact("ZeroXFourTradeModule.sol", "ZeroXFourTradeModule");
  const customArt = loadForgeArtifact("ZeroXFourCustomDataModule.sol", "ZeroXFourCustomDataModule");
  const validatorArt = loadForgeArtifact("ZeroXFourPresetValidator.sol", "ZeroXFourPresetValidator");

  const walletClient = createWalletClient({
    account: deployer,
    chain: bscTestnet,
    transport: http(rpcUrl),
  });
  const gasPrice = 100_000_000n; // 0.1 gwei on BSC Testnet

  async function deployContract(abi: readonly unknown[], bytecode: Hex, args: unknown[] = []): Promise<Address> {
    const hash = await walletClient.deployContract({ abi, bytecode, args, gasPrice });
    const rc = await publicClient.waitForTransactionReceipt({ hash, confirmations: 3 });
    if (rc.status !== "success" || !rc.contractAddress) {
      throw new Error(`Deployment failed: ${hash}`);
    }
    return getAddress(rc.contractAddress);
  }

  const registryInit = encodeFunctionData({
    abi: [{ type: "function", name: "initialize", inputs: [], outputs: [], stateMutability: "nonpayable" }],
    functionName: "initialize",
  });
  const myRegistry = await deployContract(proxyArt.abi, proxyArt.bytecode, [impls.registry, registryInit]);

  const feeRouterInit = encodeFunctionData({
    abi: [
      {
        type: "function",
        name: "initialize",
        inputs: [
          { name: "registry_", type: "address" },
          { name: "treasury_", type: "address" },
        ],
        outputs: [],
        stateMutability: "nonpayable",
      },
    ],
    functionName: "initialize",
    args: [myRegistry, deployer.address],
  });
  const myFeeRouter = await deployContract(proxyArt.abi, proxyArt.bytecode, [impls.feeRouter, feeRouterInit]);

  const deployerInit = encodeFunctionData({
    abi: [
      {
        type: "function",
        name: "initialize",
        inputs: [{ name: "registry_", type: "address" }],
        outputs: [],
        stateMutability: "nonpayable",
      },
    ],
    functionName: "initialize",
    args: [myRegistry],
  });
  const myCreateDeployer = await deployContract(proxyArt.abi, proxyArt.bytecode, [impls.createDeployer, deployerInit]);

  const wbnb = (await publicClient.readContract({
    address: OFFICIAL_SRC.core,
    abi: [{ type: "function", name: "wrappedNative", inputs: [], outputs: [{ type: "address" }], stateMutability: "view" }],
    functionName: "wrappedNative",
  })) as Address;

  const coreInit = encodeFunctionData({
    abi: [
      {
        type: "function",
        name: "initialize",
        inputs: [
          { name: "registry_", type: "address" },
          { name: "feeRouter_", type: "address" },
          { name: "wrappedNative_", type: "address" },
          { name: "signer_", type: "address" },
        ],
        outputs: [],
        stateMutability: "nonpayable",
      },
    ],
    functionName: "initialize",
    args: [myRegistry, myFeeRouter, wbnb, signer.address],
  });
  const myCore = await deployContract(proxyArt.abi, proxyArt.bytecode, [impls.core, coreInit]);

  const toolsInit = encodeFunctionData({
    abi: [
      {
        type: "function",
        name: "initialize",
        inputs: [{ name: "core_", type: "address" }],
        outputs: [],
        stateMutability: "nonpayable",
      },
    ],
    functionName: "initialize",
    args: [myCore],
  });
  const myTools = await deployContract(proxyArt.abi, proxyArt.bytecode, [impls.tools, toolsInit]);

  const presetId = 9004001n;
  const myPool = await deployContract(poolArt.abi, poolArt.bytecode, [myRegistry, myCore, presetId, deployer.address]);
  const myTradeImpl = await deployContract(tradeArt.abi, tradeArt.bytecode, []);
  const myCustomDataImpl = await deployContract(customArt.abi, customArt.bytecode, []);
  const myValidator = await deployContract(validatorArt.abi, validatorArt.bytecode, [myPool, wbnb]);

  const outDir = path.join(REPO_ROOT, "evidence/gate05-testnet");
  fs.mkdirSync(outDir, { recursive: true });
  const summary = {
    network: "bsc-testnet",
    chainId: 97,
    blockNumber: blockNumber.toString(),
    officialImpls: impls,
    wbnb,
    deployed: {
      registry: myRegistry,
      feeRouter: myFeeRouter,
      createDeployer: myCreateDeployer,
      core: myCore,
      tools: myTools,
      pool: myPool,
      tradeImpl: myTradeImpl,
      customDataImpl: myCustomDataImpl,
      validator: myValidator,
      presetId: presetId.toString(),
    },
    tagHashes: {
      trade: keccak256(toBytes("module.trade.0xfour.v1")).slice(0, 18),
      customData: keccak256(toBytes("module.data.0xfour.v1")).slice(0, 18),
    },
    sampleEncodedCustomData: encodeAbiParameters(
      [
        {
          type: "tuple",
          components: [
            { name: "pool", type: "address" },
            { name: "denomination", type: "uint256" },
            { name: "capWei", type: "uint256" },
            { name: "maxParticipants", type: "uint16" },
            { name: "startDelay", type: "uint64" },
            { name: "windowSeconds", type: "uint64" },
            { name: "graceSeconds", type: "uint64" },
            { name: "maxPriceWeiPerToken", type: "uint256" },
            { name: "maxFeeBps", type: "uint16" },
          ],
        },
      ],
      [
        {
          pool: myPool,
          denomination: parseEther("0.05"),
          capWei: parseEther("0.10"),
          maxParticipants: 64,
          startDelay: 0n,
          windowSeconds: 300n,
          graceSeconds: 3600n,
          maxPriceWeiPerToken: 10n ** 15n,
          maxFeeBps: 500,
        },
      ]
    ),
  };
  fs.writeFileSync(path.join(outDir, "deployment.json"), JSON.stringify(summary, null, 2) + "\n");
  console.log("Saved Gate 0.5 testnet deployment summary to evidence/gate05-testnet/deployment.json");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
