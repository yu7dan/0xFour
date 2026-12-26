/**
 * Gate 0.5 Live BSC Testnet Harness (OF-1, OF-2, OF-3, OF-4).
 *
 * Uses strict pinned manifest verification (`TRUSTED_BSC_TESTNET_MANIFEST`), pairwise-distinct
 * role checks, exact custom-error selector decoding (`assertExactCustomError`), and full
 * 3-confirmation receipt + event reconciliation matching `OpenFourSpikeForkTest`.
 */
import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import {
  createPublicClient,
  createWalletClient,
  decodeAbiParameters,
  decodeEventLog,
  encodeAbiParameters,
  encodeFunctionData,
  encodePacked,
  formatEther,
  getAddress,
  http,
  keccak256,
  parseAbi,
  parseEther,
  toBytes,
  zeroAddress,
  zeroHash,
  type Abi,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";
import {
  assertDistinctRoles,
  assertExactCustomError,
  assertManifestMatches,
  observeLockedEstimate,
  TRUSTED_BSC_TESTNET_MANIFEST,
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
  "function presetFeeConfig(uint256 presetId) view returns (uint16 protocolFeeBps,uint16 developerFeePoolBps,uint16 maxProtocolDevFeeBps,uint16 maxTaxBps,uint8 maxTaxTiers,bool active,uint256 partnerProtocolShareBps)",
  "function setPresetFeeConfig(uint256 presetId,(uint16 protocolFeeBps,uint16 developerFeePoolBps,uint16 maxProtocolDevFeeBps,uint16 maxTaxBps,uint8 maxTaxTiers,bool active,uint256 partnerProtocolShareBps) cfg)",
]);

const DEPLOYER_ABI = parseAbi(["function initialize(address registry_)", "function setCore(address newCore)"]);

const CORE_ABI = parseAbi([
  "function initialize(address registry_,address feeRouter_,address wrappedNative_,address signer_)",
  "function wrappedNative() view returns (address)",
  "function createToken(bytes createArgs,bytes signature) payable returns (address)",
  "function buy(address token,uint256 amount,uint256 maxPayAmount,uint256 options,bytes proof) payable",
  "function buyByBudget(address token,uint256 maxPayAmount,uint256 minAmountOut,uint256 options,bytes proof) payable",
  "event TokenCreated(uint256 requestId,uint256 indexed presetId,address indexed creator,address indexed token,string name,string symbol,uint256 maxSupply,uint256 saleAmount,uint256 raiseAmount,uint256 initialPrice,address quoteAsset,address vault,address curveModule,address tradeModule,address migrateModule,address customData,address tokenModule,string tokenMetaUri,uint256 flags,bytes encodedTags)",
  "event TradeExecuted(address indexed token,address indexed trader,uint256 indexed presetId,bool isBuy,address quoteAsset,address vault,uint256 requestedTokenAmount,uint256 tokenAmount,uint256 curveQuoteAmount,uint256 traderQuoteAmount,uint256 lastPrice,uint256 slippageLimit,uint256 protocolFee,uint256 taxFee,uint256 devFee,uint256 antiSniperFee,uint256 totalRaised,uint256 remainingForSale)",
  "event PhaseTransition(address indexed token,uint8 from,uint8 to,address operator)",
  "event MigrateExecuted(uint256 indexed presetId,address indexed caller,address indexed token,address vault,address migrateModule,bytes8 migrateTagId,uint256 totalRaised,uint256 remainingForSale,bytes32 hookDataHash,uint8 migratedDataVersion,bytes encodedMigratedData)",
]);

const TOOLS_ABI = parseAbi([
  "function initialize(address core_)",
  "function estimateBuy(address token,address trader,uint256 amount,uint256 options,bytes proof) returns ((uint256 curveQuote,uint256 totalFee,uint256 userPays,uint256 userReceives,uint256 tokenAmount,uint256 executionPrice))",
  "function estimateBuyByBudget(address token,address trader,uint256 maxPayAmount,uint256 options,bytes proof) returns ((uint256 curveQuote,uint256 totalFee,uint256 userPays,uint256 userReceives,uint256 tokenAmount,uint256 executionPrice))",
  "function estimateSell(address token,address trader,uint256 amount,uint256 options,bytes proof) returns ((uint256 curveQuote,uint256 totalFee,uint256 userPays,uint256 userReceives,uint256 tokenAmount,uint256 executionPrice))",
]);

const VAULT_ABI = parseAbi([
  "function phase() view returns (uint8)",
  "function remainingForSale() view returns (uint256)",
]);

const CUSTOM_DATA_VIEW_ABI = parseAbi([
  "function batchExecuted() view returns (bool)",
  "function batchExecutedAmount() view returns (uint256)",
  "function batchTraderQuote() view returns (uint256)",
  "function batchCurveQuote() view returns (uint256)",
]);

const TOKEN_VIEW_ABI = parseAbi(["function migrateModule() view returns (address)"]);
const PCS_FACTORY_ABI = parseAbi(["function getPair(address tokenA,address tokenB) view returns (address)"]);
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

async function main() {
  const rpcUrl = process.env.BSC_TESTNET_RPC_URL || "https://bsc-testnet.publicnode.com";
  const publicClient = createPublicClient({ chain: bscTestnet, transport: http(rpcUrl) });
  const chainId = await publicClient.getChainId();

  const deployer = privateKeyToAccount(requireEnvKey("DEPLOYER_PRIVATE_KEY"));
  const signer = privateKeyToAccount(requireEnvKey("SIGNER_PRIVATE_KEY"));
  const alice = privateKeyToAccount(requireEnvKey("TEST_ALICE_PRIVATE_KEY"));
  const bob = privateKeyToAccount(requireEnvKey("TEST_BOB_PRIVATE_KEY"));
  const carol = privateKeyToAccount(requireEnvKey("TEST_CAROL_PRIVATE_KEY"));
  const sniper = privateKeyToAccount(requireEnvKey("TEST_SNIPER_PRIVATE_KEY"));

  // Enforce strict pairwise-distinct role separation before any chain action.
  assertDistinctRoles({
    deployer: deployer.address,
    signer: signer.address,
    alice: alice.address,
    bob: bob.address,
    carol: carol.address,
    sniper: sniper.address,
  });

  const blockNumber = await publicClient.getBlockNumber();
  const bal = await publicClient.getBalance({ address: deployer.address });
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

  // Pin-verify chainId, WBNB, and all 5 official OpenFour implementation addresses + bytecode hashes.
  assertManifestMatches({ chainId, wbnb, impls });

  const protectedSet = new Set<string>([
    ...Object.values(TRUSTED_BSC_TESTNET_MANIFEST.official).map((x) => x.proxy.toLowerCase()),
    ...Object.values(TRUSTED_BSC_TESTNET_MANIFEST.official).map((x) => x.impl.toLowerCase()),
    TRUSTED_BSC_TESTNET_MANIFEST.wbnb.toLowerCase(),
    TRUSTED_BSC_TESTNET_MANIFEST.pcsV2Factory.toLowerCase(),
  ]);

  const outBase = path.join(REPO_ROOT, "evidence/gate05-testnet");
  const minRequired = parseEther("1.8");
  if (bal < minRequired) {
    for (const id of ["OF-1", "OF-2", "OF-3", "OF-4"]) {
      writeJson(path.join(outBase, id, "result.json"), {
        id,
        environment: "testnet",
        chainId,
        blockNumber,
        deployer: deployer.address,
        balanceWei: bal,
        requiredWei: minRequired,
        manifestVerified: true,
        status: "NOT RUN",
        reason: `Insufficient tBNB on ${deployer.address} (have ${formatEther(bal)}, need >= ${formatEther(minRequired)})`,
      });
    }
    console.error(
      `NOT RUN: ${deployer.address} has ${formatEther(bal)} tBNB; need >= ${formatEther(minRequired)} tBNB to run full Gate 0.5 live BSC Testnet suite.`
    );
    process.exit(2);
  }

  const mkWallet = (account: PrivateKeyAccount) =>
    createWalletClient({ account, chain: bscTestnet, transport: http(rpcUrl) });
  const deployerWallet = mkWallet(deployer);
  const aliceWallet = mkWallet(alice);
  const bobWallet = mkWallet(bob);
  const carolWallet = mkWallet(carol);
  const sniperWallet = mkWallet(sniper);

  const sendAndWait = async (
    wallet: ReturnType<typeof mkWallet>,
    address: Address,
    abi: Abi,
    functionName: string,
    args: readonly unknown[] = [],
    value: bigint = 0n
  ) => {
    assert(!protectedSet.has(address.toLowerCase()), `Refusing tx to protected official address ${address}`);
    const hash = await wallet.writeContract({
      address,
      abi,
      functionName,
      args,
      ...(value > 0n ? { value } : {}),
      gasPrice: GAS_PRICE,
    } as Parameters<typeof wallet.writeContract>[0]);
    const rc = await publicClient.waitForTransactionReceipt({ hash, confirmations: CONFIRMATIONS });
    assert(rc.status === "success", `Tx reverted: ${functionName} (${hash})`);
    return rc;
  };

  const deployContract = async (abi: Abi, bytecode: Hex, args: unknown[] = []): Promise<Address> => {
    const hash = await deployerWallet.deployContract({ abi, bytecode, args, gasPrice: GAS_PRICE });
    const rc = await publicClient.waitForTransactionReceipt({ hash, confirmations: CONFIRMATIONS });
    assert(rc.status === "success" && rc.contractAddress, `Deploy failed: ${hash}`);
    return getAddress(rc.contractAddress);
  };

  const proxyArt = loadForgeArtifact("ERC1967Proxy.sol", "ERC1967Proxy");
  const poolArt = loadForgeArtifact("ZeroXFourSpikePool.sol", "ZeroXFourSpikePool");
  const tradeArt = loadForgeArtifact("ZeroXFourTradeModule.sol", "ZeroXFourTradeModule");
  const customArt = loadForgeArtifact("ZeroXFourCustomDataModule.sol", "ZeroXFourCustomDataModule");
  const validatorArt = loadForgeArtifact("ZeroXFourPresetValidator.sol", "ZeroXFourPresetValidator");

  // 1. Deploy fresh isolated OpenFour proxy set reusing official verified BSC Testnet implementations.
  const myRegistry = await deployContract(proxyArt.abi, proxyArt.bytecode, [
    impls.registry.address,
    encodeFunctionData({ abi: REGISTRY_ABI, functionName: "initialize" }),
  ]);
  const myFeeRouter = await deployContract(proxyArt.abi, proxyArt.bytecode, [
    impls.feeRouter.address,
    encodeFunctionData({ abi: FEE_ROUTER_ABI, functionName: "initialize", args: [myRegistry, deployer.address] }),
  ]);
  const myDeployer = await deployContract(proxyArt.abi, proxyArt.bytecode, [
    impls.createDeployer.address,
    encodeFunctionData({ abi: DEPLOYER_ABI, functionName: "initialize", args: [myRegistry] }),
  ]);
  const myCore = await deployContract(proxyArt.abi, proxyArt.bytecode, [
    impls.core.address,
    encodeFunctionData({ abi: CORE_ABI, functionName: "initialize", args: [myRegistry, myFeeRouter, wbnb, signer.address] }),
  ]);
  const myTools = await deployContract(proxyArt.abi, proxyArt.bytecode, [
    impls.tools.address,
    encodeFunctionData({ abi: TOOLS_ABI, functionName: "initialize", args: [myCore] }),
  ]);

  // 2. Wire isolated proxy set & copy official FeeConfig + 5/7 official slots.
  await sendAndWait(deployerWallet, myRegistry, REGISTRY_ABI, "setOpenFourCore", [myCore]);
  await sendAndWait(deployerWallet, myRegistry, REGISTRY_ABI, "setOpenFourTool", [myTools]);
  await sendAndWait(deployerWallet, myRegistry, REGISTRY_ABI, "setCreateDeployer", [myDeployer]);
  await sendAndWait(deployerWallet, myFeeRouter, FEE_ROUTER_ABI, "setCore", [myCore]);
  await sendAndWait(deployerWallet, myDeployer, DEPLOYER_ABI, "setCore", [myCore]);
  {
    const dustHash = await deployerWallet.sendTransaction({ to: myDeployer, value: 1_000_000_000n, gasPrice: GAS_PRICE });
    const dustRc = await publicClient.waitForTransactionReceipt({ hash: dustHash, confirmations: CONFIRMATIONS });
    assert(dustRc.status === "success", "Failed to fund createDeployer probe dust");
  }

  const srcFeeCfg = (await publicClient.readContract({
    address: TRUSTED_BSC_TESTNET_MANIFEST.official.feeRouter.proxy,
    abi: FEE_ROUTER_ABI,
    functionName: "feeConfig",
  })) as readonly [number, number, number, number, number, bigint, bigint, bigint, bigint, bigint, bigint];
  await sendAndWait(deployerWallet, myFeeRouter, FEE_ROUTER_ABI, "setFeeConfig", [
    {
      protocolFeeBps: srcFeeCfg[0],
      developerFeePoolBps: srcFeeCfg[1],
      maxProtocolDevFeeBps: srcFeeCfg[2],
      maxTaxBps: srcFeeCfg[3],
      maxTaxTiers: srcFeeCfg[4],
      partnerProtocolShareBps: srcFeeCfg[5],
      placeholder2: srcFeeCfg[6],
      placeholder3: srcFeeCfg[7],
      placeholder4: srcFeeCfg[8],
      placeholder5: srcFeeCfg[9],
      placeholder6: srcFeeCfg[10],
    },
  ]);

  const srcPreset = (await publicClient.readContract({
    address: TRUSTED_BSC_TESTNET_MANIFEST.official.registry.proxy,
    abi: REGISTRY_ABI,
    functionName: "getPreset",
    args: [TRUSTED_BSC_TESTNET_MANIFEST.bondingPresetId],
  })) as { tokenImplId: Hex };
  const tokRec = (await publicClient.readContract({
    address: TRUSTED_BSC_TESTNET_MANIFEST.official.registry.proxy,
    abi: REGISTRY_ABI,
    functionName: "getTokenImpl",
    args: [srcPreset.tokenImplId],
  })) as { implementation: Address; version: string };
  await sendAndWait(deployerWallet, myRegistry, REGISTRY_ABI, "upsertTokenImpl", [
    srcPreset.tokenImplId,
    tokRec.implementation,
    tokRec.version || "1",
  ]);

  for (const [modId, kind] of [
    [MOD_IDS.TOKEN_STANDARD, 0],
    [MOD_IDS.VAULT_BASIC, 1],
    [MOD_IDS.CURVE_BONDING, 2],
    [MOD_IDS.MIGRATE_BONDING, 4],
  ] as const) {
    const rec = (await publicClient.readContract({
      address: TRUSTED_BSC_TESTNET_MANIFEST.official.registry.proxy,
      abi: REGISTRY_ABI,
      functionName: "getModule",
      args: [modId],
    })) as { metadata: { moduleId: Hex; version: string; name: string; description: string; author: Address; feeShareBps: number }; active: boolean };
    const modImpl = (await publicClient.readContract({
      address: TRUSTED_BSC_TESTNET_MANIFEST.official.registry.proxy,
      abi: REGISTRY_ABI,
      functionName: "getModuleImplementation",
      args: [modId],
    })) as Address;
    await sendAndWait(deployerWallet, myRegistry, REGISTRY_ABI, "upsertModule", [
      modId,
      modImpl,
      kind,
      rec.metadata,
      rec.active,
    ]);
  }

  // 3. Deploy our 2 custom modules + validator + SpikePool & register Preset 9004001.
  const myPool = await deployContract(poolArt.abi, poolArt.bytecode, [myRegistry, myCore, PRESET_ID, deployer.address]);
  const myTradeImpl = await deployContract(tradeArt.abi, tradeArt.bytecode, []);
  const myCustomImpl = await deployContract(customArt.abi, customArt.bytecode, []);
  const myValidator = await deployContract(validatorArt.abi, validatorArt.bytecode, [myPool, wbnb]);

  await sendAndWait(deployerWallet, myRegistry, REGISTRY_ABI, "upsertModule", [
    MOD_IDS.TRADE_0XFOUR,
    myTradeImpl,
    3,
    {
      moduleId: MOD_IDS.TRADE_0XFOUR,
      version: "1.0.0",
      name: "TRADE_0XFOUR_V1",
      description: "0xFour default-locked fair launch trade gate",
      author: deployer.address,
      feeShareBps: 0,
    },
    true,
  ]);
  await sendAndWait(deployerWallet, myRegistry, REGISTRY_ABI, "upsertModule", [
    MOD_IDS.CUSTOM_0XFOUR,
    myCustomImpl,
    5,
    {
      moduleId: MOD_IDS.CUSTOM_0XFOUR,
      version: "1.0.0",
      name: "CUSTOM_DATA_0XFOUR_V1",
      description: "0xFour immutable launch rules & settlement hook",
      author: deployer.address,
      feeShareBps: 0,
    },
    true,
  ]);
  await sendAndWait(deployerWallet, myRegistry, REGISTRY_ABI, "upsertPreset", [
    {
      id: PRESET_ID,
      name: "0xFour Private Fair Launch v1",
      description: "Single-window uniform-price launch with zero-knowledge private claim",
      version: "1.0.0",
      active: true,
      createEnabled: true,
      validator: myValidator,
      tokenModuleId: MOD_IDS.TOKEN_STANDARD,
      vaultModuleId: MOD_IDS.VAULT_BASIC,
      curveModuleId: MOD_IDS.CURVE_BONDING,
      tradeModuleId: MOD_IDS.TRADE_0XFOUR,
      migrateModuleId: MOD_IDS.MIGRATE_BONDING,
      tokenImplId: srcPreset.tokenImplId,
      customDataId: MOD_IDS.CUSTOM_0XFOUR,
      author: deployer.address,
    },
  ]);

  const srcPF = (await publicClient.readContract({
    address: TRUSTED_BSC_TESTNET_MANIFEST.official.feeRouter.proxy,
    abi: FEE_ROUTER_ABI,
    functionName: "presetFeeConfig",
    args: [TRUSTED_BSC_TESTNET_MANIFEST.bondingPresetId],
  })) as readonly [number, number, number, number, number, boolean, bigint];
  if (srcPF[5]) {
    await sendAndWait(deployerWallet, myFeeRouter, FEE_ROUTER_ABI, "setPresetFeeConfig", [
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
    ]);
  }

  for (const [acct, amt] of [
    [alice.address, parseEther("0.40")],
    [bob.address, parseEther("0.40")],
    [carol.address, parseEther("0.40")],
    [sniper.address, parseEther("0.15")],
  ] as const) {
    const h = await deployerWallet.sendTransaction({ to: acct, value: amt, gasPrice: GAS_PRICE });
    const rc = await publicClient.waitForTransactionReceipt({ hash: h, confirmations: CONFIRMATIONS });
    assert(rc.status === "success", `Funding failed for ${acct}`);
  }

  let nextReq = BigInt(Date.now());
  const buildSignedCreate = async (params: {
    name: string;
    symbol: string;
    raiseAmount: bigint;
    denomination: bigint;
    capWei: bigint;
    windowSeconds: bigint;
    maxPriceWeiPerToken: bigint;
    presaleQuote: bigint;
  }) => {
    const latestBlock = await publicClient.getBlock();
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
          pool: myPool,
          denomination: params.denomination,
          capWei: params.capWei,
          maxParticipants: 64,
          startDelay: 0n,
          windowSeconds: params.windowSeconds,
          graceSeconds: 3600n,
          maxPriceWeiPerToken: params.maxPriceWeiPerToken,
          maxFeeBps: 500,
        },
      ]
    );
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
          requestId: nextReq++,
          presetId: PRESET_ID,
          validTimestamp: latestBlock.timestamp + 3600n,
          createFee: 0n,
          presaleQuote: params.presaleQuote,
          antiSniperEnabled: false,
          partner: zeroAddress,
          initParams: {
            name: params.name,
            symbol: params.symbol,
            tokenUri: "https://example.invalid/meta.json",
            maxSupply: parseEther("10000000000"),
            saleAmount: parseEther("8000000000"),
            raiseAmount: params.raiseAmount,
            quoteAsset: wbnb,
            tokenSalt: zeroHash,
            tokenParams: "0x",
            vaultParams: "0x",
            curveParams: "0x",
            tradeParams: "0x",
            migrateParams: "0x",
            customDataParams,
          },
        },
      ]
    );
    const payloadHash = keccak256(
      encodePacked(
        ["string", "uint256", "address", "bytes32"],
        ["createOpenFourToken", 97n, deployer.address, keccak256(createArgs)]
      )
    );
    const signature = await signer.signMessage({ message: { raw: payloadHash } });
    return { createArgs, signature };
  };

  const createLaunch = async (params: Parameters<typeof buildSignedCreate>[0]) => {
    const { createArgs, signature } = await buildSignedCreate(params);
    const rc = await sendAndWait(deployerWallet, myCore, CORE_ABI, "createToken", [createArgs, signature], params.presaleQuote);
    let tokenAddr: Address | undefined;
    for (const log of rc.logs) {
      if (log.address.toLowerCase() !== myCore.toLowerCase()) continue;
      try {
        const decoded = decodeEventLog({ abi: CORE_ABI, data: log.data, topics: log.topics });
        if (decoded.eventName === "TokenCreated") {
          tokenAddr = getAddress((decoded.args as { token: Address }).token);
          break;
        }
      } catch {
        // non-TokenCreated Core log
      }
    }
    assert(tokenAddr, "TokenCreated not emitted");
    return { token: tokenAddr, receipt: rc };
  };

  const countPoolTradeExecuted = (logs: readonly { address: Address; data: Hex; topics: readonly Hex[] }[], token: Address) => {
    let count = 0;
    for (const log of logs) {
      if (log.address.toLowerCase() !== myCore.toLowerCase()) continue;
      try {
        const decoded = decodeEventLog({ abi: CORE_ABI, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
        if (decoded.eventName === "TradeExecuted") {
          const a = decoded.args as { token: Address; trader: Address };
          assert(getAddress(a.token) === token, "TradeExecuted wrong token");
          assert(getAddress(a.trader) === myPool, "TradeExecuted wrong trader");
          count++;
        }
      } catch {
        // other event
      }
    }
    return count;
  };

  // --- OF-1: 6 locked estimates + exact sniper custom errors (eth_call) + eth_call finalize sim vs 3-confirm receipt ---
  const of1 = await createLaunch({
    name: "OF1 Live",
    symbol: "OF1L",
    raiseAmount: parseEther("0.5"),
    denomination: parseEther("0.01"),
    capWei: parseEther("0.02"),
    windowSeconds: 45n,
    maxPriceWeiPerToken: 10n ** 15n,
    presaleQuote: 0n,
  });
  const estimates = [];
  for (const [label, fn, trader, amt] of [
    ["external.estimateBuy", "estimateBuy", sniper.address, parseEther("1000000")],
    ["external.estimateBuyByBudget", "estimateBuyByBudget", sniper.address, parseEther("0.01")],
    ["external.estimateSell", "estimateSell", sniper.address, parseEther("1000000")],
    ["pool.estimateBuy", "estimateBuy", myPool, parseEther("1000000")],
    ["pool.estimateBuyByBudget", "estimateBuyByBudget", myPool, parseEther("0.01")],
    ["pool.estimateSell", "estimateSell", myPool, parseEther("1000000")],
  ] as const) {
    estimates.push(
      await observeLockedEstimate(label, async () => {
        const sim = await publicClient.simulateContract({
          address: myTools,
          abi: TOOLS_ABI,
          functionName: fn,
          args: [of1.token, trader, amt, 0n, "0x"],
        });
        return sim.result as { userPays: bigint; tokenAmount: bigint };
      })
    );
  }
  const sniperBuyByBudgetErr = await assertExactCustomError(
    "of1.sniper.buyByBudget",
    () =>
      publicClient.simulateContract({
        address: myCore,
        abi: CORE_ABI,
        functionName: "buyByBudget",
        account: sniper.address,
        args: [of1.token, parseEther("0.01"), 1n, 0n, "0x"],
        value: parseEther("0.01"),
      }),
    "CoreErrBudgetNotExecutable"
  );
  const sniperBuyErr = await assertExactCustomError(
    "of1.sniper.buy",
    () =>
      publicClient.simulateContract({
        address: myCore,
        abi: CORE_ABI,
        functionName: "buy",
        account: sniper.address,
        args: [of1.token, parseEther("1000000"), parseEther("0.01"), 0n, "0x"],
        value: parseEther("0.01"),
      }),
    "CoreErrTradeRejected"
  );

  await sendAndWait(aliceWallet, myPool, poolArt.abi, "join", [of1.token], parseEther("0.01"));
  await sendAndWait(bobWallet, myPool, poolArt.abi, "join", [of1.token], parseEther("0.01"));
  await sendAndWait(carolWallet, myPool, poolArt.abi, "join", [of1.token], parseEther("0.01"));
  await sleep(52_000);

  const simFin = await publicClient.simulateContract({
    address: myPool,
    abi: poolArt.abi,
    functionName: "finalize",
    args: [of1.token],
    account: deployer.address,
  });
  const [simP, simT] = simFin.result as readonly [bigint, bigint];
  const finRc = await sendAndWait(deployerWallet, myPool, poolArt.abi, "finalize", [of1.token]);
  const finState = (await publicClient.readContract({
    address: myPool,
    abi: poolArt.abi,
    functionName: "getLaunch",
    args: [of1.token],
  })) as { netSpent: bigint; tokensAcquired: bigint; curveQuote: bigint };
  assert(simP === finState.netSpent && simT === finState.tokensAcquired, "OF-1 sim != live finalize");
  writeJson(path.join(outBase, "OF-1/estimates.json"), { source: "eth_call", observations: estimates });
  writeJson(path.join(outBase, "OF-1/simulation.json"), {
    source: "eth_call_vs_3confirm_receipt",
    simP,
    realP: finState.netSpent,
    diffP: 0n,
    simT,
    realT: finState.tokensAcquired,
    diffT: 0n,
  });
  writeJson(path.join(outBase, "OF-1/receipt.json"), {
    finalizeReceipt: { txHash: finRc.transactionHash, blockNumber: finRc.blockNumber, confirmations: CONFIRMATIONS },
    sniperRejectionsEthCall: [sniperBuyByBudgetErr, sniperBuyErr],
  });
  writeJson(path.join(outBase, "OF-1/result.json"), { id: "OF-1", environment: "testnet", status: "PASS" });

  // --- OF-2: Same-tx presale rejected with exact CoreErrTradeRejected ---
  const of2Ctrl = await createLaunch({
    name: "OF2 Live",
    symbol: "OF2L",
    raiseAmount: parseEther("0.5"),
    denomination: parseEther("0.01"),
    capWei: parseEther("0.02"),
    windowSeconds: 45n,
    maxPriceWeiPerToken: 10n ** 15n,
    presaleQuote: 0n,
  });
  const of2Neg = await buildSignedCreate({
    name: "OF2 Live",
    symbol: "OF2L",
    raiseAmount: parseEther("0.5"),
    denomination: parseEther("0.01"),
    capWei: parseEther("0.02"),
    windowSeconds: 45n,
    maxPriceWeiPerToken: 10n ** 15n,
    presaleQuote: parseEther("0.01"),
  });
  const of2Err = await assertExactCustomError(
    "of2.createToken.presale",
    () =>
      publicClient.simulateContract({
        address: myCore,
        abi: CORE_ABI,
        functionName: "createToken",
        account: deployer.address,
        args: [of2Neg.createArgs, of2Neg.signature],
        value: parseEther("0.01"),
      }),
    "CoreErrTradeRejected"
  );
  writeJson(path.join(outBase, "OF-2/positive.json"), {
    source: "3confirm_receipt",
    token: of2Ctrl.token,
    txHash: of2Ctrl.receipt.transactionHash,
    blockNumber: of2Ctrl.receipt.blockNumber,
  });
  writeJson(path.join(outBase, "OF-2/rejection-trace.json"), { source: "eth_call", ...of2Err });
  writeJson(path.join(outBase, "OF-2/result.json"), { id: "OF-2", environment: "testnet", status: "PASS" });

  // --- OF-3: 4 budget tiers (K-1, K, K+1, ceil(110%K)) + exact CoreErrSlippage minOut revert ---
  const of3Probe = await createLaunch({
    name: "OF3 Probe",
    symbol: "OF3P",
    raiseAmount: parseEther("0.1"),
    denomination: parseEther("0.05"),
    capWei: parseEther("0.15"),
    windowSeconds: 45n,
    maxPriceWeiPerToken: 10n ** 15n,
    presaleQuote: 0n,
  });
  await sendAndWait(aliceWallet, myPool, poolArt.abi, "join", [of3Probe.token], parseEther("0.05"));
  await sendAndWait(bobWallet, myPool, poolArt.abi, "join", [of3Probe.token], parseEther("0.05"));
  await sendAndWait(carolWallet, myPool, poolArt.abi, "join", [of3Probe.token], parseEther("0.05"));
  await sleep(52_000);
  const simProbe = await publicClient.simulateContract({
    address: myPool,
    abi: poolArt.abi,
    functionName: "finalize",
    args: [of3Probe.token],
    account: deployer.address,
  });
  const [fullCostK] = simProbe.result as readonly [bigint, bigint];
  const ceil110K = (fullCostK * 110n + 99n) / 100n;

  const of3Tiers: unknown[] = [];
  for (const [label, u] of [
    ["K-1", fullCostK - 1n],
    ["K", fullCostK],
    ["K+1", fullCostK + 1n],
    ["ceil(110%K)", ceil110K],
  ] as const) {
    const t = await createLaunch({
      name: `OF3 ${label}`,
      symbol: "OF3T",
      raiseAmount: parseEther("0.1"),
      denomination: parseEther("0.05"),
      capWei: u,
      windowSeconds: 45n,
      maxPriceWeiPerToken: 10n ** 15n,
      presaleQuote: 0n,
    });
    await sendAndWait(aliceWallet, myPool, poolArt.abi, "join", [t.token], parseEther("0.05"));
    await sendAndWait(bobWallet, myPool, poolArt.abi, "join", [t.token], parseEther("0.05"));
    await sendAndWait(carolWallet, myPool, poolArt.abi, "join", [t.token], parseEther("0.05"));
    await sleep(52_000);
    const rc = await sendAndWait(deployerWallet, myPool, poolArt.abi, "finalize", [t.token]);
    const tradeCount = countPoolTradeExecuted(rc.logs, t.token);
    assert(tradeCount === 1, `OF-3 ${label}: expected 1 TradeExecuted, got ${tradeCount}`);

    const st = (await publicClient.readContract({
      address: myPool,
      abi: poolArt.abi,
      functionName: "getLaunch",
      args: [t.token],
    })) as { vault: Address; customData: Address; netSpent: bigint; tokensAcquired: bigint; curveQuote: bigint; maxFeeBps: number };
    const [hookExec, hookTraderQ, hookCurveQ, ph, rem] = await Promise.all([
      publicClient.readContract({ address: st.customData, abi: CUSTOM_DATA_VIEW_ABI, functionName: "batchExecutedAmount" }) as Promise<bigint>,
      publicClient.readContract({ address: st.customData, abi: CUSTOM_DATA_VIEW_ABI, functionName: "batchTraderQuote" }) as Promise<bigint>,
      publicClient.readContract({ address: st.customData, abi: CUSTOM_DATA_VIEW_ABI, functionName: "batchCurveQuote" }) as Promise<bigint>,
      publicClient.readContract({ address: st.vault, abi: VAULT_ABI, functionName: "phase" }) as Promise<number>,
      publicClient.readContract({ address: st.vault, abi: VAULT_ABI, functionName: "remainingForSale" }) as Promise<bigint>,
    ]);
    assert(st.netSpent <= u, `OF-3 ${label}: P > U`);
    assert(st.netSpent === hookTraderQ, `OF-3 ${label}: P != hook.traderQuote`);
    assert(st.tokensAcquired === hookExec, `OF-3 ${label}: T != hook.executedAmount`);
    assert(st.curveQuote === hookCurveQ, `OF-3 ${label}: Q != hook.curveQuote`);
    assert((st.netSpent - st.curveQuote) * 10_000n <= st.curveQuote * BigInt(st.maxFeeBps), `OF-3 ${label}: fee cap exceeded`);
    if (label === "K-1") {
      assert(ph === 1 && rem > 0n, `OF-3 K-1: expected Trading & rem > 0, got phase=${ph} rem=${rem}`);
    } else {
      assert(ph === 3 && rem === 0n, `OF-3 ${label}: expected Migrated & rem == 0, got phase=${ph} rem=${rem}`);
      if (label === "K+1" || label === "ceil(110%K)") {
        assert(st.netSpent < u, `OF-3 ${label}: expected P < U native change`);
      }
    }
    of3Tiers.push({
      label,
      source: "3confirm_receipt",
      U: u,
      P: st.netSpent,
      change: u - st.netSpent,
      Q: st.curveQuote,
      T: st.tokensAcquired,
      phase: ph,
      remaining: rem,
      tradeExecutedCount: tradeCount,
      txHash: rc.transactionHash,
      blockNumber: rc.blockNumber,
    });
  }

  const of3MinOut = await createLaunch({
    name: "OF3 MinOut",
    symbol: "OF3M",
    raiseAmount: parseEther("0.5"),
    denomination: parseEther("0.01"),
    capWei: parseEther("0.02"),
    windowSeconds: 45n,
    maxPriceWeiPerToken: 1n,
    presaleQuote: 0n,
  });
  await sendAndWait(aliceWallet, myPool, poolArt.abi, "join", [of3MinOut.token], parseEther("0.01"));
  await sendAndWait(bobWallet, myPool, poolArt.abi, "join", [of3MinOut.token], parseEther("0.01"));
  await sendAndWait(carolWallet, myPool, poolArt.abi, "join", [of3MinOut.token], parseEther("0.01"));
  await sleep(52_000);
  const minOutErr = await assertExactCustomError(
    "of3.minOut",
    () =>
      publicClient.simulateContract({
        address: myPool,
        abi: poolArt.abi,
        functionName: "finalize",
        args: [of3MinOut.token],
        account: deployer.address,
      }),
    "CoreErrSlippage"
  );
  writeJson(path.join(outBase, "OF-3/capacity.json"), { fullCostK, tiers: of3Tiers, minOutCheckEthCall: minOutErr });
  writeJson(path.join(outBase, "OF-3/result.json"), { id: "OF-3", environment: "testnet", status: "PASS" });

  // --- OF-4: Full sellout atomic native graduation on live BSC Testnet ---
  const of4 = of3Probe;
  const gradRc = await sendAndWait(deployerWallet, myPool, poolArt.abi, "finalize", [of4.token]);
  const gradTradeCount = countPoolTradeExecuted(gradRc.logs, of4.token);
  assert(gradTradeCount === 1, `OF-4: expected 1 TradeExecuted, got ${gradTradeCount}`);

  const gradState = (await publicClient.readContract({
    address: myPool,
    abi: poolArt.abi,
    functionName: "getLaunch",
    args: [of4.token],
  })) as { vault: Address; netSpent: bigint; tokensAcquired: bigint; curveQuote: bigint };
  const rtMigrateModule = getAddress(
    (await publicClient.readContract({ address: of4.token, abi: TOKEN_VIEW_ABI, functionName: "migrateModule" })) as Address
  );
  assert(gradState.netSpent < parseEther("0.15"), "OF-4 live: expected P < U over-capacity change");

  let migrateEventPair: Address | undefined;
  let migrateTag: Hex | undefined;
  let migrateCount = 0;
  const phases: string[] = [];
  for (const log of gradRc.logs) {
    if (log.address.toLowerCase() !== myCore.toLowerCase()) continue;
    try {
      const decoded = decodeEventLog({ abi: CORE_ABI, data: log.data, topics: log.topics });
      if (decoded.eventName === "PhaseTransition") {
        const a = decoded.args as { token: Address; from: number; to: number };
        assert(getAddress(a.token) === of4.token, "OF-4 PhaseTransition wrong token");
        phases.push(`${a.from}->${a.to}`);
      }
      if (decoded.eventName === "MigrateExecuted") {
        migrateCount++;
        const a = decoded.args as {
          presetId: bigint;
          token: Address;
          vault: Address;
          migrateModule: Address;
          migrateTagId: Hex;
          migratedDataVersion: number;
          encodedMigratedData: Hex;
        };
        assert(a.presetId === PRESET_ID, "OF-4 MigrateExecuted.presetId mismatch");
        assert(getAddress(a.token) === of4.token, "OF-4 MigrateExecuted.token mismatch");
        assert(getAddress(a.vault) === getAddress(gradState.vault), "OF-4 MigrateExecuted.vault mismatch");
        assert(getAddress(a.migrateModule) === rtMigrateModule, "OF-4 MigrateExecuted.migrateModule mismatch");
        assert(a.migrateTagId === TRUSTED_BSC_TESTNET_MANIFEST.expectedMigrateTagId, "OF-4 migrateTagId mismatch");
        assert(a.migratedDataVersion === 1, "OF-4 migratedDataVersion mismatch");
        migrateTag = a.migrateTagId;
        const [pair] = decodeAbiParameters([{ type: "address" }], a.encodedMigratedData);
        migrateEventPair = getAddress(pair);
      }
    } catch {
      // non-matching event
    }
  }
  assert(migrateCount === 1, `OF-4 expected 1 MigrateExecuted, got ${migrateCount}`);
  assert(phases.join(",") === "1->5,5->2,2->3", `OF-4 unexpected phase transitions: ${phases.join(",")}`);
  assert(migrateEventPair, "OF-4 MigrateExecuted pair missing");

  const pairFromFactory = getAddress(
    (await publicClient.readContract({
      address: TRUSTED_BSC_TESTNET_MANIFEST.pcsV2Factory,
      abi: PCS_FACTORY_ABI,
      functionName: "getPair",
      args: [of4.token, wbnb],
    })) as Address
  );
  assert(pairFromFactory === migrateEventPair, "OF-4 factory pair != event pair");
  const [t0Raw, t1Raw, reserves] = await Promise.all([
    publicClient.readContract({ address: pairFromFactory, abi: PCS_PAIR_ABI, functionName: "token0" }) as Promise<Address>,
    publicClient.readContract({ address: pairFromFactory, abi: PCS_PAIR_ABI, functionName: "token1" }) as Promise<Address>,
    publicClient.readContract({ address: pairFromFactory, abi: PCS_PAIR_ABI, functionName: "getReserves" }) as Promise<readonly [bigint, bigint, number]>,
  ]);
  const t0 = getAddress(t0Raw);
  const t1 = getAddress(t1Raw);
  const tokenIs0 = of4.token.toLowerCase() < wbnb.toLowerCase();
  const expT0 = tokenIs0 ? of4.token : wbnb;
  const expT1 = tokenIs0 ? wbnb : of4.token;
  assert(t0 === expT0 && t1 === expT1, `OF-4 pair token order mismatch: got (${t0},${t1}), expected (${expT0},${expT1})`);
  const tokenReserve = tokenIs0 ? reserves[0] : reserves[1];
  const wbnbReserve = tokenIs0 ? reserves[1] : reserves[0];
  assert(tokenReserve > 0n && wbnbReserve > 0n, "OF-4 reserves must be positive on both sides");

  const vaultPhase = await publicClient.readContract({ address: gradState.vault, abi: VAULT_ABI, functionName: "phase" });
  const vaultRem = await publicClient.readContract({ address: gradState.vault, abi: VAULT_ABI, functionName: "remainingForSale" });
  assert(vaultPhase === 3 && vaultRem === 0n, "OF-4 vault not Migrated or remaining != 0");

  writeJson(path.join(outBase, "OF-4/graduation.json"), {
    source: "3confirm_receipt",
    txHash: gradRc.transactionHash,
    blockNumber: gradRc.blockNumber,
    tradeExecutedCount: gradTradeCount,
    migrateExecutedCount: migrateCount,
    migrateTagId: migrateTag,
    phases,
    pair: pairFromFactory,
    token0: t0,
    token1: t1,
    tokenReserve,
    wbnbReserve,
  });
  writeJson(path.join(outBase, "OF-4/result.json"), { id: "OF-4", environment: "testnet", status: "PASS" });
  writeJson(path.join(outBase, "deployment.json"), {
    chainId,
    blockNumber,
    officialImpls: impls,
    wbnb,
    deployed: { myRegistry, myFeeRouter, myDeployer, myCore, myTools, myPool, myTradeImpl, myCustomImpl, myValidator, presetId: PRESET_ID },
  });
  console.log("ALL GATE 0.5 LIVE BSC TESTNET CHECKS PASSED!");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
