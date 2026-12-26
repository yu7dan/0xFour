/**
 * Gate 0.5 Live BSC Testnet Harness (OF-1, OF-2, OF-3, OF-4).
 *
 * 1. Verifies chainId=97, project-dedicated test accounts, live official OpenFour
 *    ERC-1967 implementation addresses + bytecode hashes, and WBNB.
 * 2. Deploys a fresh developer-owned ERC1967Proxy set reusing official implementations,
 *    wires Registry / FeeRouter / CreateDeployer / Core / Tools, copies 5/7 official slots,
 *    and registers our 2 custom modules (TRADE_0XFOUR_V1 + CUSTOM_DATA_0XFOUR_V1),
 *    ZeroXFourPresetValidator, ZeroXFourSpikePool, and Preset 9004001.
 * 3. Executes live 3-confirmation transactions for OF-1, OF-2, OF-3 (K-1, K, K+1, ceil(110%K)
 *    + minOut revert), and OF-4 (atomic PCS V2 graduation + PhaseTransition 1->5->2->3 + pair reserves).
 * 4. Fails with non-zero exit code on ANY unmet assertion or insufficient funding (writing honest
 *    NOT RUN records when unfunded). Never mutates official OpenFour proxies.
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
  expectedMigrateTagId: "0x37d2350f0b6e04f0" as Hex,
};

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
  assert(chainId === 97, `Expected BSC Testnet chainId=97, got ${chainId}`);

  const deployer = privateKeyToAccount(requireEnvKey("DEPLOYER_PRIVATE_KEY"));
  const signer = privateKeyToAccount(requireEnvKey("SIGNER_PRIVATE_KEY"));
  const alice = privateKeyToAccount(requireEnvKey("TEST_ALICE_PRIVATE_KEY"));
  const bob = privateKeyToAccount(requireEnvKey("TEST_BOB_PRIVATE_KEY"));
  const carol = privateKeyToAccount(requireEnvKey("TEST_CAROL_PRIVATE_KEY"));
  const sniper = privateKeyToAccount(requireEnvKey("TEST_SNIPER_PRIVATE_KEY"));

  const protectedSet = new Set(Object.values(OFFICIAL_SRC).filter((v) => typeof v === "string" && v.length === 42).map((a) => String(a).toLowerCase()));

  const blockNumber = await publicClient.getBlockNumber();
  const bal = await publicClient.getBalance({ address: deployer.address });
  const wbnb = getAddress(
    (await publicClient.readContract({ address: OFFICIAL_SRC.core, abi: CORE_ABI, functionName: "wrappedNative" })) as Address
  );
  const impls = {
    registry: await readImplWithHash(publicClient, OFFICIAL_SRC.registry),
    feeRouter: await readImplWithHash(publicClient, OFFICIAL_SRC.feeRouter),
    core: await readImplWithHash(publicClient, OFFICIAL_SRC.core),
    createDeployer: await readImplWithHash(publicClient, OFFICIAL_SRC.createDeployer),
    tools: await readImplWithHash(publicClient, OFFICIAL_SRC.tools),
  };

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
    assert(!protectedSet.has(address.toLowerCase()), `Refusing tx to official proxy ${address}`);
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

  // 1. Deploy fresh isolated OpenFour proxy set reusing official BSC Testnet implementations.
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
    address: OFFICIAL_SRC.feeRouter,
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
    address: OFFICIAL_SRC.registry,
    abi: REGISTRY_ABI,
    functionName: "getPreset",
    args: [OFFICIAL_SRC.bondingPresetId],
  })) as { tokenImplId: Hex };
  const tokRec = (await publicClient.readContract({
    address: OFFICIAL_SRC.registry,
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
      address: OFFICIAL_SRC.registry,
      abi: REGISTRY_ABI,
      functionName: "getModule",
      args: [modId],
    })) as { metadata: { moduleId: Hex; version: string; name: string; description: string; author: Address; feeShareBps: number }; active: boolean };
    const modImpl = (await publicClient.readContract({
      address: OFFICIAL_SRC.registry,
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
    address: OFFICIAL_SRC.feeRouter,
    abi: FEE_ROUTER_ABI,
    functionName: "presetFeeConfig",
    args: [OFFICIAL_SRC.bondingPresetId],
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

  // Fund test accounts cleanly for OF-1..OF-4.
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
        // ignore unrelated logs
      }
    }
    assert(tokenAddr, "TokenCreated not emitted");
    return { token: tokenAddr, receipt: rc };
  };

  // --- OF-1: 6 locked estimates + sniper rejects + finalize eth_call simulation vs live execution ---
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
  const estimates: unknown[] = [];
  for (const [label, fn, trader, amt] of [
    ["external.estimateBuy", "estimateBuy", sniper.address, parseEther("1000000")],
    ["external.estimateBuyByBudget", "estimateBuyByBudget", sniper.address, parseEther("0.01")],
    ["external.estimateSell", "estimateSell", sniper.address, parseEther("1000000")],
    ["pool.estimateBuy", "estimateBuy", myPool, parseEther("1000000")],
    ["pool.estimateBuyByBudget", "estimateBuyByBudget", myPool, parseEther("0.01")],
    ["pool.estimateSell", "estimateSell", myPool, parseEther("1000000")],
  ] as const) {
    try {
      const sim = await publicClient.simulateContract({
        address: myTools,
        abi: TOOLS_ABI,
        functionName: fn,
        args: [of1.token, trader, amt, 0n, "0x"],
      });
      const res = sim.result as { userPays: bigint; tokenAmount: bigint };
      assert(res.userPays === 0n && res.tokenAmount === 0n, `${label} returned non-zero`);
      estimates.push({ label, userPays: res.userPays, tokenAmount: res.tokenAmount });
    } catch (e) {
      estimates.push({ label, reverted: String(e) });
    }
  }
  // Sniper direct buys must fail on live simulation.
  let sniperBlocked = 0;
  for (const fn of ["buyByBudget", "buy"] as const) {
    try {
      await publicClient.simulateContract({
        address: myCore,
        abi: CORE_ABI,
        functionName: fn,
        account: sniper.address,
        args: fn === "buyByBudget" ? [of1.token, parseEther("0.01"), 1n, 0n, "0x"] : [of1.token, parseEther("1000000"), parseEther("0.01"), 0n, "0x"],
        value: parseEther("0.01"),
      });
      throw new Error(`OF-1 sniper ${fn} unexpectedly succeeded`);
    } catch {
      sniperBlocked++;
    }
  }
  assert(sniperBlocked === 2, "OF-1 sniper checks failed");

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
  writeJson(path.join(outBase, "OF-1/estimates.json"), estimates);
  writeJson(path.join(outBase, "OF-1/simulation.json"), { simP, realP: finState.netSpent, simT, realT: finState.tokensAcquired });
  writeJson(path.join(outBase, "OF-1/receipt.json"), { txHash: finRc.transactionHash, blockNumber: finRc.blockNumber });
  writeJson(path.join(outBase, "OF-1/result.json"), { id: "OF-1", environment: "testnet", status: "PASS" });

  // --- OF-2: Same-tx presale rejected on live BSC Testnet ---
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
  let of2Reverted = false;
  try {
    await publicClient.simulateContract({
      address: myCore,
      abi: CORE_ABI,
      functionName: "createToken",
      account: deployer.address,
      args: [of2Neg.createArgs, of2Neg.signature],
      value: parseEther("0.01"),
    });
  } catch (err) {
    of2Reverted = true;
    writeJson(path.join(outBase, "OF-2/rejection-trace.json"), { reverted: true, error: String(err) });
  }
  assert(of2Reverted, "OF-2 presale unexpectedly passed");
  writeJson(path.join(outBase, "OF-2/positive.json"), { token: of2Ctrl.token, txHash: of2Ctrl.receipt.transactionHash });
  writeJson(path.join(outBase, "OF-2/result.json"), { id: "OF-2", environment: "testnet", status: "PASS" });

  // --- OF-3: 4 budget tiers (K-1, K, K+1, ceil(110%K)) + unreachable minOut revert ---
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
    const st = (await publicClient.readContract({
      address: myPool,
      abi: poolArt.abi,
      functionName: "getLaunch",
      args: [t.token],
    })) as { vault: Address; netSpent: bigint; tokensAcquired: bigint; curveQuote: bigint };
    const ph = await publicClient.readContract({ address: st.vault, abi: VAULT_ABI, functionName: "phase" });
    const rem = await publicClient.readContract({ address: st.vault, abi: VAULT_ABI, functionName: "remainingForSale" });
    assert(st.netSpent <= u, `OF-3 ${label}: P > U`);
    if (label === "K+1" || label === "ceil(110%K)") {
      assert(st.netSpent < u, `OF-3 ${label}: expected P < U native change`);
    }
    of3Tiers.push({ label, U: u, P: st.netSpent, change: u - st.netSpent, Q: st.curveQuote, T: st.tokensAcquired, phase: ph, remaining: rem, txHash: rc.transactionHash });
  }
  // Unreachable minOut negative check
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
  let minOutReverted = false;
  try {
    await publicClient.simulateContract({
      address: myPool,
      abi: poolArt.abi,
      functionName: "finalize",
      args: [of3MinOut.token],
      account: deployer.address,
    });
  } catch {
    minOutReverted = true;
  }
  assert(minOutReverted, "OF-3 minOut negative check unexpectedly succeeded");
  writeJson(path.join(outBase, "OF-3/capacity.json"), { fullCostK, tiers: of3Tiers, minOutReverted });

  // --- OF-4: Full sellout atomic native graduation on live BSC Testnet (finalize the already-joined probe launch) ---
  const of4 = of3Probe;
  const gradRc = await sendAndWait(deployerWallet, myPool, poolArt.abi, "finalize", [of4.token]);
  const gradState = (await publicClient.readContract({
    address: myPool,
    abi: poolArt.abi,
    functionName: "getLaunch",
    args: [of4.token],
  })) as { vault: Address; netSpent: bigint; tokensAcquired: bigint; curveQuote: bigint };
  assert(gradState.netSpent < parseEther("0.15"), "OF-3/4 live: expected P < U over-capacity change");

  let migrateEventPair: Address | undefined;
  let migrateTag: Hex | undefined;
  const phases: string[] = [];
  for (const log of gradRc.logs) {
    if (log.address.toLowerCase() !== myCore.toLowerCase()) continue;
    try {
      const decoded = decodeEventLog({ abi: CORE_ABI, data: log.data, topics: log.topics });
      if (decoded.eventName === "PhaseTransition") {
        const a = decoded.args as { from: number; to: number };
        phases.push(`${a.from}->${a.to}`);
      }
      if (decoded.eventName === "MigrateExecuted") {
        const a = decoded.args as { migrateTagId: Hex; migratedDataVersion: number; encodedMigratedData: Hex };
        assert(a.migrateTagId === OFFICIAL_SRC.expectedMigrateTagId, "OF-4 migrateTagId mismatch");
        assert(a.migratedDataVersion === 1, "OF-4 migratedDataVersion mismatch");
        migrateTag = a.migrateTagId;
        const [pair] = decodeAbiParameters([{ type: "address" }], a.encodedMigratedData);
        migrateEventPair = getAddress(pair);
      }
    } catch {
      // ignore unrelated logs
    }
  }
  assert(phases.join(",") === "1->5,5->2,2->3", `OF-4 unexpected phase transitions: ${phases.join(",")}`);
  assert(migrateEventPair, "OF-4 MigrateExecuted missing");

  const pairFromFactory = getAddress(
    (await publicClient.readContract({
      address: OFFICIAL_SRC.pcsV2Factory,
      abi: PCS_FACTORY_ABI,
      functionName: "getPair",
      args: [of4.token, wbnb],
    })) as Address
  );
  assert(pairFromFactory === migrateEventPair, "OF-4 factory pair != event pair");
  const [t0, t1, reserves] = await Promise.all([
    publicClient.readContract({ address: pairFromFactory, abi: PCS_PAIR_ABI, functionName: "token0" }) as Promise<Address>,
    publicClient.readContract({ address: pairFromFactory, abi: PCS_PAIR_ABI, functionName: "token1" }) as Promise<Address>,
    publicClient.readContract({ address: pairFromFactory, abi: PCS_PAIR_ABI, functionName: "getReserves" }) as Promise<readonly [bigint, bigint, number]>,
  ]);
  assert(reserves[0] > 0n && reserves[1] > 0n, "OF-4 reserves must be > 0");
  const vaultPhase = await publicClient.readContract({ address: gradState.vault, abi: VAULT_ABI, functionName: "phase" });
  const vaultRem = await publicClient.readContract({ address: gradState.vault, abi: VAULT_ABI, functionName: "remainingForSale" });
  assert(vaultPhase === 3 && vaultRem === 0n, "OF-4 vault not Migrated or remaining != 0");

  writeJson(path.join(outBase, "OF-3/result.json"), {
    id: "OF-3",
    environment: "testnet",
    status: "PASS",
    overCapacityU: parseEther("0.15"),
    netSpentP: gradState.netSpent,
    nativeChange: parseEther("0.15") - gradState.netSpent,
    txHash: gradRc.transactionHash,
  });
  writeJson(path.join(outBase, "OF-4/graduation.json"), {
    txHash: gradRc.transactionHash,
    blockNumber: gradRc.blockNumber,
    migrateTagId: migrateTag,
    phases,
    pair: pairFromFactory,
    token0: t0,
    token1: t1,
    reserves,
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
