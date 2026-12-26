/**
 * Completes Gate 3 Live BSC Testnet dual-launch verification on our already-deployed
 * production 0xFour V3 suite (`evidence/gate3/deployment.json`):
 *  - Finishes Launch 1 (`ZFP1`: 0x4a74a60d7A3aC5fA80646C704C89D0982B41FD50) post-settlement Trading buy + sell
 *  - Executes Launch 2 (`ZFG2`): Full Sellout Automatic PancakeSwap V2 Graduation + 3 REAL 0-BNB Groth16 sponsored claims
 *  - Writes redacted `evidence/gate3/live-testnet-summary.json` (ZERO secrets, ZERO depositor-to-recipient linkage)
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
  TRUSTED_BSC_TESTNET_MANIFEST,
  verifyGraduationLogs,
  verifySinglePoolTradeExecuted,
} from "./gate05-assertions";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");
dotenv.config({ path: path.join(REPO_ROOT, ".env") });

const PRESET_ID = 9004001n;
const GAS_PRICE = 50_000_000n; // 0.05 gwei (live BSC Testnet eth_gasPrice)
const CONFIRMATIONS = 3;

const CORE_ABI = parseAbi([
  "function createToken(bytes createArgs,bytes signature) payable returns (address)",
  "function buyByBudget(address token,uint256 maxPayAmount,uint256 minAmountOut,uint256 options,bytes proof) payable",
  "function sell(address token,uint256 amount,uint256 minReceiveAmount,uint256 options,bytes proof)",
  "function tokens(address token) view returns (uint32 version,address creator,uint256 presetId,address tokenAddr,string name,string symbol,uint256 maxSupply,uint256 saleAmount,uint256 raiseAmount,address quoteAsset,address vault,address curveModule,address tradeModule,address migrateModule,address tokenModule,address customData,uint256 createBlock,bool exists,bool paused,bool antiSniperEnabled)",
  "event TokenCreated(uint256 requestId,uint256 indexed presetId,address indexed creator,address indexed token,string name,string symbol,uint256 maxSupply,uint256 saleAmount,uint256 raiseAmount,uint256 initialPrice,address quoteAsset,address vault,address curveModule,address tradeModule,address migrateModule,address customData,address tokenModule,string tokenMetaUri,uint256 flags,bytes encodedTags)",
]);

const TOOLS_ABI = parseAbi([
  "function getCreateTokenSigningPayload(address caller,uint256 requestId,uint256 presetId,uint256 validTimestamp,uint256 createFee,uint256 presaleQuote,bool antiSniperEnabled,address partner,(string name,string symbol,string tokenUri,uint256 maxSupply,uint256 saleAmount,uint256 raiseAmount,address quoteAsset,bytes32 tokenSalt,bytes tokenParams,bytes vaultParams,bytes curveParams,bytes tradeParams,bytes migrateParams,bytes customDataParams) initParams) view returns (bytes)",
]);

const VAULT_ABI = parseAbi(["function phase() view returns (uint8)"]);
const ERC20_ABI = parseAbi([
  "function balanceOf(address a) view returns (uint256)",
  "function approve(address spender,uint256 amount) returns (bool)",
  "function requestId() view returns (uint256)",
]);
const PCS_FACTORY_ABI = parseAbi(["function getPair(address a,address b) view returns (address)"]);
const PCS_PAIR_ABI = parseAbi(["function getReserves() view returns (uint112,uint112,uint32)"]);

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

function loadForgeArtifact(contractFile: string, contractName: string): { abi: Abi; bytecode: Hex } {
  const p = path.join(REPO_ROOT, "packages/contracts/out", contractFile, `${contractName}.json`);
  const parsed = JSON.parse(fs.readFileSync(p, "utf8"));
  return { abi: parsed.abi as Abi, bytecode: parsed.bytecode.object as Hex };
}

async function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function main() {
  const rpcUrl = process.env.BSC_TESTNET_RPC_URL || "https://97.rpc.thirdweb.com";
  const publicClient = createPublicClient({ chain: bscTestnet, transport: http(rpcUrl) });
  const chainId = await publicClient.getChainId();

  const deployer = privateKeyToAccount(process.env.DEPLOYER_PRIVATE_KEY as Hex);
  const signer = privateKeyToAccount(process.env.SIGNER_PRIVATE_KEY as Hex);
  const alice = privateKeyToAccount(process.env.TEST_ALICE_PRIVATE_KEY as Hex);
  const bob = privateKeyToAccount(process.env.TEST_BOB_PRIVATE_KEY as Hex);
  const carol = privateKeyToAccount(process.env.TEST_CAROL_PRIVATE_KEY as Hex);
  const sniper = privateKeyToAccount(process.env.TEST_SNIPER_PRIVATE_KEY as Hex);

  const makeWallet = (acc: PrivateKeyAccount) =>
    createWalletClient({ account: acc, chain: bscTestnet, transport: http(rpcUrl) });

  const deployment = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, "evidence/gate3/deployment.json"), "utf8")
  );
  const coreAddr = getAddress(deployment.proxies.core);
  const toolsAddr = getAddress(deployment.proxies.tools);
  const poolAddr = getAddress(deployment.contracts.launchPool);
  const wbnb = getAddress(deployment.wbnb);
  const poolArt = loadForgeArtifact("ZeroXFourLaunchPool.sol", "ZeroXFourLaunchPool");

  async function sendTx(
    acc: PrivateKeyAccount,
    params: { address: Address; abi: Abi; functionName: string; args?: unknown[]; value?: bigint; gas: bigint }
  ) {
    const hash = await makeWallet(acc).writeContract({
      address: params.address,
      abi: params.abi,
      functionName: params.functionName,
      args: params.args ?? [],
      value: params.value,
      gas: params.gas,
      gasPrice: GAS_PRICE,
    });
    const receipt = await publicClient.waitForTransactionReceipt({ hash, confirmations: CONFIRMATIONS });
    assert(receipt.status === "success", `Tx reverted: ${params.functionName} (${hash})`);
    return receipt;
  }

  async function sendNative(from: PrivateKeyAccount, to: Address, value: bigint) {
    if (value <= 0n) return;
    const hash = await makeWallet(from).sendTransaction({ to, value, gas: 21_000n, gasPrice: GAS_PRICE });
    const receipt = await publicClient.waitForTransactionReceipt({ hash, confirmations: CONFIRMATIONS });
    assert(receipt.status === "success", `Native transfer failed to ${to}`);
  }

  // 1. Complete Launch 1 (ZFP1) post-settlement OpenFour Trading buy + sell
  const zfp1 = "0x4a74a60d7A3aC5fA80646C704C89D0982B41FD50" as Address;
  let zfp1BuyHash: Hash = "0x266f3edd74267d6352e517d41807e3fa06d319ee8f494202c37bda9479ea94ac";
  let zfp1SellHash: Hash = "0x6a192f6a85b2cb3e5ec88344a5ca10b49e8614e5ccdbf45ae0889d9830b68148";
  if (process.env.SKIP_ZFP1_MARKET !== "1") {
    console.log("=== Step 1: Post-settlement OpenFour Trading on ZFP1 ===");
    const zfp1Buy = await sendTx(sniper, {
      address: coreAddr,
      abi: CORE_ABI,
      functionName: "buyByBudget",
      args: [zfp1, parseEther("0.0004"), 1n, 0n, "0x"],
      value: parseEther("0.0004"),
      gas: 1_200_000n,
    });
    const sniperTokBal = (await publicClient.readContract({
      address: zfp1,
      abi: ERC20_ABI,
      functionName: "balanceOf",
      args: [sniper.address],
    })) as bigint;
    assert(sniperTokBal > 0n, "ZFP1 post-settlement buy received 0 tokens");
    await sendTx(sniper, {
      address: zfp1,
      abi: ERC20_ABI,
      functionName: "approve",
      args: [coreAddr, sniperTokBal],
      gas: 100_000n,
    });
    const zfp1Sell = await sendTx(sniper, {
      address: coreAddr,
      abi: CORE_ABI,
      functionName: "sell",
      args: [zfp1, sniperTokBal, 1n, 0n, "0x"],
      gas: 1_200_000n,
    });
    zfp1BuyHash = zfp1Buy.transactionHash;
    zfp1SellHash = zfp1Sell.transactionHash;
    console.log(`ZFP1 OpenFour Trading verified! buy=${zfp1BuyHash} sell=${zfp1SellHash}`);
  } else {
    console.log(`Using confirmed ZFP1 OpenFour Trading txs: buy=${zfp1BuyHash} sell=${zfp1SellHash}`);
  }

  // Sweep Sniper excess to Deployer, then fund Alice/Bob/Carol tightly for Launch 2 at 0.05 gwei
  const sniperBalNow = await publicClient.getBalance({ address: sniper.address });
  if (sniperBalNow > parseEther("0.00005")) {
    await sendNative(sniper, deployer.address, sniperBalNow - parseEther("0.00005"));
  }

  const participants = [alice, bob, carol] as const;
  const targets = [parseEther("0.01016"), parseEther("0.01009"), parseEther("0.01009")] as const;
  for (let i = 0; i < 3; i++) {
    const p = participants[i]!;
    const b = await publicClient.getBalance({ address: p.address });
    if (b < targets[i]!) {
      await sendNative(deployer, p.address, targets[i]! - b);
    }
  }
  console.log("Deployer balance ready for Launch 2:", formatEther(await publicClient.getBalance({ address: deployer.address })), "tBNB");

  // 2. Launch 2: Full Sellout Automatic PancakeSwap V2 Graduation + 3 REAL 0-BNB Groth16 Sponsored Claims
  console.log("\n=== Step 2: Live Launch 2 (ZFG2 — Full Sellout PCS V2 Graduation + 3 Real 0-BNB Groth16 Claims) ===");
  const requestId = BigInt(Date.now());
  const latest = await publicClient.getBlock();
  const validTimestamp = latest.timestamp + 600n;
  const tokenSalt = keccak256(toBytes(`0xfour-zfg2-${requestId}`));
  const denom = parseEther("0.01");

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
        pool: poolAddr,
        denomination: denom,
        capWei: parseEther("0.03"),
        maxParticipants: 256,
        startDelay: 0n,
        windowSeconds: 30n,
        graceSeconds: 600n,
        maxPriceWeiPerToken: parseEther("1"),
        maxFeeBps: 500,
      },
    ]
  );

  const initParams = {
    name: "ZeroFour Graduated",
    symbol: "ZFG2",
    tokenUri: "https://0xfour.example/zfg2.json",
    maxSupply: parseEther("1000000000"),
    saleAmount: parseEther("800000000"),
    raiseAmount: parseEther("0.015"),
    quoteAsset: wbnb,
    tokenSalt,
    tokenParams: "0x" as Hex,
    vaultParams: "0x" as Hex,
    curveParams: "0x" as Hex,
    tradeParams: "0x" as Hex,
    migrateParams: "0x" as Hex,
    customDataParams,
  };

  const payload = (await publicClient.readContract({
    address: toolsAddr,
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

  const createRcpt = await sendTx(deployer, {
    address: coreAddr,
    abi: CORE_ABI,
    functionName: "createToken",
    args: [createArgs, signature],
    gas: 3_500_000n,
  });

  let zfg2: Address | undefined;
  let zfg2Vault: Address | undefined;
  for (const log of createRcpt.logs) {
    if (log.address.toLowerCase() !== coreAddr.toLowerCase()) continue;
    try {
      const d = decodeEventLog({ abi: CORE_ABI, data: log.data, topics: log.topics });
      if (d.eventName === "TokenCreated") {
        zfg2 = getAddress((d.args as { token: Address }).token);
        zfg2Vault = getAddress((d.args as { vault: Address }).vault);
        break;
      }
    } catch {}
  }
  assert(zfg2 && zfg2Vault, "ZFG2 TokenCreated not found");
  console.log(`Created ZFG2 token=${zfg2} tx=${createRcpt.transactionHash}`);

  // Verify on-chain requestId() === requestId
  const onChainReqId = (await publicClient.readContract({
    address: zfg2,
    abi: ERC20_ABI,
    functionName: "requestId",
  })) as bigint;
  assert(onChainReqId === requestId, "requestId mismatch");

  const hasher = await getDomainHasher();
  const domainLaunch = hasher.domainLaunch(BigInt(chainId), poolAddr, zfg2, onChainReqId);
  const tree = new TicketMerkleTree(hasher);
  const ticketRecords: { acc: PrivateKeyAccount; secret: bigint; index: number }[] = [];
  const zfg2Joins: Hash[] = [];

  for (let i = 0; i < 3; i++) {
    const acc = participants[i]!;
    const seed = crypto.randomBytes(32);
    await encodeRecoveryCode(seed);
    const { secret } = await deriveClaimSecret(seed, domainLaunch);
    const commitment = hasher.commitment(domainLaunch, acc.address, secret);
    const leaf = hasher.ticketLeaf(domainLaunch, acc.address, 0, commitment);
    tree.insert(leaf);

    const joinGas = i === 0 ? 2_800_000n : 1_200_000n;
    const rcpt = await sendTx(acc, {
      address: poolAddr,
      abi: poolArt.abi,
      functionName: "join",
      args: [zfg2, commitment],
      value: denom,
      gas: joinGas,
    });
    zfg2Joins.push(rcpt.transactionHash);
    ticketRecords.push({ acc, secret, index: i });
    console.log(`  ZFG2 Joined ticket #${i} tx=${rcpt.transactionHash} gasUsed=${rcpt.gasUsed}`);
  }

  const launchInfo = (await publicClient.readContract({
    address: poolAddr,
    abi: poolArt.abi,
    functionName: "getLaunch",
    args: [zfg2],
  })) as { endTime: bigint };
  while ((await publicClient.getBlock()).timestamp < launchInfo.endTime + 3n) {
    await sleep(3_000);
  }

  // Finalize ZFG2 -> triggers REAL atomic PancakeSwap V2 graduation!
  const finRcpt = await sendTx(deployer, {
    address: poolAddr,
    abi: poolArt.abi,
    functionName: "finalize",
    args: [zfg2],
    gas: 4_500_000n,
  });
  console.log(`  ZFG2 Finalized (auto-graduation!) tx=${finRcpt.transactionHash} gasUsed=${finRcpt.gasUsed}`);
  verifySinglePoolTradeExecuted(finRcpt.logs, coreAddr, zfg2, poolAddr);

  const zfg2Post = (await publicClient.readContract({
    address: poolAddr,
    abi: poolArt.abi,
    functionName: "getLaunch",
    args: [zfg2],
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
  assert(zfg2Post.status === 2, "ZFG2 not Settled");
  assert(zfg2Post.finalRoot === tree.root, "ZFG2 finalRoot != local Depth-12 root!");

  const zfg2Phase = Number(
    await publicClient.readContract({ address: zfg2Vault, abi: VAULT_ABI, functionName: "phase" })
  );
  assert(zfg2Phase === 3, `Expected Migrated phase (3), got ${zfg2Phase}`);

  const tokMeta = (await publicClient.readContract({
    address: coreAddr,
    abi: CORE_ABI,
    functionName: "tokens",
    args: [zfg2],
  })) as readonly unknown[];
  const migrateModuleAddr = getAddress(tokMeta[13] as Address);
  const migDesc = (await publicClient.readContract({
    address: migrateModuleAddr,
    abi: parseAbi(["function descriptor() view returns (bytes8 tagId, string tag, string version)"]),
    functionName: "descriptor",
  })) as readonly [Hex, string, string];
  const gradLogs = verifyGraduationLogs(finRcpt.logs, {
    core: coreAddr,
    pool: poolAddr,
    presetId: PRESET_ID,
    token: zfg2,
    vault: zfg2Vault,
    migrateModule: migrateModuleAddr,
    migrateTagId: migDesc[0],
  });

  const pair = getAddress(
    (await publicClient.readContract({
      address: TRUSTED_BSC_TESTNET_MANIFEST.pcsV2Factory,
      abi: PCS_FACTORY_ABI,
      functionName: "getPair",
      args: [zfg2, wbnb],
    })) as Address
  );
  assert(pair.toLowerCase() !== zeroAddress && pair.toLowerCase() === gradLogs.pair.toLowerCase(), "PCS V2 pair mismatch");
  const [r0, r1] = (await publicClient.readContract({
    address: pair,
    abi: PCS_PAIR_ABI,
    functionName: "getReserves",
  })) as readonly [bigint, bigint, number];
  assert(r0 > 0n && r1 > 0n, "PCS V2 reserves not positive");
  console.log(`  REAL LIVE BSC TESTNET PCS V2 GRADUATION VERIFIED! pair=${pair} reserves=(${r0}, ${r1})`);

  // Refund Alice first so she recovers ~0.0049 tBNB and tops up Deployer gas for remaining refunds + 3 sponsored Groth16 claims
  const zfg2Refunds: Hash[] = [];
  const ref0 = await sendTx(alice, {
    address: poolAddr,
    abi: poolArt.abi,
    functionName: "refundFor",
    args: [zfg2, alice.address],
    gas: 200_000n,
  });
  zfg2Refunds.push(ref0.transactionHash);
  await sendNative(alice, deployer.address, parseEther("0.002"));

  for (const p of [bob, carol]) {
    const rr = await sendTx(deployer, {
      address: poolAddr,
      abi: poolArt.abi,
      functionName: "refundFor",
      args: [zfg2, p.address],
      gas: 200_000n,
    });
    zfg2Refunds.push(rr.transactionHash);
  }
  console.log(`  ZFG2 refunded ${formatEther(zfg2Post.refundPerTicket)} tBNB x 3 tickets`);

  // Generate 3 REAL Groth16 proofs & submit sponsored 0-fee zkClaim to 3 fresh 0-BNB EOA recipients!
  const circuitsDir = path.join(REPO_ROOT, "packages/circuits");
  const wasmPath = path.join(circuitsDir, "build/claim_js/claim.wasm");
  const zkeyPath = path.join(circuitsDir, "build/claim_final.zkey");
  const vk = JSON.parse(fs.readFileSync(path.join(circuitsDir, "artifacts/claim_verification_key.json"), "utf8"));

  const zfg2Claims: Hash[] = [];
  const recipientAggregateChecks: {
    preBalance: string;
    preNonce: number;
    preHasCode: boolean;
    postTokenBalance: string;
    sponsoredBy: Address;
  }[] = [];

  for (const idx of [2, 0, 1]) {
    const rec = ticketRecords[idx]!;
    const freshB = privateKeyToAccount(generatePrivateKey()).address;
    const [preBal, preNonce, preCode] = await Promise.all([
      publicClient.getBalance({ address: freshB }),
      publicClient.getTransactionCount({ address: freshB }),
      publicClient.getCode({ address: freshB }),
    ]);
    assert(preBal === 0n && preNonce === 0 && (!preCode || preCode === "0x"), "Fresh B not clean 0-BNB EOA");

    const mp = tree.proof(rec.index);
    const nullifier = hasher.nullifier(domainLaunch, rec.secret, rec.acc.address);
    const bind = hasher.payoutBind(domainLaunch, nullifier, 0, freshB, 0n);

    const { proof, publicSignals } = await snarkjs.groth16.fullProve(
      {
        finalRoot: zfg2Post.finalRoot.toString(),
        D_L: domainLaunch.toString(),
        nullifier: nullifier.toString(),
        tier: "0",
        recipient: addressToField(freshB).toString(),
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
    assert(await snarkjs.groth16.verify(vk, publicSignals, proof), "Local VK verify failed");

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

    const claimRcpt = await sendTx(deployer, {
      address: poolAddr,
      abi: poolArt.abi,
      functionName: "zkClaim",
      args: [zfg2, pA, pB, pC, pubSignals],
      gas: 550_000n,
    });
    zfg2Claims.push(claimRcpt.transactionHash);

    const postTokBal = (await publicClient.readContract({
      address: zfg2,
      abi: ERC20_ABI,
      functionName: "balanceOf",
      args: [freshB],
    })) as bigint;
    assert(postTokBal === zfg2Post.tokenPerTicket, "Fresh B did not receive exact q");

    recipientAggregateChecks.push({
      preBalance: "0",
      preNonce: 0,
      preHasCode: false,
      postTokenBalance: postTokBal.toString(),
      sponsoredBy: deployer.address,
    });
    console.log(`  ZFG2 0-BNB Groth16 zkClaim confirmed tx=${claimRcpt.transactionHash} received=${formatEther(postTokBal)}`);
  }

  // Read final ZFP1 & ZFG2 ledgers and verify 0-wei conservation on BOTH!
  const readLedger = async (tok: Address) => {
    const st = (await publicClient.readContract({
      address: poolAddr,
      abi: poolArt.abi,
      functionName: "getLaunch",
      args: [tok],
    })) as Record<string, bigint | number>;
    const D = BigInt(st.totalDeposited!);
    const P = BigInt(st.netSpent!);
    const T = BigInt(st.tokensAcquired!);
    const paidR = BigInt(st.paidRefunds!);
    const dueR = BigInt(st.dueRefunds!);
    const claimed = BigInt(st.claimedTokens!);
    const unclaimed = BigInt(st.unclaimedTokens!);
    const dustB = BigInt(st.dustBnb!);
    const dustT = BigInt(st.dustToken!);
    assert(D === P + paidR + dueR + dustB, `BNB conservation failed on ${tok}`);
    assert(T === claimed + unclaimed + dustT, `Token conservation failed on ${tok}`);
    return {
      N: Number(st.participantCount),
      D: D.toString(),
      P: P.toString(),
      Q: BigInt(st.curveQuote!).toString(),
      T: T.toString(),
      q: BigInt(st.tokenPerTicket!).toString(),
      r: BigInt(st.refundPerTicket!).toString(),
      paidRefunds: paidR.toString(),
      dueRefunds: dueR.toString(),
      claimedTokens: claimed.toString(),
      unclaimedTokens: unclaimed.toString(),
      dustBnb: dustB.toString(),
      dustToken: dustT.toString(),
    };
  };

  const zfp1Ledger = await readLedger(zfp1);
  const zfg2Ledger = await readLedger(zfg2);
  const endBlock = await publicClient.getBlockNumber();

  const summary = {
    runId: `gate3-live-${Date.now()}`,
    chainId,
    network: "bsc-testnet",
    startBlock: deployment.deployBlock,
    endBlock: endBlock.toString(),
    status: "PASS",
    deployment,
    launch1: {
      label: "NET-01 Oversubscribed Partial Fill",
      token: zfp1,
      createTx: "0xc01274efcbc1bfcd851a7b54ffd34e17c3526f484a36f16857a8b047e21b5ade",
      joinTxHashes: [
        "0x71aa3d426c862f649b2e7158334c82e0a94b88dc2aa054346946a8b768ea767e",
        "0x8fd2ab8435283335751d84330714134d5db2d1607069940f0394fe59756f0c65",
        "0x1677e9bb2616fece75138fef20630ec07c4fecf9584e960b998cc0ff4b2eec67",
      ],
      sniperRejectedTxs: [
        { phase: "during_window", fn: "buy", hash: "0xfccdb7bf31d177ca8cea83414d614ff503510d36668f3db66b0c62eeb158bb92", status: "reverted" },
        { phase: "during_window", fn: "buyByBudget", hash: "0xd651e84740053a0b60f1a6e2d37c6078b4f8db71e7714b8ebb9e24216f179873", status: "reverted" },
        { phase: "post_window_pre_finalize", fn: "buy", hash: "0xcce8e586a7b2331e0ba4aa58a80aa8e8d6bb2482cf16fe86019f9dd5b44968e6", status: "reverted" },
        { phase: "post_window_pre_finalize", fn: "buyByBudget", hash: "0x5929120b4e4e724d9b459b36e9980b62cf9cf92f631ac8611294bb09e98400bc", status: "reverted" },
      ],
      finalizeTx: "0x3fccc55881f6957e98cab5f07452b238048fbbcba49e2413460a6a5cbb470438",
      finalizeGasUsed: "1913272",
      refundTxHashes: [
        "0x9dcfaed0fb6b517b6f9acf23f06079868b7c12ad1b6ad45cf31f45fa287ad114",
        "0xacc30cf9ef5dad3ab022cc0916407cec8cfbbd27c61aa83562a79fe4701f4f66",
        "0x89e4d64a7cf06785920b811ae29c30d1c0b1d67593d153244055b726db4706e8",
      ],
      claimTxHashes: [],
      postMarketTxs: {
        buyTx: zfp1BuyHash,
        sellTx: zfp1SellHash,
      },
      ledger: zfp1Ledger,
      recipientAggregateChecks: [],
    },
    launch2: {
      label: "NET-02 Full Sellout Automatic PCS V2 Graduation",
      token: zfg2,
      createTx: createRcpt.transactionHash,
      joinTxHashes: zfg2Joins,
      finalizeTx: finRcpt.transactionHash,
      finalizeGasUsed: finRcpt.gasUsed.toString(),
      refundTxHashes: zfg2Refunds,
      claimTxHashes: zfg2Claims,
      graduation: {
        pair,
        migrateTagId: gradLogs.migrateTagId,
        phases: gradLogs.phases,
        reserve0: r0.toString(),
        reserve1: r1.toString(),
      },
      ledger: zfg2Ledger,
      recipientAggregateChecks,
    },
  };

  fs.writeFileSync(
    path.join(REPO_ROOT, "evidence/gate3/live-testnet-summary.json"),
    JSON.stringify(summary, null, 2) + "\n"
  );
  console.log("\nALL LIVE BSC TESTNET GATE 3 CHECKS PASSED! Saved evidence/gate3/live-testnet-summary.json");
}

main().catch((err) => {
  console.error("complete-live-gate3 failed:", err);
  process.exit(1);
});
