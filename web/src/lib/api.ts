import {
  vaultKeys,
  validateWitness,
  fieldModulus,
  type OrderWitness,
} from "./vaultBackup";
import { ethers } from "ethers";

export const API_BASE =
  process.env.NEXT_PUBLIC_API_BASE || "http://127.0.0.1:4000";

export const OPENFOUR_CORE_ABI = [
  "function createToken(bytes createArgs, bytes signature) external payable returns (address token)",
  "function buy(address token, uint256 amount, uint256 maxPayAmount, uint256 options, bytes proof) external payable",
  "function buyByBudget(address token, uint256 maxPayAmount, uint256 minAmountOut, uint256 options, bytes proof) external payable",
  "function sell(address token, uint256 amount, uint256 minReceiveAmount, uint256 options, bytes proof) external",
];

export const OPENFOUR_TOOLS_ABI = [
  "function estimateBuyByBudget(address token, address trader, uint256 maxQuotePayAmount, uint256 options, bytes proof) external returns (tuple(uint256 curveQuote, uint256 totalFee, uint256 userPays, uint256 userReceives, uint256 tokenAmount, uint256 executionPrice))",
  "function estimateSell(address token, address trader, uint256 amount, uint256 options, bytes proof) external returns (tuple(uint256 curveQuote, uint256 totalFee, uint256 userPays, uint256 userReceives, uint256 tokenAmount, uint256 executionPrice))",
];

export const ZEROXFOUR_ROUTER_ABI = [
  "function computeCommitHash(address token, address stealthRecipient, uint256 actualSpend, uint256 minTokensOut, bytes32 salt) view returns (bytes32)",
  "function commitOrder(address token, bytes32 commitHash) external payable returns (bytes32 commitId)",
  "function revealAndBuy(bytes32 commitId, address stealthRecipient, uint256 actualSpend, uint256 minTokensOut, bytes32 salt, tuple(bytes32 nullifierHash, uint256[2] pA, uint256[2][2] pB, uint256[2] pC) zk, bytes ephemeralPubKey, bytes1 viewTag) external returns (uint256 tokensBought)",
  "function stealthBuy(address token, address stealthRecipient, uint256 minTokensOut, bytes ephemeralPubKey, bytes1 viewTag) external payable returns (uint256 tokensBought)",
  "function refundExpiredCommitment(bytes32 commitId) external",
  "function commitments(bytes32) view returns (address committer, address token, bytes32 commitHash, uint256 bucketAmount, uint64 committedAt, uint8 status)",
  "function stealthBalances(address token, address stealthOwner) view returns (uint256)",
  "function stealthNonces(address stealthOwner) view returns (uint256)",
  "event SealedCommitted(address indexed token, bytes32 indexed commitId, bytes32 commitHash, uint256 bucketAmount)",
];

export const PCS_V2_ROUTER_ABI = [
  "function swapExactETHForTokensSupportingFeeOnTransferTokens(uint256 amountOutMin, address[] calldata path, address to, uint256 deadline) external payable",
  "function swapExactTokensForETHSupportingFeeOnTransferTokens(uint256 amountIn, uint256 amountOutMin, address[] calldata path, address to, uint256 deadline) external",
];

export const ERC20_ABI = [
  "function balanceOf(address) view returns (uint256)",
  "function approve(address spender, uint256 amount) external returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
];

// All 6 standardized buckets supported by ZeroXFourRouter.sol
export const STANDARD_BUCKETS = [
  "0.01",
  "0.05",
  "0.1",
  "0.5",
  "1.0",
  "2.0",
] as const;

// Development accounts belong to the local Hardhat node. Never embed signing keys.
export async function localSigner(health: HealthInfo, index: 1 | 4 = 1) {
  if (health.chainId !== 31337 || health.rpcUrl !== "http://127.0.0.1:8545")
    throw Error("Local fork only");
  const provider = new ethers.JsonRpcProvider(health.rpcUrl, undefined, {
    cacheTimeout: -1,
  });
  if ((await provider.getNetwork()).chainId !== 31337n)
    throw Error("Network mismatch");
  return provider.getSigner(index);
}

export interface HealthInfo {
  deployedAt?: string;
  ok: boolean;
  network: string;
  chainId: number;
  rpcUrl: string;
  deployBlock: number;
  presetId: string;
  relayerAddress: string;
  pcsRouter: string;
  blockNumber: number;
  blockTimestamp: number;
  addresses: {
    registry: string;
    core: string;
    tools: string;
    feeRouter: string;
    wrappedNative: string;
    router: string;
    zkVerifier: string;
    validator: string;
    curveImpl: string;
    tradeImpl: string;
    customDataImpl: string;
  };
}

export interface TokenItem {
  volume24h?: number | null;
  change24h?: number | null;
  priceHistory?: number[];
  launchTimestamp?: number;
  poolTokens?: string;
  poolQuote?: string;
  poolPrice?: number | null;
  address: string;
  name: string;
  symbol: string;
  creator: string;
  presetId: string;
  quoteAsset: string;
  quoteSymbol: string;
  isNativeBnb: boolean;
  maxSupply: string;
  saleAmount: string;
  raiseAmount: string;
  remainingForSale: string;
  totalRaised: string;
  initialPrice: string;
  lastPrice: string;
  endPrice: string;
  sealedSupplyCap: string;
  vaultPhase: number;
  vault: string;
  curveModule: string;
  tradeModule: string;
  migrateModule: string;
  customData: string;
  tokenMetaUri: string;
  pcsPair: string | null;
  migrationTxHash: string | null;
  metadata: {
    name?: string;
    symbol?: string;
    description?: string;
    image?: string;
    cover?: string;
    createdAt?: string;
    website?: string;
    twitter?: string;
    telegram?: string;
  } | null;
  privacy: {
    commitEnd: number;
    revealEnd: number;
    zkMerkleRoot: string;
    zkEnabled: boolean;
    maxPerParticipant: string;
    authorizedRouter: string;
    zkVerifier: string;
    totalSealedSold: string;
    revealCount: number;
    openTradeCount: number;
    migrated: boolean;
    lifecyclePhase: number; // 0 Commit, 1 Reveal, 2 Open, 3 Graduated
  } | null;
  commitCount: number;
  blockNumber: number;
}

export interface ActivityItem {
  id: string;
  kind: "commit" | "reveal" | "buy" | "sell" | "stealth_exit" | "refund";
  actor: string;
  amountPrimary: string;
  amountSecondary: string;
  txHash: string;
  blockNumber: number;
  logIndex: number;
}

export type Candle = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};
export interface TokenDetailResponse {
  candles?: Candle[];
  token: TokenItem;
  blockTimestamp: number;
  activity: ActivityItem[];
  commits: Array<{
    id: string;
    commitId: string;
    commitHash: string;
    bucketAmount: string;
    txHash: string;
    blockNumber: number;
  }>;
  reveals: Array<{
    id: string;
    commitId: string;
    stealthRecipient: string;
    quoteSpent: string;
    tokensBought: string;
    quoteRefunded: string;
    txHash: string;
  }>;
  refunds: Array<{
    id: string;
    commitId: string;
    committer: string;
    refundedAmount: string;
    penaltyAmount: string;
    txHash: string;
  }>;
  stealthExits: Array<{
    id: string;
    stealthOwner: string;
    payoutRecipient: string;
    tokenAmount: string;
    bnbOut: string;
    relayerFee: string;
    withdrewRawTokens: boolean;
    txHash: string;
  }>;
  trades: Array<{
    id: string;
    trader: string;
    isBuy: boolean;
    tokenAmount: string;
    quoteAmount: string;
    lastPrice: string;
    totalRaised: string;
    txHash: string;
  }>;
  stealthAnnouncements: Array<{
    id: string;
    stealthRecipient: string;
    ephemeralPubKey: string;
    viewTag: string;
    tokenAmount: string;
    txHash: string;
  }>;
}

// P0-5 Fix: Multi-receipt storage keyed by commitId (never overwrites!)
export interface LocalReceipt {
  // Private, kept with the receipt. Never spread a receipt into an API call.
  witness?: OrderWitness;
  tokenAddress: string;
  tokenSymbol: string;
  commitId: string;
  commitHash: string;
  committer: string;
  bucketBnb: string;
  actualSpendBnb: string;
  minTokensOutWei: string;
  salt: string;
  stealthAddress: string;
  stealthPrivateKey: string;
  ephemeralPubKey: string;
  viewTag: string;
  revealed: boolean;
  refunded?: boolean;
  createdAt: number;
}

// P0-2 & P0-3 Fix: Persistent Stealth Vault Position registry (never discards stealthPrivateKey!)
export interface StealthPosition {
  owner?: string;
  id: string;
  tokenAddress: string;
  tokenSymbol: string;
  stealthAddress: string;
  stealthPrivateKey: string;
  ephemeralPubKey: string;
  viewTag: string;
  source: "reveal" | "stealth_buy";
  createdAt: number;
}

// P0-1 Fix: Local-only ZK Identity Pass (secret NEVER leaves browser!)
export interface ZkIdentityPass {
  secretDec: string;
  commitmentDec: string;
  label: string;
  createdAt: number;
}

const RECEIPTS_KEY = vaultKeys.orders;
const STEALTH_KEY = vaultKeys.positions;
const ZK_PASS_KEY = vaultKeys.identity;

export function loadAllReceipts(): LocalReceipt[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = JSON.parse(localStorage.getItem(RECEIPTS_KEY) || "[]");
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

export function upsertReceipt(rec: LocalReceipt): LocalReceipt[] {
  if (typeof window === "undefined") return [];
  const list = loadAllReceipts();
  const idx = list.findIndex(
    (x) =>
      x.commitId.toLowerCase() === rec.commitId.toLowerCase() ||
      (x.commitId === x.commitHash && x.commitHash === rec.commitHash),
  );
  if (idx >= 0) list[idx] = rec;
  else list.unshift(rec);
  localStorage.setItem(RECEIPTS_KEY, JSON.stringify(list));
  return list;
}

export function loadAllStealthPositions(): StealthPosition[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = JSON.parse(localStorage.getItem(STEALTH_KEY) || "[]");
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

export function upsertStealthPosition(pos: StealthPosition): StealthPosition[] {
  if (typeof window === "undefined") return [];
  const list = loadAllStealthPositions();
  const idx = list.findIndex(
    (x) =>
      x.tokenAddress.toLowerCase() === pos.tokenAddress.toLowerCase() &&
      x.stealthAddress.toLowerCase() === pos.stealthAddress.toLowerCase(),
  );
  if (idx >= 0) list[idx] = pos;
  else list.unshift(pos);
  localStorage.setItem(STEALTH_KEY, JSON.stringify(list));
  return list;
}

export function loadZkPass(): ZkIdentityPass | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(ZK_PASS_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveZkPass(pass: ZkIdentityPass) {
  if (typeof window === "undefined") return;
  localStorage.setItem(ZK_PASS_KEY, JSON.stringify(pass));
}

// Client-side Poseidon helper (lazy-loaded once in browser)
let _poseidonCache: Promise<any> | null = null;
export function getBrowserPoseidon() {
  if (!_poseidonCache) {
    _poseidonCache = import("circomlibjs" as any).then((m) =>
      m.buildPoseidon(),
    );
  }
  return _poseidonCache;
}

export async function createRandomZkPass(
  label = "Local Random ZK Pass",
): Promise<ZkIdentityPass> {
  const bytes = ethers.randomBytes(31); // 248-bit secret safely inside BN254 field
  const secret = BigInt(ethers.hexlify(bytes));
  const poseidon = await getBrowserPoseidon();
  const commitment = poseidon.F.toObject(poseidon([secret]));
  const pass: ZkIdentityPass = {
    secretDec: secret.toString(),
    commitmentDec: commitment.toString(),
    label,
    createdAt: Date.now(),
  };
  saveZkPass(pass);
  return pass;
}

export async function deriveZkPassFromSignature(
  signer: ethers.Signer,
): Promise<ZkIdentityPass> {
  const addr = await signer.getAddress();
  const sig = await signer.signMessage(
    "0xFour ZK Identity v1\n\nSign this off-chain message to derive your private Poseidon ZK Identity secret. Your wallet will NOT send an on-chain transaction.",
  );
  const secret = BigInt(ethers.keccak256(sig)) % (1n << 248n);
  const poseidon = await getBrowserPoseidon();
  const commitment = poseidon.F.toObject(poseidon([secret]));
  const pass: ZkIdentityPass = {
    secretDec: secret.toString(),
    commitmentDec: commitment.toString(),
    label: `Derived (${shortAddr(addr)})`,
    createdAt: Date.now(),
  };
  saveZkPass(pass);
  return pass;
}

// Build local Depth-12 Poseidon Merkle inclusion proof strictly in browser (server never sees which leaf!)
export async function computeLocalMerklePath(
  leavesStr: string[],
  leafIndex: number,
) {
  const LEVELS = 12;
  const poseidon = await getBrowserPoseidon();
  const F = poseidon.F;
  const H2 = (a: bigint, b: bigint): bigint => F.toObject(poseidon([a, b]));
  const zeros: bigint[] = [0n];
  for (let i = 0; i < LEVELS; i++) zeros.push(H2(zeros[i], zeros[i]));

  const layers: bigint[][] = [leavesStr.map((s) => BigInt(s))];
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

  const pathElements: string[] = [];
  const pathIndices: number[] = [];
  let idx = leafIndex;
  for (let lvl = 0; lvl < LEVELS; lvl++) {
    const isRight = idx % 2;
    const sibIdx = isRight ? idx - 1 : idx + 1;
    const sib =
      layers[lvl][sibIdx] !== undefined ? layers[lvl][sibIdx] : zeros[lvl];
    pathElements.push(sib.toString());
    pathIndices.push(isRight);
    idx = Math.floor(idx / 2);
  }

  return {
    rootDec: layers[LEVELS][0].toString(),
    pathElements,
    pathIndices,
  };
}

export async function poseidonDecimal(...values: bigint[]) {
  const poseidon = await getBrowserPoseidon();
  return poseidon.F.toObject(poseidon(values)).toString();
}

// Verify the supplied public snapshot against the project's on-chain root
// before asking for a deposit. Keep the branch only, not the whole list.
export async function prepareWitness(
  pass: ZkIdentityPass,
  leaves: string[],
  root: string,
): Promise<OrderWitness> {
  if (
    !Array.isArray(leaves) ||
    !leaves.length ||
    leaves.length > 4096 ||
    leaves.some(
      (x) =>
        typeof x !== "string" ||
        !/^\d{1,77}$/.test(x) ||
        BigInt(x) <= 0n ||
        BigInt(x) >= fieldModulus,
    )
  )
    throw Error("Invalid allowlist");
  const index = leaves.indexOf(pass.commitmentDec);
  if (index < 0) throw Error("Not eligible");
  const path = await computeLocalMerklePath(leaves, index);
  const witness = { ...path, secretDec: pass.secretDec };
  await validateWitness(witness, poseidonDecimal, root);
  return witness;
}

export async function generateBrowserGroth16Proof(params: {
  witness: OrderWitness;
  root: string;
  tokenAddress: string;
  stealthRecipient: string;
}) {
  await validateWitness(params.witness, poseidonDecimal, params.root);
  const { rootDec, pathElements, pathIndices, secretDec } = params.witness;
  const poseidon = await getBrowserPoseidon();
  const secret = BigInt(secretDec);
  const nullifier = poseidon.F.toObject(
    poseidon([secret, BigInt(params.tokenAddress)]),
  );

  const snarkjs = await import("snarkjs");
  const { proof, publicSignals } = await snarkjs.groth16.fullProve(
    {
      merkleRoot: rootDec,
      tokenAddress: BigInt(params.tokenAddress).toString(),
      nullifierHash: nullifier.toString(),
      recipientBinding: BigInt(params.stealthRecipient).toString(),
      identitySecret: secretDec,
      pathElements,
      pathIndices,
    },
    `${API_BASE}/zk/eligibility.wasm`,
    `${API_BASE}/zk/eligibility_final.zkey`,
  );

  const cdStr = await snarkjs.groth16.exportSolidityCallData(
    proof,
    publicSignals,
  );
  const [pA, pB, pC] = JSON.parse(`[${cdStr}]`);
  return {
    nullifierHash: "0x" + nullifier.toString(16).padStart(64, "0"),
    pA,
    pB,
    pC,
  };
}

// Sign EIP-712 StealthExitOrder with 0-BNB stealthPrivateKey (never touches Main Wallet!)
export async function signStealthExitOrder(params: {
  chainId: number;
  routerAddress: string;
  stealthPrivateKey: string;
  order: {
    token: string;
    stealthOwner: string;
    amount: string;
    minBnbOut: string;
    payoutRecipient: string;
    relayerFeeBps: number;
    nonce: string;
    deadline: string;
    withdrawRawTokens: boolean;
  };
}) {
  const stealthWallet = new ethers.Wallet(params.stealthPrivateKey);
  const domain = {
    name: "ZeroXFourRouter",
    version: "1",
    chainId: BigInt(params.chainId),
    verifyingContract: params.routerAddress,
  };
  const types = {
    StealthExitOrder: [
      { name: "token", type: "address" },
      { name: "stealthOwner", type: "address" },
      { name: "amount", type: "uint256" },
      { name: "minBnbOut", type: "uint256" },
      { name: "payoutRecipient", type: "address" },
      { name: "relayerFeeBps", type: "uint16" },
      { name: "nonce", type: "uint256" },
      { name: "deadline", type: "uint256" },
      { name: "withdrawRawTokens", type: "bool" },
    ],
  };
  return stealthWallet.signTypedData(domain, types, {
    ...params.order,
    amount: BigInt(params.order.amount),
    minBnbOut: BigInt(params.order.minBnbOut),
    nonce: BigInt(params.order.nonce),
    deadline: BigInt(params.order.deadline),
  });
}

// Generate fresh ERC-5564 style one-time stealth keypair locally in browser
export function generateStealthDestination() {
  const wallet = ethers.Wallet.createRandom();
  const ephemeral = ethers.Wallet.createRandom();
  const pubBytes = ethers.getBytes(ephemeral.signingKey.compressedPublicKey);
  const viewTag = "0x" + pubBytes[1].toString(16).padStart(2, "0");
  return {
    stealthAddress: wallet.address,
    stealthPrivateKey: wallet.privateKey,
    ephemeralPubKey: ephemeral.signingKey.compressedPublicKey,
    viewTag,
  };
}

export async function apiGet<T>(
  path: string,
  signal?: AbortSignal,
): Promise<T> {
  const r = await fetch(`${API_BASE}${path}`, { cache: "no-store", signal });
  if (!r.ok) {
    const err = await r.json().catch(() => ({ error: r.statusText }));
    throw new Error(err.error || `HTTP ${r.status}`);
  }
  return r.json();
}

export async function apiPost<T>(
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const r = await fetch(`${API_BASE}${path}`, {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    const err = await r.json().catch(() => ({ error: r.statusText }));
    throw new Error(err.error || `HTTP ${r.status}`);
  }
  return r.json();
}

export async function uploadLogoFile(
  file: File,
): Promise<{ url: string; filename: string }> {
  const fd = new FormData();
  fd.append("file", file);
  const r = await fetch(`${API_BASE}/api/upload`, { method: "POST", body: fd });
  if (!r.ok) {
    const err = await r.json().catch(() => ({ error: r.statusText }));
    throw new Error(err.error || `Upload failed (${r.status})`);
  }
  return r.json();
}

export function shortAddr(a: string) {
  if (!a || a.length < 12) return a;
  return `${a.slice(0, 6)}...${a.slice(-4)}`;
}

// P2-4 Fix: Significant-digit price formatter that never truncates small prices to "0.000000"
export function fmtPrice(val: number | string): string {
  const n = typeof val === "string" ? parseFloat(val) : val;
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n >= 1) return n.toFixed(4);
  if (n >= 0.001) return n.toFixed(6);
  if (n >= 0.0000001) return n.toFixed(8).replace(/0+$/, "");
  return n.toExponential(3);
}

export function fmtCompactNum(val: number | string, maxFrac = 2): string {
  const n = typeof val === "string" ? parseFloat(val) : val;
  if (!Number.isFinite(n)) return "0";
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(2)}K`;
  return n.toLocaleString(undefined, { maximumFractionDigits: maxFrac });
}

export function fmtCountdown(targetUnix: number, nowUnix: number): string {
  const diff = Math.max(0, Math.floor(targetUnix - nowUnix));
  const h = Math.floor(diff / 3600);
  const m = Math.floor((diff % 3600) / 60);
  const s = diff % 60;
  const pad = (x: number) => String(x).padStart(2, "0");
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function friendlyError(err: any): string {
  const msg = String(
    err?.shortMessage || err?.reason || err?.message || "Transaction failed",
  );
  if (msg.includes("0x4Router: reveal window closed"))
    return "Reveal window has closed. Check your refund and late fee in Portfolio.";
  if (msg.includes("0x4Router: commit closed"))
    return "Commit window has closed for this token.";
  if (msg.includes("0x4Router: non-standard bucket"))
    return "Use a standardized BNB bucket (0.01 / 0.05 / 0.1 / 0.5 / 1.0 / 2.0 BNB).";
  if (msg.includes("0x4Router: hash mismatch"))
    return "Commitment preimage mismatch — check your saved receipt.";
  if (msg.includes("0x4Router: invalid signature"))
    return "Invalid EIP-712 stealth key signature.";
  if (msg.includes("0x4Router: insufficient stealth balance"))
    return "Insufficient Stealth Vault balance.";
  if (msg.includes("CoreErrTradeRejected"))
    return "Trade blocked by 0xFour privacy guard (check active phase, ZK proof, or participant cap).";
  if (msg.includes("CoreErrBadPhase"))
    return "Token has graduated to PancakeSwap V2 — trade via PCS V2.";
  if (msg.includes("user rejected")) return "Signature cancelled by user.";
  return msg.length > 140 ? msg.slice(0, 140) + "…" : msg;
}
