import { configuration, testnetKeys, budget, imageExt } from "./runtime";
import { createMarketApi, testnetMarkets, ROUTER_ABI, TOKEN_UNIT } from "./markets";
import { statePaths, atomicWrite, checkVolume, lockTestnet } from "./state";
import { RelayJournal, RelayPending } from "./relayJournal";
import { RelayQueue, QueueFull } from "./relay";
import { assertChain, checkLaunchRoles, inspectDeployment, validateManifest, verifyProofFiles } from "./deployment";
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
const proof = runtime.testnet ? verifyProofFiles(ZK_BUILD_DIR,deployment.proof) : null;
await inspectDeployment(deployment, runtime.profile, rpc);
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

const MIN_RAISE_WEI = ethers.parseEther("0.1");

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

// Keep history nodes entirely separate from the transaction provider.
const { app: marketApi, fetchMetadataSafe } = runtime.testnet
  ? testnetMarkets(deployment, PUBLIC_BASE, META_DIR)
  : createMarketApi(deployment, rpc, PUBLIC_BASE, META_DIR);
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
    if (runtime.testnet) {
      try {
        await checkLaunchRoles(m, provider, latestBlock.number);
      } catch {
        return c.json({ error: "Launch authority unavailable" }, 503);
      }
    }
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

app.route("/", marketApi);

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
  if (runtime.testnet) {
    // Warm the launch history once after start so the first visitor does not
    // wait for the scan from the deployment block. Safe to ignore failures:
    // ordinary requests retry and share the same pending scan.
    let attempts = 0;
    const warm = () => {
      Promise.resolve(marketApi.request("/api/tokens"))
        .then((r: Response) => {
          if (!r.ok && ++attempts < 12) setTimeout(warm, 15000);
        })
        .catch(() => {
          if (++attempts < 12) setTimeout(warm, 15000);
        });
    };
    setTimeout(warm, 1000);
  }
});
