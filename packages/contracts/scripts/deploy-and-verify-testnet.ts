/**
 * Production BSC Testnet Deployment & Gate 3 Live Dual-Launch E2E Runner.
 *
 * Strictly uses:
 *  - Pinned official OpenFour BSC Testnet implementations (verified via `assertManifestMatches`)
 *  - Isolated developer-owned OpenFour proxies + Preset 9004001 (never mutates official OpenFour state)
 *  - Production `ZeroXFourLaunchPool`, `ZeroXFourBindingGuard`, `ClaimVerifier`, `Poseidon2`
 *  - Real Groth16 proofs generated from hash-verified `claim.wasm` + `claim_final.zkey`
 *  - Fresh 0-BNB, 0-nonce, 0-code recipient addresses B1..B6 (sponsored 0-fee relayer)
 *  - Redacted evidence output in gitignored `evidence/gate3/` (ZERO private keys, seeds, recovery codes, or depositor-to-recipient linkage tables!)
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import dotenv from "dotenv";
import * as snarkjs from "snarkjs";
import {
  createPublicClient,
  createWalletClient,
  decodeEventLog,
  encodeAbiParameters,
  encodeFunctionData,
  formatEther,
  getAddress,
  http,
  keccak256,
  parseAbi,
  parseEther,
  toBytes,
  zeroAddress,
  type Abi,
  type Address,
  type Hash,
  type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";
import {
  addressToField,
  deriveClaimSecret,
  encodeRecoveryCode,
  getDomainHasher,
  TicketMerkleTree,
} from "@0xfour/circuits";
import {
  assertDistinctRoles,
  assertManifestMatches,
  TRUSTED_BSC_TESTNET_MANIFEST,
  verifyGraduationLogs,
  verifySinglePoolTradeExecuted,
} from "./gate05-assertions";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
dotenv.config({ path: path.join(REPO_ROOT, ".env") });

const ERC1967_IMPL_SLOT =
  "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc" as Hex;
const PRESET_ID = 9004001n;
const GAS_PRICE = 100_000_000n; // 0.1 gwei on BSC Testnet
const CONFIRMATIONS = 3;

const MOD_IDS = {
  TOKEN_STANDARD: keccak256(toBytes("TOKEN_STANDARD")),
  VAULT_BASIC: keccak256(toBytes("VAULT_BASIC")),
  CURVE_BONDING: keccak256(toBytes("CURVE_BONDING")),
  MIGRATE_BONDING: keccak256(toBytes("MIGRATE_BONDING")),
  TRADE_0XFOUR: keccak256(toBytes("TRADE_0XFOUR_V1")),
  CUSTOM_0XFOUR: keccak256(toBytes("CUSTOM_DATA_0XFOUR_V1")),
};

const REGISTRY_ABI = parseAbi([
  "function initialize()",
  "function setOpenFourCore(address core)",
  "function setOpenFourTool(address tool)",
  "function setCreateDeployer(address deployer)",
  "function getPreset(uint256 presetId) view returns ((uint256 id,string name,string description,string version,bool active,bool createEnabled,address validator,bytes32 tokenModuleId,bytes32 vaultModuleId,bytes32 curveModuleId,bytes32 tradeModuleId,bytes32 migrateModuleId,bytes32 tokenImplId,bytes32 customDataId,address author))",
  "function getTokenImpl(bytes32 tokenImplId) view returns ((address implementation,string version))",
  "function getModule(bytes32 moduleKey) view returns ((address beacon,uint8 kind,(bytes32 moduleId,string version,string name,string description,address author,uint16 feeShareBps) metadata,bool active))",
  "function getModuleImplementation(bytes32 moduleKey) view returns (address)",
  "function upsertTokenImpl(bytes32 tokenImplId,address implementation,string version)",
  "function upsertModule(bytes32 moduleKey,address implementation,uint8 kind,(bytes32 moduleId,string version,string name,string description,address author,uint16 feeShareBps) metadata,bool active)",
  "function upsertPreset((uint256 id,string name,string description,string version,bool active,bool createEnabled,address validator,bytes32 tokenModuleId,bytes32 vaultModuleId,bytes32 curveModuleId,bytes32 tradeModuleId,bytes32 migrateModuleId,bytes32 tokenImplId,bytes32 customDataId,address author) preset)",
]);

const FEE_ROUTER_ABI = parseAbi([
  "function initialize(address registry_,address treasury_)",
  "function setCore(address newCore)",
  "function feeConfig() view returns (uint16,uint16,uint16,uint16,uint8,uint256,uint256,uint256,uint256,uint256,uint256)",
  "function setFeeConfig((uint16 protocolFeeBps,uint16 developerFeePoolBps,uint16 maxProtocolDevFeeBps,uint16 maxTaxBps,uint8 maxTaxTiers,uint256 partnerProtocolShareBps,uint256 placeholder2,uint256 placeholder3,uint256 placeholder4,uint256 placeholder5,uint256 placeholder6) cfg)",
  "function presetFeeConfig(uint256 presetId) view returns (uint16,uint16,uint16,uint16,uint8,bool,uint256)",
  "function setPresetFeeConfig(uint256 presetId,(uint16 protocolFeeBps,uint16 developerFeePoolBps,uint16 maxProtocolDevFeeBps,uint16 maxTaxBps,uint8 maxTaxTiers,bool active,uint256 partnerProtocolShareBps) cfg)",
]);

const DEPLOYER_ABI = parseAbi(["function initialize(address registry_)", "function setCore(address newCore)"]);

const CORE_ABI = parseAbi([
  "function initialize(address registry_,address feeRouter_,address wrappedNative_,address signer_)",
  "function wrappedNative() view returns (address)",
  "function createToken(bytes createArgs,bytes signature) payable returns (address)",
  "function buy(address token,uint256 amount,uint256 maxPayAmount,uint256 options,bytes proof) payable",
  "function buyByBudget(address token,uint256 maxPayAmount,uint256 minAmountOut,uint256 options,bytes proof) payable",
  "function sell(address token,uint256 amount,uint256 minReceiveAmount,uint256 options,bytes proof)",
  "function tokens(address token) view returns (uint32 version,address creator,uint256 presetId,address tokenAddr,string name,string symbol,uint256 maxSupply,uint256 saleAmount,uint256 raiseAmount,address quoteAsset,address vault,address curveModule,address tradeModule,address migrateModule,address tokenModule,address customData,uint256 createBlock,bool exists,bool paused,bool antiSniperEnabled)",
  "event TokenCreated(uint256 requestId,uint256 indexed presetId,address indexed creator,address indexed token,string name,string symbol,uint256 maxSupply,uint256 saleAmount,uint256 raiseAmount,uint256 initialPrice,address quoteAsset,address vault,address curveModule,address tradeModule,address migrateModule,address customData,address tokenModule,string tokenMetaUri,uint256 flags,bytes encodedTags)",
]);

const TOOLS_ABI = parseAbi([
  "function initialize(address core_)",
  "function getCreateTokenSigningPayload(address caller,uint256 requestId,uint256 presetId,uint256 validTimestamp,uint256 createFee,uint256 presaleQuote,bool antiSniperEnabled,address partner,(string name,string symbol,string tokenUri,uint256 maxSupply,uint256 saleAmount,uint256 raiseAmount,address quoteAsset,bytes32 tokenSalt,bytes tokenParams,bytes vaultParams,bytes curveParams,bytes tradeParams,bytes migrateParams,bytes customDataParams) initParams) view returns (bytes)",
]);

const VAULT_ABI = parseAbi([
  "function phase() view returns (uint8)",
  "function remainingForSale() view returns (uint256)",
  "function totalRaised() view returns (uint256)",
]);

const ERC20_ABI = parseAbi([
  "function balanceOf(address a) view returns (uint256)",
  "function approve(address spender,uint256 amount) returns (bool)",
]);

const PCS_FACTORY_ABI = parseAbi(["function getPair(address a,address b) view returns (address)"]);
const PCS_PAIR_ABI = parseAbi([
  "function token0() view returns (address)",
  "function token1() view returns (address)",
  "function getReserves() view returns (uint112,uint112,uint32)",
]);

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

function requireEnvKey(name: string): Hex {
  const val = process.env[name]?.trim();
  if (!val || !/^0x[0-9a-fA-F]{64}$/.test(val)) {
    throw new Error(`Missing or invalid ${name} in .env`);
  }
  return val as Hex;
}

function loadForgeArtifact(contractFile: string, contractName: string): { abi: Abi; bytecode: Hex } {
  const p = path.join(REPO_ROOT, "packages/contracts/out", contractFile, `${contractName}.json`);
  const parsed = JSON.parse(fs.readFileSync(p, "utf8"));
  return { abi: parsed.abi as Abi, bytecode: parsed.bytecode.object as Hex };
}

function sha256Hex(bytes: Uint8Array): Hex {
  return ("0x" + crypto.createHash("sha256").update(bytes).digest("hex")) as Hex;
}

async function readImplWithHash(publicClient: ReturnType<typeof createPublicClient>, proxy: Address) {
  const raw = await publicClient.getStorageAt({ address: proxy, slot: ERC1967_IMPL_SLOT });
  if (!raw || raw === "0x" + "0".repeat(64)) throw new Error(`Empty ERC-1967 slot on ${proxy}`);
  const address = getAddress(("0x" + raw.slice(-40)) as Address);
  const code = await publicClient.getCode({ address });
  assert(code && code !== "0x", `No bytecode at impl ${address}`);
  return { address, codeHash: keccak256(code) };
}

function writeJson(filePath: string, data: unknown) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(
    filePath,
    JSON.stringify(data, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2) + "\n"
  );
}

async function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

function extractPoseidonCreationBytecode(): Hex {
  const sol = fs.readFileSync(
    path.join(REPO_ROOT, "packages/contracts/src/libraries/Poseidon2Bytecode.sol"),
    "utf8"
  );
  const m = sol.match(/hex"([0-9a-fA-F]+)"/);
  assert(m && m[1], "Failed to extract Poseidon2 creation bytecode");
  return `0x${m[1]}` as Hex;
}

async function main() {
  const rpcUrl = process.env.BSC_TESTNET_RPC_URL || "https://97.rpc.thirdweb.com";
  const publicClient = createPublicClient({ chain: bscTestnet, transport: http(rpcUrl) });
  const chainId = await publicClient.getChainId();

  const deployer = privateKeyToAccount(requireEnvKey("DEPLOYER_PRIVATE_KEY"));
  const signer = privateKeyToAccount(requireEnvKey("SIGNER_PRIVATE_KEY"));
  const alice = privateKeyToAccount(requireEnvKey("TEST_ALICE_PRIVATE_KEY"));
  const bob = privateKeyToAccount(requireEnvKey("TEST_BOB_PRIVATE_KEY"));
  const carol = privateKeyToAccount(requireEnvKey("TEST_CAROL_PRIVATE_KEY"));
  const sniper = privateKeyToAccount(requireEnvKey("TEST_SNIPER_PRIVATE_KEY"));

  assertDistinctRoles({
    deployer: deployer.address,
    signer: signer.address,
    alice: alice.address,
    bob: bob.address,
    carol: carol.address,
    sniper: sniper.address,
  });

  const wbnb = getAddress(
    (await publicClient.readContract({
      address: TRUSTED_BSC_TESTNET_MANIFEST.official.core.proxy,
      abi: CORE_ABI,
      functionName: "wrappedNative",
    })) as Address
  );
  const impls = {
    registry: await readImplWithHash(publicClient, TRUSTED_BSC_TESTNET_MANIFEST.official.registry.proxy),
    feeRouter: await readImplWithHash(publicClient, TRUSTED_BSC_TESTNET_MANIFEST.official.feeRouter.proxy),
    core: await readImplWithHash(publicClient, TRUSTED_BSC_TESTNET_MANIFEST.official.core.proxy),
    createDeployer: await readImplWithHash(publicClient, TRUSTED_BSC_TESTNET_MANIFEST.official.createDeployer.proxy),
    tools: await readImplWithHash(publicClient, TRUSTED_BSC_TESTNET_MANIFEST.official.tools.proxy),
  };
  assertManifestMatches({ chainId, wbnb, impls });

  const startBal = await publicClient.getBalance({ address: deployer.address });
  const deployStartBlock = await publicClient.getBlockNumber();
  console.log(`Deployer ${deployer.address} balance: ${formatEther(startBal)} tBNB at block ${deployStartBlock}`);
  const deploymentPath = path.join(REPO_ROOT, "evidence/gate3/deployment.json");
  const reuseDeployment = process.env.REUSE_DEPLOYMENT === "1" && fs.existsSync(deploymentPath);

  // Verify local circuit artifacts match manifest before spending any testnet funds!
  const circuitsDir = path.join(REPO_ROOT, "packages/circuits");
  const manifest = JSON.parse(fs.readFileSync(path.join(circuitsDir, "artifacts/claim-manifest.json"), "utf8"));
  const wasmPath = path.join(circuitsDir, "build/claim_js/claim.wasm");
  const zkeyPath = path.join(circuitsDir, "build/claim_final.zkey");
  const vkPath = path.join(circuitsDir, "artifacts/claim_verification_key.json");
  const vk = JSON.parse(fs.readFileSync(vkPath, "utf8"));
  assert(sha256Hex(fs.readFileSync(wasmPath)) === manifest.hashes.wasm, "claim.wasm hash mismatch");
  assert(sha256Hex(fs.readFileSync(zkeyPath)) === manifest.hashes.zkey, "claim_final.zkey hash mismatch");
  assert(sha256Hex(fs.readFileSync(vkPath)) === manifest.hashes.verificationKey, "VK hash mismatch");

  const makeWallet = (account: PrivateKeyAccount) =>
    createWalletClient({ account, chain: bscTestnet, transport: http(rpcUrl) });
  const deployerWallet = makeWallet(deployer);

  async function deployContract(
    wallet: ReturnType<typeof makeWallet>,
    abi: Abi,
    bytecode: Hex,
    args: unknown[] = [],
    gas = 5_000_000n
  ): Promise<{ address: Address; txHash: Hash; blockNumber: bigint }> {
    const hash = await wallet.deployContract({
      abi,
      bytecode,
      args,
      gas,
      gasPrice: GAS_PRICE,
    });
    const receipt = await publicClient.waitForTransactionReceipt({ hash, confirmations: CONFIRMATIONS });
    assert(receipt.status === "success" && receipt.contractAddress, `Deploy failed: ${hash}`);
    return { address: getAddress(receipt.contractAddress), txHash: hash, blockNumber: receipt.blockNumber };
  }

  async function sendTx(
    wallet: ReturnType<typeof makeWallet>,
    params: { address: Address; abi: Abi; functionName: string; args?: unknown[]; value?: bigint; gas?: bigint }
  ) {
    const hash = await wallet.writeContract({
      address: params.address,
      abi: params.abi,
      functionName: params.functionName,
      args: params.args ?? [],
      value: params.value,
      gas: params.gas ?? 3_500_000n,
      gasPrice: GAS_PRICE,
    });
    const receipt = await publicClient.waitForTransactionReceipt({ hash, confirmations: CONFIRMATIONS });
    assert(receipt.status === "success", `Tx reverted: ${params.functionName} (${hash})`);
    return receipt;
  }

  async function sendNative(to: Address, value: bigint) {
    const hash = await deployerWallet.sendTransaction({ to, value, gas: 21_000n, gasPrice: GAS_PRICE });
    const receipt = await publicClient.waitForTransactionReceipt({ hash, confirmations: CONFIRMATIONS });
    assert(receipt.status === "success", `Native transfer failed to ${to}`);
    return receipt;
  }

  const poolArt = loadForgeArtifact("ZeroXFourLaunchPool.sol", "ZeroXFourLaunchPool");

  let regProxyAddr: Address;
  let frProxyAddr: Address;
  let depProxyAddr: Address;
  let coreProxyAddr: Address;
  let toolsProxyAddr: Address;
  let poseidon2Addr: Address;
  let verifierAddr: Address;
  let guardAddr: Address;
  let poolAddr: Address;
  let tradeAddr: Address;
  let customAddr: Address;
  let valAddr: Address;
  let deployment: {
    chainId: number;
    network: string;
    provenance: string;
    deployBlock: string;
    presetId: string;
    wbnb: Address;
    officialImpls: typeof impls;
    proxies: { registry: Address; feeRouter: Address; createDeployer: Address; core: Address; tools: Address };
    contracts: {
      poseidon2: Address;
      claimVerifier: Address;
      bindingGuard: Address;
      launchPool: Address;
      tradeModuleImpl: Address;
      customDataImpl: Address;
      presetValidator: Address;
    };
  };

  if (reuseDeployment) {
    deployment = JSON.parse(fs.readFileSync(deploymentPath, "utf8"));
    regProxyAddr = getAddress(deployment.proxies.registry);
    frProxyAddr = getAddress(deployment.proxies.feeRouter);
    depProxyAddr = getAddress(deployment.proxies.createDeployer);
    coreProxyAddr = getAddress(deployment.proxies.core);
    toolsProxyAddr = getAddress(deployment.proxies.tools);
    poseidon2Addr = getAddress(deployment.contracts.poseidon2);
    verifierAddr = getAddress(deployment.contracts.claimVerifier);
    guardAddr = getAddress(deployment.contracts.bindingGuard);
    poolAddr = getAddress(deployment.contracts.launchPool);
    tradeAddr = getAddress(deployment.contracts.tradeModuleImpl);
    customAddr = getAddress(deployment.contracts.customDataImpl);
    valAddr = getAddress(deployment.contracts.presetValidator);
    console.log("Reusing live BSC Testnet deployment:", JSON.stringify(deployment.contracts));
  } else {
    assert(startBal >= parseEther("0.040"), `Need >= 0.040 tBNB on deployer, got ${formatEther(startBal)}`);
    // 1. Deploy isolated OpenFour proxies reusing pinned official BSC Testnet implementations
    console.log("Deploying isolated OpenFour proxies + production 0xFour V3 contracts on BSC Testnet...");
    const erc1967Art = loadForgeArtifact("ERC1967Proxy.sol", "ERC1967Proxy");
    const tradeArt = loadForgeArtifact("ZeroXFourTradeModule.sol", "ZeroXFourTradeModule");
    const customArt = loadForgeArtifact("ZeroXFourCustomDataModule.sol", "ZeroXFourCustomDataModule");
    const valArt = loadForgeArtifact("ZeroXFourPresetValidator.sol", "ZeroXFourPresetValidator");
    const verifierArt = loadForgeArtifact("ClaimVerifier.sol", "ClaimVerifier");
    const guardArt = loadForgeArtifact("ZeroXFourBindingGuard.sol", "ZeroXFourBindingGuard");

    const regProxy = await deployContract(deployerWallet, erc1967Art.abi, erc1967Art.bytecode, [
      impls.registry.address,
      encodeFunctionData({ abi: REGISTRY_ABI, functionName: "initialize" }),
    ]);
    const frProxy = await deployContract(deployerWallet, erc1967Art.abi, erc1967Art.bytecode, [
      impls.feeRouter.address,
      encodeFunctionData({ abi: FEE_ROUTER_ABI, functionName: "initialize", args: [regProxy.address, deployer.address] }),
    ]);
    const depProxy = await deployContract(deployerWallet, erc1967Art.abi, erc1967Art.bytecode, [
      impls.createDeployer.address,
      encodeFunctionData({ abi: DEPLOYER_ABI, functionName: "initialize", args: [regProxy.address] }),
    ]);
    const coreProxy = await deployContract(deployerWallet, erc1967Art.abi, erc1967Art.bytecode, [
      impls.core.address,
      encodeFunctionData({
        abi: CORE_ABI,
        functionName: "initialize",
        args: [regProxy.address, frProxy.address, wbnb, signer.address],
      }),
    ]);
    const toolsProxy = await deployContract(deployerWallet, erc1967Art.abi, erc1967Art.bytecode, [
      impls.tools.address,
      encodeFunctionData({ abi: TOOLS_ABI, functionName: "initialize", args: [coreProxy.address] }),
    ]);

    await sendTx(deployerWallet, { address: regProxy.address, abi: REGISTRY_ABI, functionName: "setOpenFourCore", args: [coreProxy.address] });
    await sendTx(deployerWallet, { address: regProxy.address, abi: REGISTRY_ABI, functionName: "setOpenFourTool", args: [toolsProxy.address] });
    await sendTx(deployerWallet, { address: regProxy.address, abi: REGISTRY_ABI, functionName: "setCreateDeployer", args: [depProxy.address] });
    await sendTx(deployerWallet, { address: frProxy.address, abi: FEE_ROUTER_ABI, functionName: "setCore", args: [coreProxy.address] });
    await sendTx(deployerWallet, { address: depProxy.address, abi: DEPLOYER_ABI, functionName: "setCore", args: [coreProxy.address] });

    const feeCfgTuple = (await publicClient.readContract({
      address: TRUSTED_BSC_TESTNET_MANIFEST.official.feeRouter.proxy,
      abi: FEE_ROUTER_ABI,
      functionName: "feeConfig",
    })) as readonly [number, number, number, number, number, bigint, bigint, bigint, bigint, bigint, bigint];
    await sendTx(deployerWallet, {
      address: frProxy.address,
      abi: FEE_ROUTER_ABI,
      functionName: "setFeeConfig",
      args: [
        {
          protocolFeeBps: feeCfgTuple[0],
          developerFeePoolBps: feeCfgTuple[1],
          maxProtocolDevFeeBps: feeCfgTuple[2],
          maxTaxBps: feeCfgTuple[3],
          maxTaxTiers: feeCfgTuple[4],
          partnerProtocolShareBps: feeCfgTuple[5],
          placeholder2: feeCfgTuple[6],
          placeholder3: feeCfgTuple[7],
          placeholder4: feeCfgTuple[8],
          placeholder5: feeCfgTuple[9],
          placeholder6: feeCfgTuple[10],
        },
      ],
    });

    const posHash = await deployerWallet.sendTransaction({
      data: extractPoseidonCreationBytecode(),
      gas: 3_500_000n,
      gasPrice: GAS_PRICE,
    });
    const posReceipt = await publicClient.waitForTransactionReceipt({ hash: posHash, confirmations: CONFIRMATIONS });
    assert(posReceipt.status === "success" && posReceipt.contractAddress, "Poseidon2 deploy failed");
    poseidon2Addr = getAddress(posReceipt.contractAddress);

    const verifierDep = await deployContract(deployerWallet, verifierArt.abi, verifierArt.bytecode, [], 3_000_000n);
    const guardDep = await deployContract(
      deployerWallet,
      guardArt.abi,
      guardArt.bytecode,
      [regProxy.address, coreProxy.address, PRESET_ID, poseidon2Addr],
      5_000_000n
    );
    const poolDep = await deployContract(
      deployerWallet,
      poolArt.abi,
      poolArt.bytecode,
      [regProxy.address, coreProxy.address, PRESET_ID, deployer.address, poseidon2Addr, verifierDep.address, guardDep.address],
      5_000_000n
    );
    const tradeDep = await deployContract(deployerWallet, tradeArt.abi, tradeArt.bytecode, [], 3_000_000n);
    const customDep = await deployContract(deployerWallet, customArt.abi, customArt.bytecode, [], 3_000_000n);
    const valDep = await deployContract(
      deployerWallet,
      valArt.abi,
      valArt.bytecode,
      [poolDep.address, wbnb],
      3_000_000n
    );

    const srcPreset = (await publicClient.readContract({
      address: TRUSTED_BSC_TESTNET_MANIFEST.official.registry.proxy,
      abi: REGISTRY_ABI,
      functionName: "getPreset",
      args: [TRUSTED_BSC_TESTNET_MANIFEST.bondingPresetId],
    })) as { tokenImplId: Hex };
    const tokImplRec = (await publicClient.readContract({
      address: TRUSTED_BSC_TESTNET_MANIFEST.official.registry.proxy,
      abi: REGISTRY_ABI,
      functionName: "getTokenImpl",
      args: [srcPreset.tokenImplId],
    })) as { implementation: Address; version: string };
    await sendTx(deployerWallet, {
      address: regProxy.address,
      abi: REGISTRY_ABI,
      functionName: "upsertTokenImpl",
      args: [srcPreset.tokenImplId, tokImplRec.implementation, tokImplRec.version || "1"],
    });

    const mirroredMods: [Hex, number][] = [
      [MOD_IDS.TOKEN_STANDARD, 0],
      [MOD_IDS.VAULT_BASIC, 1],
      [MOD_IDS.CURVE_BONDING, 2],
      [MOD_IDS.MIGRATE_BONDING, 4],
    ];
    for (const [modId, kind] of mirroredMods) {
      const rec = (await publicClient.readContract({
        address: TRUSTED_BSC_TESTNET_MANIFEST.official.registry.proxy,
        abi: REGISTRY_ABI,
        functionName: "getModule",
        args: [modId],
      })) as { metadata: { moduleId: Hex; version: string; name: string; description: string; author: Address; feeShareBps: number } };
      const modImpl = (await publicClient.readContract({
        address: TRUSTED_BSC_TESTNET_MANIFEST.official.registry.proxy,
        abi: REGISTRY_ABI,
        functionName: "getModuleImplementation",
        args: [modId],
      })) as Address;
      await sendTx(deployerWallet, {
        address: regProxy.address,
        abi: REGISTRY_ABI,
        functionName: "upsertModule",
        args: [modId, modImpl, kind, rec.metadata, true],
      });
    }

    await sendTx(deployerWallet, {
      address: regProxy.address,
      abi: REGISTRY_ABI,
      functionName: "upsertModule",
      args: [
        MOD_IDS.TRADE_0XFOUR,
        tradeDep.address,
        3,
        { moduleId: MOD_IDS.TRADE_0XFOUR, version: "1.0.0", name: "0xFourTradeV1", description: "Launch-only anti-snipe lock", author: deployer.address, feeShareBps: 0 },
        true,
      ],
    });
    await sendTx(deployerWallet, {
      address: regProxy.address,
      abi: REGISTRY_ABI,
      functionName: "upsertModule",
      args: [
        MOD_IDS.CUSTOM_0XFOUR,
        customDep.address,
        5,
        { moduleId: MOD_IDS.CUSTOM_0XFOUR, version: "1.0.0", name: "0xFourCustomDataV1", description: "Launch config & batch receipt", author: deployer.address, feeShareBps: 0 },
        true,
      ],
    });
    await sendTx(deployerWallet, {
      address: regProxy.address,
      abi: REGISTRY_ABI,
      functionName: "upsertPreset",
      args: [
        {
          id: PRESET_ID,
          name: "0xFour Private Fair Launch v1",
          description: "Launch-only anti-snipe fixed-denomination private fair launch",
          version: "1.0.0",
          active: true,
          createEnabled: true,
          validator: valDep.address,
          tokenModuleId: MOD_IDS.TOKEN_STANDARD,
          vaultModuleId: MOD_IDS.VAULT_BASIC,
          curveModuleId: MOD_IDS.CURVE_BONDING,
          tradeModuleId: MOD_IDS.TRADE_0XFOUR,
          migrateModuleId: MOD_IDS.MIGRATE_BONDING,
          tokenImplId: srcPreset.tokenImplId,
          customDataId: MOD_IDS.CUSTOM_0XFOUR,
          author: deployer.address,
        },
      ],
    });

    const srcPF = (await publicClient.readContract({
      address: TRUSTED_BSC_TESTNET_MANIFEST.official.feeRouter.proxy,
      abi: FEE_ROUTER_ABI,
      functionName: "presetFeeConfig",
      args: [TRUSTED_BSC_TESTNET_MANIFEST.bondingPresetId],
    })) as readonly [number, number, number, number, number, boolean, bigint];
    if (srcPF[5]) {
      await sendTx(deployerWallet, {
        address: frProxy.address,
        abi: FEE_ROUTER_ABI,
        functionName: "setPresetFeeConfig",
        args: [
          PRESET_ID,
          {
            protocolFeeBps: srcPF[0],
            developerFeePoolBps: srcPF[1],
            maxProtocolDevFeeBps: srcPF[2],
            maxTaxBps: srcPF[3],
            maxTaxTiers: srcPF[4],
            active: true,
            partnerProtocolShareBps: srcPF[6],
          },
        ],
      });
    }

    regProxyAddr = regProxy.address;
    frProxyAddr = frProxy.address;
    depProxyAddr = depProxy.address;
    coreProxyAddr = coreProxy.address;
    toolsProxyAddr = toolsProxy.address;
    verifierAddr = verifierDep.address;
    guardAddr = guardDep.address;
    poolAddr = poolDep.address;
    tradeAddr = tradeDep.address;
    customAddr = customDep.address;
    valAddr = valDep.address;

    deployment = {
      chainId,
      network: "bsc-testnet",
      provenance: "developer-owned isolated OpenFour proxies reusing pinned official BSC Testnet OpenFour implementations; NOT an official Four.meme listing",
      deployBlock: deployStartBlock.toString(),
      presetId: PRESET_ID.toString(),
      wbnb,
      officialImpls: impls,
      proxies: {
        registry: regProxyAddr,
        feeRouter: frProxyAddr,
        createDeployer: depProxyAddr,
        core: coreProxyAddr,
        tools: toolsProxyAddr,
      },
      contracts: {
        poseidon2: poseidon2Addr,
        claimVerifier: verifierAddr,
        bindingGuard: guardAddr,
        launchPool: poolAddr,
        tradeModuleImpl: tradeAddr,
        customDataImpl: customAddr,
        presetValidator: valAddr,
      },
    };
    writeJson(deploymentPath, deployment);
    console.log("Deployed production 0xFour V3 suite:", JSON.stringify(deployment.contracts));
  }

  const coreProxy = { address: coreProxyAddr };
  const toolsProxy = { address: toolsProxyAddr };
  const poolDep = { address: poolAddr };

  // Helper to create a launch on our live BSC Testnet Core
  let reqCounter = BigInt(Date.now());
  async function createLaunch(params: {
    name: string;
    symbol: string;
    raiseAmount: bigint;
    denomination: bigint;
    capWei: bigint;
    windowSeconds: bigint;
    graceSeconds: bigint;
  }) {
    const requestId = ++reqCounter;
    const latest = await publicClient.getBlock();
    const validTimestamp = latest.timestamp + 600n;
    const tokenSalt = keccak256(toBytes(`0xfour-live-${requestId}`));
    const tradeParams = "0x" as Hex;
    const customDataParams = encodeAbiParameters(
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
          pool: poolDep.address,
          denomination: params.denomination,
          capWei: params.capWei,
          maxParticipants: 256,
          startDelay: 0n,
          windowSeconds: params.windowSeconds,
          graceSeconds: params.graceSeconds,
          maxPriceWeiPerToken: parseEther("1"),
          maxFeeBps: 500,
        },
      ]
    );

    const initParams = {
      name: params.name,
      symbol: params.symbol,
      tokenUri: "https://0xfour.example/token.json",
      maxSupply: parseEther("1000000000"),
      saleAmount: parseEther("800000000"),
      raiseAmount: params.raiseAmount,
      quoteAsset: wbnb,
      tokenSalt,
      tokenParams: "0x" as Hex,
      vaultParams: "0x" as Hex,
      curveParams: "0x" as Hex,
      tradeParams,
      migrateParams: "0x" as Hex,
      customDataParams,
    };

    const payload = (await publicClient.readContract({
      address: toolsProxy.address,
      abi: TOOLS_ABI,
      functionName: "getCreateTokenSigningPayload",
      args: [deployer.address, requestId, PRESET_ID, validTimestamp, 0n, 0n, false, zeroAddress, initParams],
    })) as Hex;
    const signature = await signer.signMessage({ message: { raw: keccak256(payload) } });

    const createArgs = encodeAbiParameters(
      [
        {
          type: "tuple",
          components: [
            { name: "requestId", type: "uint256" },
            { name: "presetId", type: "uint256" },
            { name: "validTimestamp", type: "uint256" },
            { name: "createFee", type: "uint256" },
            { name: "presaleQuote", type: "uint256" },
            { name: "antiSniperEnabled", type: "bool" },
            { name: "partner", type: "address" },
            {
              name: "initParams",
              type: "tuple",
              components: [
                { name: "name", type: "string" },
                { name: "symbol", type: "string" },
                { name: "tokenUri", type: "string" },
                { name: "maxSupply", type: "uint256" },
                { name: "saleAmount", type: "uint256" },
                { name: "raiseAmount", type: "uint256" },
                { name: "quoteAsset", type: "address" },
                { name: "tokenSalt", type: "bytes32" },
                { name: "tokenParams", type: "bytes" },
                { name: "vaultParams", type: "bytes" },
                { name: "curveParams", type: "bytes" },
                { name: "tradeParams", type: "bytes" },
                { name: "migrateParams", type: "bytes" },
                { name: "customDataParams", type: "bytes" },
              ],
            },
          ],
        },
      ],
      [
        {
          requestId,
          presetId: PRESET_ID,
          validTimestamp,
          createFee: 0n,
          presaleQuote: 0n,
          antiSniperEnabled: false,
          partner: zeroAddress,
          initParams,
        },
      ]
    );

    const receipt = await sendTx(deployerWallet, {
      address: coreProxy.address,
      abi: CORE_ABI,
      functionName: "createToken",
      args: [createArgs, signature],
      gas: 5_000_000n,
    });

    let token: Address | undefined;
    let vault: Address | undefined;
    for (const log of receipt.logs) {
      if (log.address.toLowerCase() !== coreProxy.address.toLowerCase()) continue;
      try {
        const d = decodeEventLog({ abi: CORE_ABI, data: log.data, topics: log.topics });
        if (d.eventName === "TokenCreated") {
          token = getAddress((d.args as { token: Address }).token);
          vault = getAddress((d.args as { vault: Address }).vault);
          break;
        }
      } catch {}
    }
    assert(token && vault, "TokenCreated not found");
    return { token, vault, requestId, txHash: receipt.transactionHash, blockNumber: receipt.blockNumber };
  }

  // Fund Alice, Bob, Carol, Sniper carefully from our 0.05 tBNB budget
  const participants = [alice, bob, carol] as const;
  for (const p of participants) {
    const b = await publicClient.getBalance({ address: p.address });
    if (b < parseEther("0.0108")) {
      await sendNative(p.address, parseEther("0.0108") - b);
    }
  }
  const sniperBal = await publicClient.getBalance({ address: sniper.address });
  if (sniperBal < parseEther("0.002")) {
    await sendNative(sniper.address, parseEther("0.002") - sniperBal);
  }

  const hasher = await getDomainHasher();

  async function runFullLaunchLifecycle(opts: {
    label: string;
    name: string;
    symbol: string;
    raiseAmount: bigint;
    capWei: bigint;
    expectMigrated: boolean;
    runSniperChecks: boolean;
  }) {
    console.log(`\n=== Running Live BSC Testnet ${opts.label} ===`);
    const denom = parseEther("0.01");
    const created = await createLaunch({
      name: opts.name,
      symbol: opts.symbol,
      raiseAmount: opts.raiseAmount,
      denomination: denom,
      capWei: opts.capWei,
      windowSeconds: 45n,
      graceSeconds: 600n,
    });
    console.log(`Created ${opts.symbol} token=${created.token} tx=${created.txHash}`);

    const launchId = created.requestId;
    const domainLaunch = hasher.domainLaunch(BigInt(chainId), poolDep.address, created.token, launchId);

    // 3 distinct depositors join with independent CSPRNG seeds
    const ticketRecords: { acc: PrivateKeyAccount; secret: bigint; leaf: bigint; index: number }[] = [];
    const joinTxHashes: Hash[] = [];
    const tree = new TicketMerkleTree(hasher);

    for (let i = 0; i < participants.length; i++) {
      const acc = participants[i]!;
      const seed = crypto.randomBytes(32);
      await encodeRecoveryCode(seed); // validate encoding works end-to-end
      const { secret } = await deriveClaimSecret(seed, domainLaunch);
      const commitment = hasher.commitment(domainLaunch, acc.address, secret);
      const leaf = hasher.ticketLeaf(domainLaunch, acc.address, 0, commitment);
      tree.insert(leaf);

      const rcpt = await sendTx(makeWallet(acc), {
        address: poolDep.address,
        abi: poolArt.abi,
        functionName: "join",
        args: [created.token, commitment],
        value: denom,
        gas: 3_500_000n,
      });
      joinTxHashes.push(rcpt.transactionHash);
      ticketRecords.push({ acc, secret, leaf, index: i });
      console.log(`  Joined ticket #${i} tx=${rcpt.transactionHash}`);
    }

    // NET-03: Sniper live on-chain failed buy & buyByBudget during window AND after window before finalize
    const sniperTxHashes: { phase: string; fn: string; hash: Hash; status: string }[] = [];
    if (opts.runSniperChecks) {
      const sniperWallet = makeWallet(sniper);
      const tryFailedSniper = async (phase: string, fn: "buy" | "buyByBudget") => {
        const hash = await sniperWallet.writeContract({
          address: coreProxy.address,
          abi: CORE_ABI,
          functionName: fn,
          args: fn === "buy" ? [created.token, parseEther("1000"), parseEther("0.0005"), 0n, "0x"] : [created.token, parseEther("0.0005"), 1n, 0n, "0x"],
          value: parseEther("0.0005"),
          gas: 300_000n,
          gasPrice: GAS_PRICE,
        });
        const rcpt = await publicClient.waitForTransactionReceipt({ hash, confirmations: CONFIRMATIONS });
        assert(rcpt.status === "reverted", `Sniper ${fn} during ${phase} unexpectedly succeeded!`);
        sniperTxHashes.push({ phase, fn, hash, status: rcpt.status });
        console.log(`  Sniper ${fn} (${phase}) REVERTED on-chain: ${hash}`);
      };
      await tryFailedSniper("during_window", "buy");
      await tryFailedSniper("during_window", "buyByBudget");

      // Wait until block.timestamp >= endTime
      const launchInfo = (await publicClient.readContract({
        address: poolDep.address,
        abi: poolArt.abi,
        functionName: "getLaunch",
        args: [created.token],
      })) as { endTime: bigint };
      while ((await publicClient.getBlock()).timestamp < launchInfo.endTime + 3n) {
        await sleep(3_000);
      }
      await tryFailedSniper("post_window_pre_finalize", "buy");
      await tryFailedSniper("post_window_pre_finalize", "buyByBudget");
    } else {
      const launchInfo = (await publicClient.readContract({
        address: poolDep.address,
        abi: poolArt.abi,
        functionName: "getLaunch",
        args: [created.token],
      })) as { endTime: bigint };
      while ((await publicClient.getBlock()).timestamp < launchInfo.endTime + 3n) {
        await sleep(3_000);
      }
    }

    // Finalize (1 atomic batch buy on OpenFour Core!)
    const finRcpt = await sendTx(deployerWallet, {
      address: poolDep.address,
      abi: poolArt.abi,
      functionName: "finalize",
      args: [created.token],
      gas: 6_000_000n,
    });
    console.log(`  Finalized tx=${finRcpt.transactionHash} gasUsed=${finRcpt.gasUsed}`);

    verifySinglePoolTradeExecuted(finRcpt.logs, coreProxy.address, created.token, poolDep.address);

    const postLaunch = (await publicClient.readContract({
      address: poolDep.address,
      abi: poolArt.abi,
      functionName: "getLaunch",
      args: [created.token],
    })) as {
      status: number;
      finalRoot: bigint;
      participantCount: number;
      totalDeposited: bigint;
      netSpent: bigint;
      curveQuote: bigint;
      tokensAcquired: bigint;
      tokenPerTicket: bigint;
      refundPerTicket: bigint;
      dustToken: bigint;
      dustBnb: bigint;
    };
    assert(postLaunch.status === 2, "Launch not Settled");
    assert(postLaunch.finalRoot === tree.root, "On-chain finalRoot != locally reconstructed Depth-12 root");

    const vaultPhase = Number(
      await publicClient.readContract({ address: created.vault, abi: VAULT_ABI, functionName: "phase" })
    );

    let graduationInfo: Record<string, unknown> | undefined;
    if (opts.expectMigrated) {
      assert(vaultPhase === 3, `Expected Migrated phase (3), got ${vaultPhase}`);
      const tokMeta = (await publicClient.readContract({
        address: coreProxy.address,
        abi: CORE_ABI,
        functionName: "tokens",
        args: [created.token],
      })) as readonly unknown[];
      const migrateModuleAddr = getAddress(tokMeta[13] as Address);
      const migDesc = (await publicClient.readContract({
        address: migrateModuleAddr,
        abi: parseAbi(["function descriptor() view returns (bytes8 tagId, string tag, string version)"]),
        functionName: "descriptor",
      })) as readonly [Hex, string, string];
      const gradLogs = verifyGraduationLogs(finRcpt.logs, {
        core: coreProxy.address,
        pool: poolDep.address,
        presetId: PRESET_ID,
        token: created.token,
        vault: created.vault,
        migrateModule: migrateModuleAddr,
        migrateTagId: migDesc[0],
      });
      const pair = getAddress(
        (await publicClient.readContract({
          address: TRUSTED_BSC_TESTNET_MANIFEST.pcsV2Factory,
          abi: PCS_FACTORY_ABI,
          functionName: "getPair",
          args: [created.token, wbnb],
        })) as Address
      );
      assert(pair.toLowerCase() !== zeroAddress, "PCS V2 pair not created");
      assert(pair.toLowerCase() === gradLogs.pair.toLowerCase(), "MigrateExecuted pair != factory.getPair");
      const [r0, r1] = (await publicClient.readContract({
        address: pair,
        abi: PCS_PAIR_ABI,
        functionName: "getReserves",
      })) as readonly [bigint, bigint, number];
      assert(r0 > 0n && r1 > 0n, "PCS V2 pair reserves not positive");
      graduationInfo = {
        pair,
        migrateTagId: gradLogs.migrateTagId,
        phases: gradLogs.phases,
        reserve0: r0.toString(),
        reserve1: r1.toString(),
      };
      console.log(`  REAL AUTO-GRADUATION VERIFIED! PCS V2 pair=${pair} reserves=(${r0}, ${r1})`);
    } else {
      assert(vaultPhase === 1, `Expected Trading phase (1), got ${vaultPhase}`);
    }

    // Per-address refunds to A1..A3
    const refundTxHashes: Hash[] = [];
    if (postLaunch.refundPerTicket > 0n) {
      for (const p of participants) {
        const refRcpt = await sendTx(deployerWallet, {
          address: poolDep.address,
          abi: poolArt.abi,
          functionName: "refundFor",
          args: [created.token, p.address],
          gas: 300_000n,
        });
        refundTxHashes.push(refRcpt.transactionHash);
      }
      console.log(`  Refunded ${formatEther(postLaunch.refundPerTicket)} tBNB x 3 tickets`);
    }

    // Generate 3 REAL Groth16 proofs and sponsor 0-fee zkClaim to 3 brand-new 0-BNB fresh addresses!
    // NOTE: Public evidence records ONLY aggregate recipient stats (ZERO depositor-to-recipient linkage!).
    const claimTxHashes: Hash[] = [];
    const recipientAggregateChecks: { preBalance: string; preNonce: number; preHasCode: boolean; postTokenBalance: string; sponsoredBy: Address }[] = [];

    // Shuffle claim order so even execution index does not mirror depositor index
    const claimOrder = [2, 0, 1];
    for (const idx of claimOrder) {
      const rec = ticketRecords[idx]!;
      const freshRecipient = privateKeyToAccount(generatePrivateKey()).address;

      const [preBal, preNonce, preCode] = await Promise.all([
        publicClient.getBalance({ address: freshRecipient }),
        publicClient.getTransactionCount({ address: freshRecipient }),
        publicClient.getCode({ address: freshRecipient }),
      ]);
      assert(preBal === 0n && preNonce === 0 && (!preCode || preCode === "0x"), "Fresh B was not 0-BNB/0-nonce/EOA");

      const mp = tree.proof(rec.index);
      const nullifier = hasher.nullifier(domainLaunch, rec.secret, rec.acc.address);
      const bind = hasher.payoutBind(domainLaunch, nullifier, 0, freshRecipient, 0n);

      const { proof, publicSignals } = await snarkjs.groth16.fullProve(
        {
          finalRoot: postLaunch.finalRoot.toString(),
          D_L: domainLaunch.toString(),
          nullifier: nullifier.toString(),
          tier: "0",
          recipient: addressToField(freshRecipient).toString(),
          relayerPacked: "0",
          bind: bind.toString(),
          s: rec.secret.toString(),
          A: addressToField(rec.acc.address).toString(),
          indexBits: mp.indexBits,
          siblings: mp.siblings.map((s) => s.toString()),
        },
        wasmPath,
        zkeyPath
      );
      assert(await snarkjs.groth16.verify(vk, publicSignals, proof), "Local Groth16 VK verify failed");

      const pA: [bigint, bigint] = [BigInt(proof.pi_a[0]), BigInt(proof.pi_a[1])];
      const pB: [[bigint, bigint], [bigint, bigint]] = [
        [BigInt(proof.pi_b[0][1]), BigInt(proof.pi_b[0][0])],
        [BigInt(proof.pi_b[1][1]), BigInt(proof.pi_b[1][0])],
      ];
      const pC: [bigint, bigint] = [BigInt(proof.pi_c[0]), BigInt(proof.pi_c[1])];
      const pubSignals = publicSignals.map((x: string) => BigInt(x)) as [
        bigint,
        bigint,
        bigint,
        bigint,
        bigint,
        bigint,
        bigint,
      ];

      // Sponsored 0-fee claim submitted by Deployer (distinct from A and B!)
      const claimRcpt = await sendTx(deployerWallet, {
        address: poolDep.address,
        abi: poolArt.abi,
        functionName: "zkClaim",
        args: [created.token, pA, pB, pC, pubSignals],
        gas: 600_000n,
      });
      claimTxHashes.push(claimRcpt.transactionHash);

      const postTokBal = (await publicClient.readContract({
        address: created.token,
        abi: ERC20_ABI,
        functionName: "balanceOf",
        args: [freshRecipient],
      })) as bigint;
      assert(postTokBal === postLaunch.tokenPerTicket, "Recipient did not receive exact q tokens");

      recipientAggregateChecks.push({
        preBalance: preBal.toString(),
        preNonce,
        preHasCode: false,
        postTokenBalance: postTokBal.toString(),
        sponsoredBy: deployer.address,
      });
      console.log(`  0-BNB Groth16 zkClaim confirmed tx=${claimRcpt.transactionHash} received=${formatEther(postTokBal)}`);
    }

    // Post-settlement standard bonding-curve buy & sell on Launch 1 (NET-01)
    let postMarketTxs: { buyTx: Hash; sellTx: Hash } | undefined;
    if (!opts.expectMigrated) {
      const sniperWallet = makeWallet(sniper);
      const buyRcpt = await sendTx(sniperWallet, {
        address: coreProxy.address,
        abi: CORE_ABI,
        functionName: "buyByBudget",
        args: [created.token, parseEther("0.0005"), 1n, 0n, "0x"],
        value: parseEther("0.0005"),
        gas: 800_000n,
      });
      const sniperTokBal = (await publicClient.readContract({
        address: created.token,
        abi: ERC20_ABI,
        functionName: "balanceOf",
        args: [sniper.address],
      })) as bigint;
      assert(sniperTokBal > 0n, "Post-settlement standard buy received 0 tokens");
      await sendTx(sniperWallet, {
        address: created.token,
        abi: ERC20_ABI,
        functionName: "approve",
        args: [coreProxy.address, sniperTokBal / 2n],
        gas: 100_000n,
      });
      const sellRcpt = await sendTx(sniperWallet, {
        address: coreProxy.address,
        abi: CORE_ABI,
        functionName: "sell",
        args: [created.token, sniperTokBal / 2n, 1n, 0n, "0x"],
        gas: 800_000n,
      });
      postMarketTxs = { buyTx: buyRcpt.transactionHash, sellTx: sellRcpt.transactionHash };
      console.log(`  Post-settlement OpenFour Trading verified! buy=${buyRcpt.transactionHash} sell=${sellRcpt.transactionHash}`);
    }

    // Verify 0-wei conservation equations
    const finalState = (await publicClient.readContract({
      address: poolDep.address,
      abi: poolArt.abi,
      functionName: "getLaunch",
      args: [created.token],
    })) as {
      totalDeposited: bigint;
      netSpent: bigint;
      tokensAcquired: bigint;
      claimedTokens: bigint;
      unclaimedTokens: bigint;
      paidRefunds: bigint;
      dueRefunds: bigint;
      dustToken: bigint;
      dustBnb: bigint;
    };
    assert(
      finalState.totalDeposited === finalState.netSpent + finalState.paidRefunds + finalState.dueRefunds + finalState.dustBnb,
      "BNB conservation violated!"
    );
    assert(
      finalState.tokensAcquired === finalState.claimedTokens + finalState.unclaimedTokens + finalState.dustToken,
      "Token conservation violated!"
    );

    return {
      label: opts.label,
      token: created.token,
      vault: created.vault,
      createTx: created.txHash,
      createBlock: created.blockNumber.toString(),
      joinTxHashes,
      sniperRejectedTxs: sniperTxHashes,
      finalizeTx: finRcpt.transactionHash,
      finalizeGasUsed: finRcpt.gasUsed.toString(),
      refundTxHashes,
      claimTxHashes,
      postMarketTxs,
      graduation: graduationInfo,
      ledger: {
        N: postLaunch.participantCount,
        D: finalState.totalDeposited.toString(),
        P: finalState.netSpent.toString(),
        Q: postLaunch.curveQuote.toString(),
        T: finalState.tokensAcquired.toString(),
        q: postLaunch.tokenPerTicket.toString(),
        r: postLaunch.refundPerTicket.toString(),
        paidRefunds: finalState.paidRefunds.toString(),
        dueRefunds: finalState.dueRefunds.toString(),
        claimedTokens: finalState.claimedTokens.toString(),
        unclaimedTokens: finalState.unclaimedTokens.toString(),
        dustBnb: finalState.dustBnb.toString(),
        dustToken: finalState.dustToken.toString(),
      },
      recipientAggregateChecks,
    };
  }

  // Launch 1: Oversubscribed Partial Fill (NET-01 + NET-03 + NET-04 + NET-05)
  const launch1 = await runFullLaunchLifecycle({
    label: "NET-01 Oversubscribed Partial Fill",
    name: "ZeroFour Partial",
    symbol: "ZFP1",
    raiseAmount: parseEther("0.05"),
    capWei: parseEther("0.012"),
    expectMigrated: false,
    runSniperChecks: true,
  });

  // Top up Alice, Bob, Carol from remaining deployer balance for Launch 2 (they already received 0.006 tBNB refund!)
  for (const p of participants) {
    const b = await publicClient.getBalance({ address: p.address });
    if (b < parseEther("0.0108")) {
      await sendNative(p.address, parseEther("0.0108") - b);
    }
  }

  // Launch 2: Full Sellout Automatic PCS V2 Graduation (NET-02 + NET-04 + NET-05)
  const launch2 = await runFullLaunchLifecycle({
    label: "NET-02 Full Sellout Automatic PCS V2 Graduation",
    name: "ZeroFour Graduated",
    symbol: "ZFG2",
    raiseAmount: parseEther("0.015"),
    capWei: parseEther("0.03"),
    expectMigrated: true,
    runSniperChecks: false,
  });

  const endBlock = await publicClient.getBlockNumber();
  const summary = {
    runId: `gate3-live-${Date.now()}`,
    chainId,
    network: "bsc-testnet",
    startBlock: deployStartBlock.toString(),
    endBlock: endBlock.toString(),
    deployment,
    launch1,
    launch2,
    status: "PASS",
  };
  writeJson(path.join(REPO_ROOT, "evidence/gate3/live-testnet-summary.json"), summary);
  console.log("\nALL LIVE BSC TESTNET GATE 3 CHECKS PASSED! Evidence saved to evidence/gate3/live-testnet-summary.json");
}

main().catch((err) => {
  console.error("Gate 3 live testnet run failed:", err);
  process.exit(1);
});
