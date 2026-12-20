import { configuration, testnetKeys, budget, imageExt } from "./runtime";
import { snapshot } from "./history";
import { statePaths, atomicWrite, checkVolume, lockTestnet } from "./state";
import { RelayJournal, RelayPending } from "./relayJournal";
import { RelayQueue, QueueFull } from "./relay";
import { assertChain, inspectDeployment, validateManifest, verifyProofFiles } from "./deployment";
import { bodyLimit } from "hono/body-limit";
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { serve } from "@hono/node-server";
import { ethers } from "ethers";
import { buildPoseidon } from "circomlibjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = path.resolve(ROOT, "..");
const runtime = configuration(process.env);
const {manifest: MANIFEST_PATH,data: DATA_DIR,proof: ZK_BUILD_DIR}=statePaths(REPO_ROOT,runtime.profile,process.env.ZEROXFOUR_STATE_DIR);
if(runtime.testnet && process.env.ZEROXFOUR_STATE_DIR) checkVolume(process.env.ZEROXFOUR_STATE_DIR,runtime.api);
if (runtime.testnet) process.once("exit", lockTestnet(DATA_DIR));
const UPLOADS_DIR = path.join(DATA_DIR, "uploads");
const META_DIR = path.join(DATA_DIR, "metadata");
const ALLOWLIST_DIR = path.join(DATA_DIR, "allowlists");


fs.mkdirSync(UPLOADS_DIR, { recursive: true });
fs.mkdirSync(META_DIR, { recursive: true });
fs.mkdirSync(ALLOWLIST_DIR, { recursive: true });

const {port: PORT, api: PUBLIC_BASE, chainId} = runtime;
const deployment = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
deployment.addresses = validateManifest(deployment, runtime.profile);
const rpc = new ethers.JsonRpcProvider(deployment.rpcUrl, chainId, { cacheTimeout: -1 });
// The transaction endpoint can accept broadcasts but omit eth_getLogs.
// Pin the entire market snapshot (logs, contract reads, block hashes) to one
// history-capable node. Never give that provider a signing account.
const marketRpc = runtime.testnet
  ? new ethers.JsonRpcProvider("https://bsc-testnet-rpc.publicnode.com", chainId, { cacheTimeout: -1 })
  : rpc;
const proof = runtime.testnet ? verifyProofFiles(ZK_BUILD_DIR,deployment.proof) : null;
await inspectDeployment(deployment, runtime.profile, rpc);
if (marketRpc !== rpc) await inspectDeployment(deployment, runtime.profile, marketRpc);
function signerKey(env: string, index: number) {
  if (process.env[env]) return process.env[env]!;
  const toolkit = createRequire(path.join(REPO_ROOT,"openfour-docs/developer/package.json"));
  const {HARDHAT_NETWORK_MNEMONIC} = toolkit("hardhat/internal/core/config/default-config");
  return ethers.HDNodeWallet.fromPhrase(HARDHAT_NETWORK_MNEMONIC, undefined, "m/44'/60'/0'/0/"+index).privateKey;
}
const {core: CORE_SIGNER_PK, relay: RELAYER_PK} = runtime.testnet
  ? testnetKeys(process.env, deployment)
  : {core: signerKey("CORE_SIGNER_PRIVATE_KEY",0), relay: signerKey("RELAYER_PRIVATE_KEY",9)};

if (new ethers.Wallet(CORE_SIGNER_PK).address !== ethers.getAddress(deployment.signerAddress)) throw Error("Core signer mismatch");
const relaySigner = new ethers.Wallet(RELAYER_PK,rpc);
// A restarted local fork can reuse the same router and signer addresses.
const journalScope = runtime.testnet ? "bsc-testnet" : ethers.id(String(deployment.deployedAt));
const relayJournal = new RelayJournal(path.join(DATA_DIR,"relay",journalScope),rpc,relaySigner,chainId,deployment.addresses.router);
const relayQueue = new RelayQueue<ethers.TransactionReceipt>();
async function relay(router: ethers.Contract, method: "revealAndBuy" | "stealthExit", args: unknown[]) {
  const key = ethers.keccak256(router.interface.encodeFunctionData(method, args));
  return relayQueue.run(key, async () => {
    await assertChain(rpc, chainId);
    await router[method].staticCall(...args);
    return relayJournal.send(router.interface.encodeFunctionData(method, args));
  });
}

const BSC_TESTNET_V2_ROUTER = "0xD99D1c33F9fC3444f8101754aBC46c52416550D1";
const LEVELS = 12;
const TOKEN_UNIT = 10n ** 18n;
const MIN_RAISE_WEI = ethers.parseEther("0.1");

const CORE_ABI = [
  "event TokenCreated(uint256 requestId, uint256 indexed presetId, address indexed creator, address indexed token, string name, string symbol, uint256 maxSupply, uint256 saleAmount, uint256 raiseAmount, uint256 initialPrice, address quoteAsset, address vault, address curveModule, address tradeModule, address migrateModule, address customData, address tokenModule, string tokenMetaUri, uint256 flags, bytes encodedTags)",
  "event TradeExecuted(address indexed token, address indexed trader, uint256 indexed presetId, bool isBuy, address quoteAsset, address vault, uint256 requestedTokenAmount, uint256 tokenAmount, uint256 curveQuoteAmount, uint256 traderQuoteAmount, uint256 lastPrice, uint256 slippageLimit, uint256 protocolFee, uint256 taxFee, uint256 devFee, uint256 antiSniperFee, uint256 totalRaised, uint256 remainingForSale)",
  "event MigrateExecuted(uint256 indexed presetId, address indexed caller, address indexed token, address vault, address migrateModule, bytes8 migrateTagId, uint256 totalRaised, uint256 remainingForSale, bytes32 hookDataHash, uint8 migratedDataVersion, bytes encodedMigratedData)",
  "function wrappedNative() view returns (address)",
  "function tokens(address) view returns (uint32 version, address creator, uint256 presetId, address token, string name, string symbol, uint256 maxSupply, uint256 saleAmount, uint256 raiseAmount, address quoteAsset, address vault, address curveModule, address tradeModule, address migrateModule, address tokenModule, address customData, uint256 createBlock, bool exists, bool paused, bool antiSniperEnabled)",
];

const VAULT_ABI = [
  "function phase() view returns (uint8)",
  "function remainingForSale() view returns (uint256)",
  "function totalRaised() view returns (uint256)",
  "function isSoldOut() view returns (bool)",
];

const CURVE_ABI = [
  "function getInitialPrice() view returns (uint256)",
  "function getLastPrice(address token, uint256 remainingForSale, uint256 totalRaised) view returns (uint256)",
  "function params() view returns (uint256 sealedSupplyCap, uint256 fairPrice, uint256 minPurchase, uint256 maxPurchase)",
  "function endPrice() view returns (uint256)",
];

const CUSTOM_DATA_ABI = [
  "function getPrivacyConfig() view returns (uint64 commitEnd, uint64 revealEnd, bytes32 zkMerkleRoot, uint256 maxPerParticipant, address authorizedRouter, address zkVerifier)",
  "function totalSealedSold() view returns (uint256)",
  "function revealCount() view returns (uint256)",
  "function openTradeCount() view returns (uint256)",
  "function migrated() view returns (bool)",
  "function usedNullifiers(bytes32) view returns (bool)",
  "function purchasedByNullifier(bytes32) view returns (uint256)",
];

const ROUTER_ABI = [
  "event SealedCommitted(address indexed token, bytes32 indexed commitId, bytes32 commitHash, uint256 bucketAmount)",
  "event RefundWrapped(address indexed token,bytes32 indexed commitId,address indexed recipient,address wrappedNative,uint256 amount,bool isPenalty)",
  "event SealedRevealed(address indexed token, bytes32 indexed commitId, address indexed stealthRecipient, uint256 quoteSpent, uint256 tokensBought, uint256 quoteRefunded)",
  "event ExpiredCommitmentRefunded(address indexed token, bytes32 indexed commitId, address indexed committer, uint256 refundedAmount, uint256 penaltyAmount)",
  "event StealthAnnouncement(address indexed token, address indexed stealthRecipient, bytes ephemeralPubKey, bytes1 indexed viewTag, uint256 tokenAmount)",
  "event StealthExited(address indexed token, address indexed stealthOwner, address indexed payoutRecipient, uint256 tokenAmount, uint256 bnbOut, uint256 relayerFee, bool withdrewRawTokens)",
  "function commitments(bytes32) view returns (address committer, address token, bytes32 commitHash, uint256 bucketAmount, uint64 committedAt, uint8 status)",
  "function stealthBalances(address token, address stealthOwner) view returns (uint256)",
  "function stealthNonces(address stealthOwner) view returns (uint256)",
  "function revealAndBuy(bytes32 commitId, address stealthRecipient, uint256 actualSpend, uint256 minTokensOut, bytes32 salt, (bytes32 nullifierHash, uint256[2] pA, uint256[2][2] pB, uint256[2] pC) zk, bytes ephemeralPubKey, bytes1 viewTag) returns (uint256)",
  "function stealthExit((address token, address stealthOwner, uint256 amount, uint256 minBnbOut, address payoutRecipient, uint16 relayerFeeBps, uint256 nonce, uint256 deadline, bool withdrawRawTokens) order, bytes signature) returns (uint256)",
];

const PCS_ROUTER_ABI = [
  "function getAmountsOut(uint256 amountIn, address[] calldata path) view returns (uint256[] memory amounts)",
];

const CREATE_ARGS_TUPLE =
  "(uint256 requestId,uint256 presetId,uint256 validTimestamp,uint256 createFee,uint256 presaleQuote,bool antiSniperEnabled,address partner,(string name,string symbol,string tokenUri,uint256 maxSupply,uint256 saleAmount,uint256 raiseAmount,address quoteAsset,bytes32 tokenSalt,bytes tokenParams,bytes vaultParams,bytes curveParams,bytes tradeParams,bytes migrateParams,bytes customDataParams) initParams)";

let _poseidonPromise: Promise<any> | null = null;
function getPoseidon() {
  if (!_poseidonPromise) _poseidonPromise = buildPoseidon();
  return _poseidonPromise;
}

async function buildPoseidonMerkle(leaves: bigint[]) {
  const poseidon = await getPoseidon();
  const F = poseidon.F;
  const H2 = (a: bigint, b: bigint): bigint => F.toObject(poseidon([a, b]));
  const zeros: bigint[] = [0n];
  for (let i = 0; i < LEVELS; i++) zeros.push(H2(zeros[i], zeros[i]));

  const layers: bigint[][] = [leaves];
  for (let lvl = 0; lvl < LEVELS; lvl++) {
    const prev = layers[lvl];
    const next: bigint[] = [];
    const len = Math.max(1, Math.ceil(prev.length / 2));
    for (let i = 0; i < len; i++) {
      const l = prev[2 * i] !== undefined ? prev[2 * i] : zeros[lvl];
      const r = prev[2 * i + 1] !== undefined ? prev[2 * i + 1] : zeros[lvl];
      next.push(H2(l, r));
    }
    layers.push(next);
  }
  const root = layers[LEVELS][0];
  const rootHex = "0x" + root.toString(16).padStart(64, "0");

  return { root: root.toString(), rootHex };
}

const app = new Hono();
app.use("*", cors({origin: runtime.origins}));
const writes = budget(90);
const relayWrites = budget(20);
const proofs = budget(10);
app.use("*", async (c,next) => {
  c.header("X-Content-Type-Options","nosniff");
  if (runtime.testnet && c.req.method === "POST") {
    if (!runtime.origins.includes(c.req.header("origin") || "")) return c.json({error:"Unexpected web origin"},403);
    if (!writes() || (c.req.path.startsWith("/api/relay/") && !relayWrites()) ||
        (c.req.path === "/api/allowlist" && !proofs())) return c.json({error:"Busy. Retry in one minute."},429);
  }
  await next();
});
app.use("/api/*",bodyLimit({maxSize:3*1024*1024}));
app.use("/api/create-sign",bodyLimit({maxSize:16384}));
app.use("/api/metadata",bodyLimit({maxSize:16384}));

// 1. Health & live deployment config
app.get("/api/health", async (c) => {
  try {
    const m = deployment;
    const provider = rpc;
    await assertChain(provider, chainId);
    const block = await provider.getBlock("latest");
    if (!block) throw Error("Missing latest block");
    const relayer = new ethers.Wallet(RELAYER_PK);
    return c.json({
      ok: true,
      network: m.network,
      chainId: m.chainId,
      rpcUrl: m.rpcUrl,
      deployBlock: m.deployBlock ?? 0,
      deployedAt: m.deployedAt,
      presetId: m.presetId,
      relayerAddress: relayer.address,
      relayStatus: await relayJournal.status(),
      pcsRouter: BSC_TESTNET_V2_ROUTER,
      addresses: m.addresses,
      blockNumber: block.number,
      blockTimestamp: block.timestamp,
    });
  } catch (err: any) {
    return c.json({ ok: false, error: err.message }, 500);
  }
});

// 2. Serve uploaded logos, metadata JSON, and ZK artifacts (for real browser snarkjs proving)
app.get("/uploads/:filename", (c) => {
  const filename = path.basename(c.req.param("filename"));
  if (!/^[a-zA-Z0-9_-]+\.(png|jpe?g|webp)$/i.test(filename)) return c.notFound();
  const filePath = path.join(UPLOADS_DIR, filename);
  if (!fs.existsSync(filePath)) return c.notFound();
  const ext = path.extname(filename).toLowerCase();
  const ct =
    ext === ".png" ? "image/png" : ext === ".jpg" || ext === ".jpeg" ? "image/jpeg" : "image/webp";
  return new Response(fs.readFileSync(filePath), { headers: { "Content-Type": ct, "Cache-Control": "public, max-age=86400" } });
});

app.get("/api/metadata/:filename", (c) => {
  const filename = path.basename(c.req.param("filename"));
  if (!/^[a-zA-Z0-9_-]+\.json$/.test(filename)) return c.notFound();
  const filePath = path.join(META_DIR, filename);
  if (!fs.existsSync(filePath)) return c.notFound();
  return new Response(fs.readFileSync(filePath), { headers: { "Content-Type": "application/json" } });
});

app.get("/zk/eligibility.wasm", () => {
  if (proof) return new Response(new Uint8Array(proof.wasm),{headers:{"Content-Type":"application/wasm","Cache-Control":"no-store"}});
  const p = path.join(ZK_BUILD_DIR, "eligibility_js", "eligibility.wasm");
  if (!fs.existsSync(p)) return new Response("Not found", { status: 404 });
  return new Response(fs.readFileSync(p), { headers: { "Content-Type": "application/wasm", "Cache-Control": "public, max-age=86400" } });
});

app.get("/zk/eligibility_final.zkey", () => {
  if (proof) return new Response(new Uint8Array(proof.zkey),{headers:{"Content-Type":"application/octet-stream","Cache-Control":"no-store"}});
  const p = path.join(ZK_BUILD_DIR, "eligibility_final.zkey");
  if (!fs.existsSync(p)) return new Response("Not found", { status: 404 });
  return new Response(fs.readFileSync(p), { headers: { "Content-Type": "application/octet-stream", "Cache-Control": "public, max-age=86400" } });
});

// 3. Real Logo Image Upload (multipart/form-data OR JSON dataUrl)
app.post("/api/upload", async (c) => {
  try {
    const ct = c.req.header("content-type") || "";
    let buf: Buffer;

    if (ct.includes("multipart/form-data")) {
      const form = await c.req.parseBody();
      const file = form["file"];
      if (!file || typeof file === "string") {
        return c.json({ error: "Missing file field" }, 400);
      }
      const arr = await file.arrayBuffer();
      if (arr.byteLength > 2 * 1024 * 1024) return c.json({ error: "File exceeds 2MB limit" }, 400);
      buf = Buffer.from(arr);
    } else {
      const body = await c.req.json();
      const dataUrl: string = body.dataUrl || "";
      const m = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/);
      if (!m) return c.json({ error: "Invalid image dataUrl" }, 400);
      buf = Buffer.from(m[2], "base64");
      if (buf.byteLength > 2 * 1024 * 1024) return c.json({ error: "File exceeds 2MB limit" }, 400);
    }

    const ext = imageExt(buf);
    if (!ext) return c.json({error:"Expected PNG, JPEG or WebP"},400);
    const id = crypto.randomBytes(10).toString("hex");
    const filename = `${id}${ext}`;
    atomicWrite(path.join(UPLOADS_DIR, filename), buf);
    return c.json({ url: `${PUBLIC_BASE}/uploads/${filename}`, filename });
  } catch (err: any) {
    return c.json({ error: err.message }, 500);
  }
});

// 4. Token Metadata JSON hosting (returns tokenUri for OpenFourCore.createToken)
app.post("/api/metadata", async (c) => {
  const body = await c.req.json();
  const id = crypto.randomBytes(8).toString("hex");
  const payload = {
    name: String(body.name || "").trim(),
    symbol: String(body.symbol || "").trim().toUpperCase(),
    description: String(body.description || "").trim(),
    image: String(body.image || "").trim(),
    cover: String(body.cover || "").trim(),
    website: String(body.website || "").trim(),
    twitter: String(body.twitter || "").trim(),
    telegram: String(body.telegram || "").trim(),
    createdAt: new Date().toISOString(),
  };
  if (runtime.testnet) {
    for (const media of [payload.image,payload.cover]) {
      if (media && (!media.startsWith(PUBLIC_BASE+"/uploads/") ||
          !/^[a-f0-9]{20}\.(png|jpg|webp)$/.test(media.slice((PUBLIC_BASE+"/uploads/").length)) ||
          !fs.existsSync(path.join(UPLOADS_DIR,path.basename(media))))) return c.json({error:"Expected an uploaded image"},400);
    }
    for (const link of [payload.website,payload.telegram,payload.twitter]) {
      if (link && !/^https:\/\/[^\s/]+/i.test(link)) return c.json({error:"Use HTTPS project links"},400);
    }
  }
  const filename = `${id}.json`;
  atomicWrite(path.join(META_DIR, filename), JSON.stringify(payload, null, 2));
  return c.json({ tokenUri: `${PUBLIC_BASE}/api/metadata/${filename}`, metadata: payload });
});

// 5. Cryptographically Sound ZK Allowlist Poseidon Merkle Tree (P0-1 Fix!)
// Strictly accepts client-generated Poseidon Identity Commitments (BN254 field elements).
// NEVER derives secrets from public addresses and NEVER stores or returns plaintext wallet lists!
const BN254_PRIME = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;

app.post("/api/allowlist", async (c) => {
  try {
    const body = await c.req.json();
    const rawItems: string[] = Array.isArray(body.leaves)
      ? body.leaves.map((x: any) => String(x).trim()).filter(Boolean)
      : String(body.entries || "")
          .split(/[\n,\s]+/)
          .map((s) => s.trim())
          .filter(Boolean);

    if (!rawItems.length) {
      return c.json({ error: "Provide at least 1 Poseidon identity commitment (decimal or 0x hex field element)" }, 400);
    }
    if (rawItems.length > 2 ** LEVELS) {
      return c.json({ error: `Max allowlist size is ${2 ** LEVELS} identities (depth ${LEVELS})` }, 400);
    }

    const normalizedLeaves: bigint[] = [];
    const seen = new Set<string>();
    for (const item of rawItems) {
      let val: bigint;
      if (/^\d+$/.test(item)) {
        val = BigInt(item);
      } else if (/^0x[0-9a-fA-F]{1,64}$/.test(item)) {
        // Reject raw 20-byte Ethereum addresses to prevent accidental public-address privacy leaks!
        if (item.length === 42) {
          return c.json(
            {
              error:
                "Raw wallet addresses cannot be used as ZK secrets. Paste Poseidon Identity Commitments generated client-side in My Vault.",
            },
            400,
          );
        }
        val = BigInt(item);
      } else {
        return c.json({ error: `Invalid Poseidon commitment format: ${item.slice(0, 24)}` }, 400);
      }
      if (val <= 0n || val >= BN254_PRIME) {
        return c.json({ error: "Commitment out of BN254 scalar field range" }, 400);
      }
      const key = val.toString();
      if (!seen.has(key)) {
        seen.add(key);
        normalizedLeaves.push(val);
      }
    }

    const tree = await buildPoseidonMerkle(normalizedLeaves);
    const record = {
      merkleRoot: tree.rootHex,
      rootDec: tree.root,
      leafCount: normalizedLeaves.length,
      leaves: normalizedLeaves.map((l) => l.toString()),
    };
    atomicWrite(path.join(ALLOWLIST_DIR, `${tree.rootHex.toLowerCase()}.json`), JSON.stringify(record, null, 2));
    return c.json(record);
  } catch (err: any) {
    return c.json({ error: err.message }, 500);
  }
});

// Returns ONLY public commitment leaves & root; clients compute Merkle inclusion paths locally in browser!
app.get("/api/allowlist/:root", async (c) => {
  const rootHex = c.req.param("root").toLowerCase();
  const p = path.join(ALLOWLIST_DIR, `${rootHex}.json`);
  if (!fs.existsSync(p)) return c.json({ error: "Allowlist snapshot not found" }, 404);
  const rec = JSON.parse(fs.readFileSync(p, "utf8"));
  return c.json({
    merkleRoot: rec.merkleRoot,
    rootDec: rec.rootDec,
    leafCount: rec.leafCount,
    leaves: rec.leaves,
  });
});

// 6. OpenFour Backend Create Signer API (P1-1 & P1-2 Fixed: Full PresetValidator Pre-Sign Checks!)
app.post("/api/create-sign", async (c) => {
  try {
    const body = await c.req.json();
    const m = deployment;
    const provider = rpc;
    const signer = new ethers.Wallet(CORE_SIGNER_PK, provider);
    const coder = ethers.AbiCoder.defaultAbiCoder();

    const caller = ethers.getAddress(body.caller);
    const name = String(body.name || "").trim();
    const symbol = String(body.symbol || "").trim().toUpperCase();
    if (!name || !symbol) return c.json({ error: "Token name and symbol are required" }, 400);

    if (runtime.testnet) {
      const metadata = await fetchMetadataSafe(String(body.tokenUri||""));
      if (!metadata || metadata.name !== name || metadata.symbol !== symbol)
        return c.json({error:"Metadata must match this project"},400);
    }

    // P1-1: Fair-launch preset blocks block-0 buys during Sealed Commit; enforce 0% creator pre-buy clearly
    const presaleQuote = ethers.parseUnits(String(body.presaleQuote || "0"), 18);
    if (presaleQuote > 0n) {
      return c.json(
        { error: "0xFour fair-launch preset enforces 0% creator pre-buy during the Sealed Commit window." },
        400,
      );
    }

    const maxSupply = ethers.parseUnits(String(body.maxSupply || "1000000"), 18);
    const saleAmount = ethers.parseUnits(String(body.saleAmount || "800000"), 18);
    const raiseAmount = ethers.parseUnits(String(body.raiseAmount || "1"), 18);
    const defaultSealed = (saleAmount * 40n) / 100n;
    const sealedSupplyCap = body.sealedSupplyCap
      ? ethers.parseUnits(String(body.sealedSupplyCap), 18)
      : defaultSealed;
    const fairPrice = ethers.parseUnits(String(body.fairPrice || "0.000001"), 18);
    const minPurchase = ethers.parseUnits(String(body.minPurchase || "100"), 18);
    // P1-2: Default maxPurchase & maxBuyAmount to saleAmount (never hardcoded 800,000!)
    const maxPurchase = body.maxPurchase ? ethers.parseUnits(String(body.maxPurchase), 18) : saleAmount;
    const maxBuyAmount = body.maxBuyAmount ? ethers.parseUnits(String(body.maxBuyAmount), 18) : maxPurchase;
    const maxSellAmount = ethers.parseUnits(String(body.maxSellAmount || "0"), 18);
    const maxPerParticipant = body.maxPerParticipant
      ? ethers.parseUnits(String(body.maxPerParticipant), 18)
      : sealedSupplyCap;
    const windows = [body.commitDuration ?? 300, body.revealDuration ?? 300];
    if (!windows.every(v => (typeof v === "number" || typeof v === "string") &&
      /^\d+$/.test(String(v)) && Number(v) >= 1 && Number(v) <= 31536000)) {
      return c.json({ error: "Each window must be an integer from 1 to 31536000 seconds" }, 400);
    }
    const [commitDuration, revealDuration] = windows.map(v => BigInt(v));
    const buyFeeBps = Number(body.buyFeeBps || 0);
    const sellFeeBps = Number(body.sellFeeBps || 0);
    const feeRecipient =
      buyFeeBps > 0 || sellFeeBps > 0
        ? ethers.getAddress(body.feeRecipient || caller)
        : ethers.ZeroAddress;
    const zkMerkleRoot = body.zkMerkleRoot && body.zkMerkleRoot !== "0x" ? body.zkMerkleRoot : ethers.ZeroHash;
    const quoteAsset = ethers.getAddress(body.quoteAsset || m.addresses.wrappedNative);

    // Mirror ZeroXFourPresetValidator invariants BEFORE signing so creators never waste gas on reverting txs!
    if (maxSupply <= 0n || saleAmount <= 0n) return c.json({ error: "maxSupply and saleAmount must be > 0" }, 400);
    if (saleAmount >= maxSupply) {
      return c.json({ error: "saleAmount must be strictly less than maxSupply to reserve PancakeSwap V2 LP tokens" }, 400);
    }
    if (raiseAmount < MIN_RAISE_WEI) {
      return c.json({ error: "raiseAmount must be at least 0.1 BNB" }, 400);
    }
    if (sealedSupplyCap <= 0n || sealedSupplyCap >= saleAmount) {
      return c.json({ error: "sealedSupplyCap must be between 1% and 99% of saleAmount" }, 400);
    }
    if (fairPrice <= 0n) return c.json({ error: "fairPrice must be > 0" }, 400);

    const sealedQuote = (sealedSupplyCap * fairPrice) / TOKEN_UNIT;
    if (sealedQuote >= raiseAmount) {
      return c.json({ error: "Sealed allocation cost (sealedSupplyCap × fairPrice) must be less than raiseAmount" }, 400);
    }
    const bondSupply = saleAmount - sealedSupplyCap;
    const twoAvgBondPrice = (2n * (raiseAmount - sealedQuote) * TOKEN_UNIT) / bondSupply;
    if (twoAvgBondPrice <= 2n * fairPrice) {
      const avgPrice = Number(ethers.formatEther(raiseAmount)) / Number(ethers.formatUnits(saleAmount, 18));
      return c.json(
        {
          error: `fairPrice must be strictly below average sale price (${avgPrice.toPrecision(4)} BNB/token) for a rising bonding curve`,
        },
        400,
      );
    }
    if (minPurchase <= 0n || maxPurchase < minPurchase || maxPurchase > saleAmount) {
      return c.json({ error: "maxPurchase must be between minPurchase and saleAmount" }, 400);
    }
    if (maxBuyAmount < minPurchase || maxBuyAmount > maxPurchase) {
      return c.json({ error: "maxBuyAmount must be within [minPurchase, maxPurchase]" }, 400);
    }
    if (buyFeeBps < 0 || buyFeeBps > 1000 || sellFeeBps < 0 || sellFeeBps > 1000) {
      return c.json({ error: "buyFeeBps and sellFeeBps must be <= 1000 (10%)" }, 400);
    }
    if (quoteAsset !== ethers.getAddress(m.addresses.wrappedNative)) {
      return c.json({ error: "Sealed orders require the native BNB market" }, 400);
    }
    if (maxPerParticipant < minPurchase || maxPerParticipant > sealedSupplyCap) {
      return c.json({ error: "maxPerParticipant must be between minPurchase and sealedSupplyCap" }, 400);
    }

    const curveParams = coder.encode(
      ["(uint256,uint256,uint256,uint256)"],
      [[sealedSupplyCap, fairPrice, minPurchase, maxPurchase]],
    );
    const tradeParams = coder.encode(
      ["(uint256,uint256,uint16,uint16,address)"],
      [[maxBuyAmount, maxSellAmount, buyFeeBps, sellFeeBps, feeRecipient]],
    );
    const customDataParams = coder.encode(
      ["(uint64,uint64,bytes32,uint256,address,address)"],
      [[commitDuration, revealDuration, zkMerkleRoot, maxPerParticipant, m.addresses.router, m.addresses.zkVerifier]],
    );

    const latestBlock = await provider.getBlock("latest");
    if (!latestBlock) throw Error("Missing latest block");
    const now = BigInt(latestBlock.timestamp);
    const requestId = BigInt(ethers.hexlify(crypto.randomBytes(16)));
    const presetId = BigInt(m.presetId);
    const createFee = 0n;

    const createArgs = coder.encode(
      [CREATE_ARGS_TUPLE],
      [
        {
          requestId,
          presetId,
          validTimestamp: now + 3600n,
          createFee,
          presaleQuote,
          antiSniperEnabled: Boolean(body.antiSniperEnabled),
          partner: ethers.ZeroAddress,
          initParams: {
            name,
            symbol,
            tokenUri: String(body.tokenUri || ""),
            maxSupply,
            saleAmount,
            raiseAmount,
            quoteAsset,
            tokenSalt: ethers.ZeroHash,
            tokenParams: "0x",
            vaultParams: "0x",
            curveParams,
            tradeParams,
            migrateParams: "0x",
            customDataParams,
          },
        },
      ],
    );

    const payload = ethers.solidityPacked(
      ["string", "uint256", "address", "bytes32"],
      ["createOpenFourToken", BigInt(m.chainId), caller, ethers.keccak256(createArgs)],
    );
    const digest = ethers.keccak256(payload);
    await assertChain(provider, chainId);
    const signature = await signer.signMessage(ethers.getBytes(digest));

    return c.json({
      coreAddress: m.addresses.core,
      presetId: m.presetId,
      createArgs,
      signature,
      createFee: createFee.toString(),
      presaleQuote: presaleQuote.toString(),
      value: (createFee + presaleQuote).toString(),
    });
  } catch (err: any) {
    return c.json({ error: err.message }, 500);
  }
});

// 7. Gasless Privacy Relayer — Reveal & EIP-712 Stealth Vault Exit (P0-1 & P0-3 Fixes!)
app.use("/api/relay/*", bodyLimit({maxSize: 16384}));
app.post("/api/relay/reveal", async (c) => {
  try {
    const body = await c.req.json();
    const m = deployment;
    const provider = rpc;
    const relayer = new ethers.Wallet(RELAYER_PK, provider);
    const router = new ethers.Contract(m.addresses.router, ROUTER_ABI, relayer);

    const rec = await relay(router, "revealAndBuy", [
      body.commitId,
      ethers.getAddress(body.stealthRecipient),
      BigInt(body.actualSpendWei),
      BigInt(body.minTokensOutWei || "1"),
      body.salt,
      {
        nullifierHash: body.zk?.nullifierHash || ethers.ZeroHash,
        pA: (body.zk?.pA || ["0", "0"]).map(BigInt),
        pB: (body.zk?.pB || [["0", "0"], ["0", "0"]]).map((row: any[]) => row.map(BigInt)),
        pC: (body.zk?.pC || ["0", "0"]).map(BigInt),
      },
      body.ephemeralPubKey || "0x02",
      body.viewTag || "0x00",
    ]);
    return c.json({ ok: true, txHash: rec.hash, relayer: relayer.address });
  } catch (err: any) {
    if (err instanceof RelayPending) return c.json({ error: "Relay awaiting on-chain confirmation. Check activity before retrying." }, 503);
    if (err instanceof QueueFull) return c.json({ error: "Relay busy. Retry later." }, 429);
    return c.json({ error: "Relay failed. Check the order on-chain before retrying." }, 400);
  }
});

app.post("/api/relay/stealth-exit", async (c) => {
  try {
    const body = await c.req.json();
    const m = deployment;
    const provider = rpc;
    const relayer = new ethers.Wallet(RELAYER_PK, provider);
    const router = new ethers.Contract(m.addresses.router, ROUTER_ABI, relayer);

    const o = body.order;
    const orderTuple = {
      token: ethers.getAddress(o.token),
      stealthOwner: ethers.getAddress(o.stealthOwner),
      amount: BigInt(o.amount),
      minBnbOut: BigInt(o.minBnbOut || "0"),
      payoutRecipient: ethers.getAddress(o.payoutRecipient),
      relayerFeeBps: Number(o.relayerFeeBps ?? 50),
      nonce: BigInt(o.nonce),
      deadline: BigInt(o.deadline),
      withdrawRawTokens: Boolean(o.withdrawRawTokens),
    };

    const rec = await relay(router, "stealthExit", [orderTuple, body.signature]);
    const parsed = rec.logs
      .map((l: any) => {
        try {
          return router.interface.parseLog(l);
        } catch {
          return null;
        }
      })
      .find((p: any) => p?.name === "StealthExited");

    return c.json({
      ok: true,
      txHash: rec.hash,
      relayer: relayer.address,
      bnbOut: parsed ? ethers.formatEther(parsed.args.bnbOut) : "0",
      relayerFee: parsed ? ethers.formatEther(parsed.args.relayerFee) : "0",
      withdrewRawTokens: Boolean(orderTuple.withdrawRawTokens),
    });
  } catch (err: any) {
    if (err instanceof RelayPending) return c.json({ error: "Relay awaiting on-chain confirmation. Check activity before retrying." }, 503);
    if (err instanceof QueueFull) return c.json({ error: "Relay busy. Retry later." }, 429);
    return c.json({ error: "Relay failed. Check the order on-chain before retrying." }, 400);
  }
});

// Live PancakeSwap V2 quote for graduated tokens (P1-5)
app.get("/api/pcs-quote", async (c) => {
  try {
    const m = deployment;
    const token = ethers.getAddress(c.req.query("token") || "");
    const side = c.req.query("side") || "sell"; // "buy" (BNB->token) or "sell" (token->BNB)
    const amountIn = BigInt(c.req.query("amountIn") || "0");
    if (amountIn <= 0n) return c.json({ amountOut: "0" });

    const provider = rpc;
    const pcs = new ethers.Contract(BSC_TESTNET_V2_ROUTER, PCS_ROUTER_ABI, provider);
    const pathArr = side === "buy" ? [m.addresses.wrappedNative, token] : [token, m.addresses.wrappedNative];
    const amounts = await pcs.getAmountsOut(amountIn, pathArr);
    return c.json({ amountOut: amounts[1].toString(), pcsRouter: BSC_TESTNET_V2_ROUTER });
  } catch (err: any) {
    return c.json({ error: err.shortMessage || err.message, amountOut: "0" }, 400);
  }
});

const blockTsCache = new Map<string, number>();
const tokensListCache = new Map<string, { ts: number; data: any }>();
const tokenDetailCache = new Map<string, { ts: number; data: any }>();
const CACHE_TTL_MS = 2500;

async function getBlockTimestamps(provider: ethers.JsonRpcProvider, events: {blockHash:string;blockNumber:number}[]) {
  const times = new Map<number,number>();
  const unique = [...new Map(events.map(e => [e.blockHash, e.blockNumber]))];
  for (let i=0; i<unique.length; i+=16) {
    await Promise.all(unique.slice(i,i+16).map(async ([hash,number]) => {
      let ts = blockTsCache.get(hash);
      if (ts === undefined) {
        const block = await provider.getBlock(hash);
        if (!block || block.number !== number) throw Error("Missing event block");
        ts = block.timestamp;
        if (blockTsCache.size >= 10000) blockTsCache.delete(blockTsCache.keys().next().value!);
        blockTsCache.set(hash,ts);
      }
      times.set(number,ts);
    }));
  }
  return times;
}

interface CandlePoint {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

function buildRealMarketMetrics(
  rawTradeLogs: any[],
  tsMap: Map<number, number>,
  latestTs: number,
  bucketSec = 60,
): {
  candles: CandlePoint[];
  volume24h?: number;
  change24h?: number;
  priceHistory?: number[];
} {
  if (!rawTradeLogs.length) return { candles: [] };

  const sorted = [...rawTradeLogs].sort((a: any, b: any) => a.blockNumber - b.blockNumber || a.index - b.index);
  const cutoff24h = latestTs - 86400;

  const candles: CandlePoint[] = [];
  const priceHistory: number[] = [];
  const prices24h: number[] = [];
  let vol24h = 0;
  let hasTrade24h = false;

  for (const l of sorted) {
    const ts = tsMap.get(l.blockNumber);
    if (ts === undefined) continue;

    const lastPriceNum = Number(ethers.formatUnits(l.args.lastPrice, 18));
    const tokNum = Number(ethers.formatUnits(l.args.tokenAmount, 18));
    const curveQuoteNum = Number(ethers.formatEther(l.args.curveQuoteAmount));
    const traderQuoteNum = Number(ethers.formatEther(l.args.traderQuoteAmount));
    const price = lastPriceNum > 0 ? lastPriceNum : tokNum > 0 ? curveQuoteNum / tokNum : 0;
    if (!(price > 0)) continue;

    const volBnb = traderQuoteNum > 0 ? traderQuoteNum : curveQuoteNum;
    priceHistory.push(price);

    if (ts >= cutoff24h) {
      hasTrade24h = true;
      vol24h += volBnb;
      prices24h.push(price);
    }

    const bucketTime = Math.floor(ts / bucketSec) * bucketSec;
    const prev = candles[candles.length - 1];
    if (prev && prev.time === bucketTime) {
      prev.high = Math.max(prev.high, price);
      prev.low = Math.min(prev.low, price);
      prev.close = price;
      prev.volume = Number((prev.volume + volBnb).toFixed(12));
    } else {
      const open = prev ? prev.close : price;
      candles.push({
        time: bucketTime,
        open,
        high: Math.max(open, price),
        low: Math.min(open, price),
        close: price,
        volume: Number(volBnb.toFixed(12)),
      });
    }
  }

  const out: {
    candles: CandlePoint[];
    volume24h?: number;
    change24h?: number;
    priceHistory?: number[];
  } = { candles };

  if (hasTrade24h) {
    out.volume24h = Number(vol24h.toFixed(8));
  }
  if (prices24h.length >= 2 && prices24h[0] > 0) {
    out.change24h = Number((((prices24h[prices24h.length - 1] - prices24h[0]) / prices24h[0]) * 100).toFixed(2));
  }
  if (priceHistory.length > 0) {
    out.priceHistory = priceHistory.slice(-64);
  }
  return out;
}

// 8. Real On-Chain Token List & Detail Indexer (P1-5, P1-6, P2-2 Fixed!)
async function fetchMetadataSafe(uri: string) {
  // The local demo serves its own metadata. Never fetch arbitrary on-chain URLs.
  const prefix = PUBLIC_BASE + "/api/metadata/";
  if (!uri || !uri.startsWith(prefix)) return null;
  const filename = uri.slice(prefix.length);
  if (!/^[a-zA-Z0-9_-]+\.json$/.test(filename)) return null;
  try {
    return JSON.parse(fs.readFileSync(path.join(META_DIR, filename), "utf8"));
  } catch {
    return null;
  }
}

async function hydrateToken(
  provider: ethers.JsonRpcProvider,
  m: any,
  ev: any,
  chain: ReturnType<typeof snapshot>,
  preloadedTradeLogs?: any[],
) {
  const latestTs = chain.head.timestamp;
  const at = {blockTag: chain.head.number};
  const args = ev.args;
  const tokenAddr = args.token;
  const core = new ethers.Contract(m.addresses.core, CORE_ABI, provider);
  const vault = new ethers.Contract(args.vault, VAULT_ABI, provider);
  const curve = new ethers.Contract(args.curveModule, CURVE_ABI, provider);
  const router = new ethers.Contract(m.addresses.router, ROUTER_ABI, provider);

  const trade = new ethers.Contract(args.tradeModule, [
    "function config() view returns (uint256 maxBuyAmount,uint256 maxSellAmount,uint16 buyFeeBps,uint16 sellFeeBps,address feeRecipient)",
  ], provider);
  const [vaultPhase, remainingForSale, totalRaised, curveParams, endPrice, tradeParams] = await Promise.all([
    vault.phase(at),
    vault.remainingForSale(at),
    vault.totalRaised(at),
    curve.params(at),
    curve.endPrice(at),
    trade.config(at),
  ]);

  const lastPrice = await curve.getLastPrice(tokenAddr, remainingForSale, totalRaised, at);

  let privacy: any = null;
  if (args.customData && args.customData !== ethers.ZeroAddress) {
    const cd = new ethers.Contract(args.customData, CUSTOM_DATA_ABI, provider);
    const [cfg, totalSealedSold, revealCount, openTradeCount, migrated] = await Promise.all([
      cd.getPrivacyConfig(at),
      cd.totalSealedSold(at),
      cd.revealCount(at),
      cd.openTradeCount(at),
      cd.migrated(at),
    ]);
    const commitEnd = Number(cfg.commitEnd);
    const revealEnd = Number(cfg.revealEnd);
    const lifecyclePhase =
      Number(vaultPhase) === 3 || migrated
        ? 3 // Graduated
        : latestTs < commitEnd
          ? 0 // Sealed Commit
          : latestTs < revealEnd
            ? 1 // ZK Reveal
            : 2; // Open Curve

    privacy = {
      commitEnd,
      revealEnd,
      zkMerkleRoot: cfg.zkMerkleRoot,
      zkEnabled: cfg.zkMerkleRoot !== ethers.ZeroHash,
      maxPerParticipant: ethers.formatUnits(cfg.maxPerParticipant, 18),
      authorizedRouter: cfg.authorizedRouter,
      zkVerifier: cfg.zkVerifier,
      totalSealedSold: ethers.formatUnits(totalSealedSold, 18),
      revealCount: Number(revealCount),
      openTradeCount: Number(openTradeCount),
      migrated,
      lifecyclePhase,
    };
  }

  const [commitLogs, migrateLogs, tradeLogs] = await Promise.all([
    chain.logs(router, router.filters.SealedCommitted(tokenAddr), ev.blockNumber),
    chain.logs(core, core.filters.MigrateExecuted(null, null, tokenAddr), ev.blockNumber),
    preloadedTradeLogs !== undefined
      ? Promise.resolve(preloadedTradeLogs)
      : chain.logs(core, core.filters.TradeExecuted(tokenAddr), ev.blockNumber),
  ]);

  const tsMap = await getBlockTimestamps(
    provider,
    [ev, ...tradeLogs],
  );
  let market = buildRealMarketMetrics(tradeLogs, tsMap, latestTs);
  const swaps: Array<{id:string;kind:"buy"|"sell";actor:string;amountPrimary:string;amountSecondary:string;txHash:string;blockNumber:number;logIndex:number}> = [];

  let pcsPair: string | null = null;
  let migrationTxHash: string | null = null;
  if (migrateLogs.length > 0) {
    const ml: any = migrateLogs[migrateLogs.length - 1];
    migrationTxHash = ml.transactionHash;
    try {
      const [decodedPair] = ethers.AbiCoder.defaultAbiCoder().decode(["address"], ml.args.encodedMigratedData);
      if (decodedPair && decodedPair !== ethers.ZeroAddress) pcsPair = decodedPair;
    } catch {
      throw Error("Invalid migration record");
    }
  }

  let pool: {poolTokens: string; poolQuote: string; poolPrice: number} | undefined;
  if (privacy?.lifecyclePhase === 3 && !pcsPair) throw Error("Missing migration record");
  if (pcsPair) {
    market = {candles: []};
    const pair = new ethers.Contract(pcsPair, [
      "event Swap(address indexed sender,uint amount0In,uint amount1In,uint amount0Out,uint amount1Out,address indexed to)",
      "event Sync(uint112 reserve0,uint112 reserve1)",
      "function token0() view returns (address)",
      "function token1() view returns (address)",
      "function getReserves() view returns (uint112,uint112,uint32)",
    ], provider);
    const [t0, t1, [r0, r1]] = await Promise.all([pair.token0(at), pair.token1(at), pair.getReserves(at)]);
    const baseFirst = t0.toLowerCase() === tokenAddr.toLowerCase();
    const [base, quote] = baseFirst ? [t0, t1] : [t1, t0];
    const [tokens, funds] = baseFirst ? [r0, r1] : [r1, r0];
    if (base.toLowerCase() === tokenAddr.toLowerCase() && quote.toLowerCase() === m.addresses.wrappedNative.toLowerCase() && funds > 0n && tokens > 0n) {
      pool = { poolTokens: ethers.formatEther(tokens), poolQuote: ethers.formatEther(funds), poolPrice: Number(funds) / Number(tokens) };
      // V2 emits Sync immediately before each Swap. Use the post-swap reserve
      // ratio for OHLC and the actual wrapped-native side for volume.
      const start = migrateLogs[migrateLogs.length - 1].blockNumber;
      const [updates, fills] = await Promise.all([chain.logs(pair, pair.filters.Sync(), start),chain.logs(pair, pair.filters.Swap(), start)]);
      const reserves = new Map(updates.map((log:any) => [log.transactionHash+":"+log.index,log.args]));
      const points = [];
      for (const fill of fills as any[]) {
        const state = reserves.get(fill.transactionHash+":"+(fill.index-1));
        if (!state || !state[0] || !state[1]) continue;
        const [t,q] = baseFirst ? [state[0], state[1]] : [state[1],state[0]];
        const f = fill.args;
        const buy = (baseFirst ? f.amount0Out : f.amount1Out)>0n;
        const tokenAmount = baseFirst ? f.amount0In+f.amount0Out : f.amount1In+f.amount1Out;
        const funds = baseFirst ? f.amount1In+f.amount1Out : f.amount0In+f.amount0Out;
        points.push({blockHash:fill.blockHash,blockNumber:fill.blockNumber,index:fill.index,args:{lastPrice:q*TOKEN_UNIT/t,tokenAmount,curveQuoteAmount:funds,traderQuoteAmount:funds}});
        swaps.push({id:fill.transactionHash+'-'+fill.index,kind:buy?'buy':'sell',actor:f.to,amountPrimary:Number(ethers.formatEther(tokenAmount)).toLocaleString("en-US",{maximumFractionDigits:2})+' '+args.symbol,amountSecondary:Number(ethers.formatEther(funds)).toFixed(5)+' BNB · V2',txHash:fill.transactionHash,blockNumber:fill.blockNumber,logIndex:fill.index});
      }
      market = buildRealMarketMetrics(points, await getBlockTimestamps(provider, points), latestTs);
    }
  }
  const metadata = await fetchMetadataSafe(args.tokenMetaUri);
  const isNativeBnb = args.quoteAsset.toLowerCase() === m.addresses.wrappedNative.toLowerCase();

  return {
    address: tokenAddr,
    name: args.name,
    symbol: args.symbol,
    creator: args.creator,
    presetId: args.presetId.toString(),
    quoteAsset: args.quoteAsset,
    quoteSymbol: isNativeBnb ? "BNB" : "ERC20",
    isNativeBnb,
    maxSupply: ethers.formatUnits(args.maxSupply, 18),
    saleAmount: ethers.formatUnits(args.saleAmount, 18),
    raiseAmount: ethers.formatUnits(args.raiseAmount, 18),
    remainingForSale: ethers.formatUnits(remainingForSale, 18),
    totalRaised: ethers.formatUnits(totalRaised, 18),
    initialPrice: ethers.formatUnits(args.initialPrice, 18),
    lastPrice: ethers.formatUnits(lastPrice, 18),
    endPrice: endPrice ? ethers.formatUnits(endPrice, 18) : "0",
    minPurchase: ethers.formatEther(curveParams.minPurchase),
    maxBuyAmount: ethers.formatEther(tradeParams.maxBuyAmount),
    buyFeeBps: Number(tradeParams.buyFeeBps),
    sellFeeBps: Number(tradeParams.sellFeeBps),
    sealedSupplyCap: curveParams ? ethers.formatUnits(curveParams.sealedSupplyCap, 18) : "0",
    vaultPhase: Number(vaultPhase),
    vault: args.vault,
    curveModule: args.curveModule,
    tradeModule: args.tradeModule,
    migrateModule: args.migrateModule,
    customData: args.customData,
    tokenMetaUri: args.tokenMetaUri,
    metadata,
    privacy,
    pcsPair,
    ...pool,
    migrationTxHash,
    commitCount: commitLogs.length,
    blockNumber: ev.blockNumber,
    launchTimestamp: tsMap.get(ev.blockNumber),
    ...(preloadedTradeLogs !== undefined ? { candles: market.candles, swaps } : {}),
    ...(market.volume24h !== undefined ? { volume24h: market.volume24h } : {}),
    ...(market.change24h !== undefined ? { change24h: market.change24h } : {}),
    ...(market.priceHistory !== undefined ? { priceHistory: market.priceHistory } : {}),
  };
}

app.get("/api/tokens", async (c) => {
  try {
    const m = deployment;
    const provider = marketRpc;
    const latest = await provider.getBlock("latest");
    if (!latest?.hash) throw Error("Missing latest block");
    const chain = snapshot(provider, latest);
    const latestTs = latest.timestamp;
    const cacheKey = `${m.addresses.core}:${latest.hash}`;
    const cached = tokensListCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
      return c.json(cached.data);
    }

    const core = new ethers.Contract(m.addresses.core, CORE_ABI, provider);
    // Keep older launches discoverable when the head advances.
    const fromBlock = m.deployBlock;
    const logs = await chain.logs(core, core.filters.TokenCreated(null, BigInt(m.presetId)), fromBlock);
    const items = [];
    logs.reverse();
    for (let i=0; i<logs.length; i+=4) {
      items.push(...await Promise.all(logs.slice(i,i+4).map(ev => hydrateToken(provider, m, ev, chain))));
    }
    await chain.verify();
    const payload = { tokens: items, blockTimestamp: latestTs };
    tokensListCache.clear();
    tokensListCache.set(cacheKey, { ts: Date.now(), data: payload });
    return c.json(payload);
  } catch {
    return c.json({ error: "Market data unavailable. Retry shortly." }, 503);
  }
});

app.get("/api/tokens/:address", async (c) => {
  try {
    const m = deployment;
    const provider = marketRpc;
    if (!ethers.isAddress(c.req.param("address"))) return c.json({ error: "Invalid token address" }, 400);
    const tokenAddr = ethers.getAddress(c.req.param("address"));
    const latest = await provider.getBlock("latest");
    if (!latest?.hash) throw Error("Missing latest block");
    const chain = snapshot(provider, latest);
    const latestTs = latest.timestamp;
    const cacheKey = `${m.addresses.core}:${tokenAddr.toLowerCase()}:${latest.hash}`;
    const cached = tokenDetailCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
      return c.json(cached.data);
    }

    const core = new ethers.Contract(m.addresses.core, CORE_ABI, provider);
    const router = new ethers.Contract(m.addresses.router, ROUTER_ABI, provider);

    const created = await chain.logs(core, core.filters.TokenCreated(null, BigInt(m.presetId)), m.deployBlock);
    const createLogs = created.filter((log: any) => log.args.token === tokenAddr);
    if (!createLogs.length) return c.json({ error: "Token not found on this OpenFourCore" }, 404);

    const [tradeLogs, commitLogs, revealLogs, refundLogs, stealthLogs, exitLogs, wrappedLogs] = await Promise.all([
      chain.logs(core, core.filters.TradeExecuted(tokenAddr), createLogs[0].blockNumber),
      chain.logs(router, router.filters.SealedCommitted(tokenAddr), createLogs[0].blockNumber),
      chain.logs(router, router.filters.SealedRevealed(tokenAddr), createLogs[0].blockNumber),
      chain.logs(router, router.filters.ExpiredCommitmentRefunded(tokenAddr), createLogs[0].blockNumber),
      chain.logs(router, router.filters.StealthAnnouncement(tokenAddr), createLogs[0].blockNumber),
      chain.logs(router, router.filters.StealthExited(tokenAddr), createLogs[0].blockNumber),
      chain.logs(router, router.filters.RefundWrapped(tokenAddr), createLogs[0].blockNumber),
    ]);

    const {candles,swaps, ...tokenInfo} = await hydrateToken(provider, m, createLogs[0], chain, tradeLogs);

    // P2-2 Fix: Deduplicate TradeExecuted rows whose txHash is already represented by SealedRevealed or StealthExited
    const revealTxSet = new Set(revealLogs.map((l: any) => l.transactionHash.toLowerCase()));
    const exitTxSet = new Set(exitLogs.map((l: any) => l.transactionHash.toLowerCase()));
    const filteredTrades = tradeLogs.filter(
      (l: any) => !revealTxSet.has(l.transactionHash.toLowerCase()) && !exitTxSet.has(l.transactionHash.toLowerCase()),
    );

    const commits = commitLogs.map((l: any) => ({
      id: `${l.transactionHash}-${l.index}`,
      commitId: l.args.commitId,
      commitHash: l.args.commitHash,
      bucketAmount: ethers.formatEther(l.args.bucketAmount),
      txHash: l.transactionHash,
      blockNumber: l.blockNumber,
      logIndex: l.index,
    }));

    const wrappedChanges = new Set(wrappedLogs.filter((l: any) => !l.args.isPenalty &&
      l.args.wrappedNative.toLowerCase() === m.addresses.wrappedNative.toLowerCase())
      .map((l: any) => l.transactionHash + l.args.commitId));
    const refundAsset = (l: any) => wrappedChanges.has(l.transactionHash + l.args.commitId) ? "WBNB" : "BNB";
    const reveals = revealLogs.map((l: any) => ({
      id: `${l.transactionHash}-${l.index}`,
      commitId: l.args.commitId,
      stealthRecipient: l.args.stealthRecipient,
      quoteSpent: ethers.formatEther(l.args.quoteSpent),
      tokensBought: ethers.formatUnits(l.args.tokensBought, 18),
      refundAsset: refundAsset(l),
      quoteRefunded: ethers.formatEther(l.args.quoteRefunded),
      txHash: l.transactionHash,
      blockNumber: l.blockNumber,
      logIndex: l.index,
    }));

    const refunds = refundLogs.map((l: any) => ({
      id: `${l.transactionHash}-${l.index}`,
      commitId: l.args.commitId,
      committer: l.args.committer,
      refundAsset: refundAsset(l),
      refundedAmount: ethers.formatEther(l.args.refundedAmount),
      penaltyAmount: ethers.formatEther(l.args.penaltyAmount),
      txHash: l.transactionHash,
      blockNumber: l.blockNumber,
      logIndex: l.index,
    }));

    const stealthExits = exitLogs.map((l: any) => ({
      id: `${l.transactionHash}-${l.index}`,
      stealthOwner: l.args.stealthOwner,
      payoutRecipient: l.args.payoutRecipient,
      tokenAmount: ethers.formatUnits(l.args.tokenAmount, 18),
      bnbOut: ethers.formatEther(l.args.bnbOut),
      relayerFee: ethers.formatEther(l.args.relayerFee),
      withdrewRawTokens: l.args.withdrewRawTokens,
      txHash: l.transactionHash,
      blockNumber: l.blockNumber,
      logIndex: l.index,
    }));

    const trades = filteredTrades.map((l: any) => ({
      id: `${l.transactionHash}-${l.index}`,
      trader: l.args.trader,
      isBuy: l.args.isBuy,
      tokenAmount: ethers.formatUnits(l.args.tokenAmount, 18),
      quoteAmount: ethers.formatEther(l.args.traderQuoteAmount),
      lastPrice: ethers.formatUnits(l.args.lastPrice, 18),
      totalRaised: ethers.formatEther(l.args.totalRaised),
      txHash: l.transactionHash,
      blockNumber: l.blockNumber,
      logIndex: l.index,
    }));

    // Unified chronologically sorted on-chain activity feed (blockNumber DESC, logIndex DESC)
    const activity = [
      ...(swaps || []),
      ...commits.map((x) => ({
        id: x.id,
        kind: "commit" as const,
        actor: x.commitHash,
        amountPrimary: `${Number(x.bucketAmount).toFixed(2)} BNB`,
        amountSecondary: "Sealed Bucket",
        txHash: x.txHash,
        blockNumber: x.blockNumber,
        logIndex: x.logIndex,
      })),
      ...reveals.map((x) => ({
        id: x.id,
        kind: "reveal" as const,
        actor: x.stealthRecipient,
        amountPrimary: `${Number(x.tokensBought).toLocaleString(undefined, { maximumFractionDigits: 2 })} ${tokenInfo.symbol}`,
        amountSecondary: `${Number(x.quoteSpent).toFixed(4)} BNB`,
        txHash: x.txHash,
        blockNumber: x.blockNumber,
        logIndex: x.logIndex,
      })),
      ...refunds.map((x) => ({
        id: x.id,
        kind: "refund" as const,
        actor: x.committer,
        amountPrimary: `${Number(x.refundedAmount).toFixed(4)} ${x.refundAsset}`,
        amountSecondary: `-${Number(x.penaltyAmount).toFixed(4)} fee`,
        txHash: x.txHash,
        blockNumber: x.blockNumber,
        logIndex: x.logIndex,
      })),
      ...stealthExits.map((x) => ({
        id: x.id,
        kind: "stealth_exit" as const,
        actor: x.payoutRecipient,
        amountPrimary: x.withdrewRawTokens
          ? `${Number(x.tokenAmount).toLocaleString(undefined, { maximumFractionDigits: 2 })} ${tokenInfo.symbol}`
          : `${Number(x.bnbOut).toFixed(5)} BNB`,
        amountSecondary: x.withdrewRawTokens ? "Raw Withdraw" : "Gasless Stealth Sell",
        txHash: x.txHash,
        blockNumber: x.blockNumber,
        logIndex: x.logIndex,
      })),
      ...trades.map((x) => ({
        id: x.id,
        kind: x.isBuy ? ("buy" as const) : ("sell" as const),
        actor: x.trader,
        amountPrimary: `${Number(x.tokenAmount).toLocaleString(undefined, { maximumFractionDigits: 2 })} ${tokenInfo.symbol}`,
        amountSecondary: `${Number(x.quoteAmount).toFixed(5)} BNB`,
        txHash: x.txHash,
        blockNumber: x.blockNumber,
        logIndex: x.logIndex,
      })),
    ].sort((a, b) => (b.blockNumber - a.blockNumber) || (b.logIndex - a.logIndex));

    const payload = {
      token: tokenInfo,
      blockTimestamp: latestTs,
      candles,
      activity,
      commits: commits.reverse(),
      reveals: reveals.reverse(),
      refunds: refunds.reverse(),
      stealthExits: stealthExits.reverse(),
      trades: trades.reverse(),
      stealthAnnouncements: stealthLogs.reverse().map((l: any) => ({
        id: `${l.transactionHash}-${l.index}`,
        stealthRecipient: l.args.stealthRecipient,
        ephemeralPubKey: l.args.ephemeralPubKey,
        viewTag: l.args.viewTag,
        tokenAmount: ethers.formatUnits(l.args.tokenAmount, 18),
        txHash: l.transactionHash,
        blockNumber: l.blockNumber,
      })),
    };
    await chain.verify();
    if (tokenDetailCache.size > 64) tokenDetailCache.clear();
    tokenDetailCache.set(cacheKey, { ts: Date.now(), data: payload });
    return c.json(payload);
  } catch {
    return c.json({ error: "Market data unavailable. Retry shortly." }, 503);
  }
});

// 9. Local Fork Time-Travel Helper (Strictly disabled outside chainId 31337)
if (!runtime.testnet) app.post("/api/dev/advance-time", async (c) => {
  try {
    const m = deployment;
    if (Number(m.chainId) !== 31337) return c.json({ error: "Only available on local fork (chainId 31337)" }, 403);
    const body = await c.req.json();
    const seconds = Math.min(86400, Math.max(1, Number(body.seconds || 305)));
    const provider = rpc;
    await assertChain(provider, 31337);
    await provider.send("evm_increaseTime", [seconds]);
    await provider.send("evm_mine", []);
    const b = await provider.getBlock("latest");
    return c.json({ ok: true, blockTimestamp: b?.timestamp, blockNumber: b?.number });
  } catch (err: any) {
    return c.json({ error: err.message }, 500);
  }
});

serve({ fetch: app.fetch, port: PORT, hostname: process.env.HOST || "127.0.0.1" }, () => {
  console.log(`0xFour Backend listening on ${PUBLIC_BASE}`);
});
