import type { Address } from "viem";

export const API_BASE = (import.meta.env.VITE_API_BASE ?? "").replace(/\/+$/, "");

export interface ServiceHealth {
  ok: boolean;
  publicBase?: string;
  chainId?: number;
  network?: string;
  deployBlock?: string;
  presetId?: string;
  relayerAddress?: string;
  keeperAddress?: string;
  issuerAddress?: string;
  indexedBlock?: number;
  issuerEnabled?: boolean;
  addresses?: {
    registry?: string;
    core?: string;
    tools?: string;
    pool?: string;
    wrappedNative?: string;
    pcsFactory?: string;
    pcsRouter?: string;
  };
  queues?: {
    relayer: { queued: number; inFlight: number; confirmed: number; failed: number };
    keeper: { queued: number; inFlight: number; confirmed: number; failed: number };
  };
}

export interface TokenMetadata {
  name: string;
  symbol: string;
  description: string;
  image: string;
  links?: {
    website?: string;
    twitter?: string;
    telegram?: string;
  };
  updated_at?: string;
}

export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface TradeRow {
  txHash: string;
  blockNumber: number;
  logIndex: number;
  timestamp: number;
  venue: "curve" | "pcs";
  isBuy: boolean;
  trader: string;
  tokenAmount: string;
  quoteAmount: string;
  price: number;
}

export interface LaunchSnapshot {
  status: "Open" | "Full" | "AwaitingSettlement" | "Settling" | "Settled" | "Cancelled" | "Upcoming";
  rawStatus: number;
  denominationWei: string;
  denominationBnb: string;
  capWei: string;
  capBnb: string;
  participantCount: number;
  maxParticipants: number;
  minParticipants: number;
  startTime: number;
  endTime: number;
  deadline: number;
  totalDepositedWei: string;
  netSpentWei: string;
  tokensAcquiredWei: string;
  tokenPerTicketWei: string;
  refundPerTicketWei: string;
  claimedTokensWei: string;
  unclaimedTokensWei: string;
  paidRefundsWei: string;
  dueRefundsWei: string;
  settledBlock: number;
  finalRoot: string;
}

export interface TokenItem {
  address: Address;
  name: string;
  symbol: string;
  creator: Address;
  presetId: string;
  quoteAsset: Address;
  quoteSymbol: string;
  isNativeBnb: boolean;
  maxSupply: string;
  saleAmount: string;
  raiseAmount: string;
  remainingForSale: string;
  totalRaised: string;
  initialPrice: string;
  lastPrice: string;
  vault: Address;
  customData: Address;
  tokenMetaUri: string;
  blockNumber: number;
  launchTimestamp: number;
  metadata?: TokenMetadata | null;
  vaultPhase: string;
  graduated: boolean;
  pairAddress?: Address | null;
  poolPrice?: number | null;
  poolTokens?: string | null;
  poolQuote?: string | null;
  volume24h?: number | null;
  change24h?: number | null;
  priceHistory?: number[];
  launch: LaunchSnapshot;
}

export interface TokenListResponse {
  tokens: TokenItem[];
  updatedAt: number;
  indexedBlock: number;
  headBlock: number;
  gaps: { from: number; to: number }[];
}

export interface TokenDetailResponse {
  token: TokenItem;
  candles: Candle[];
  trades: TradeRow[];
  updatedAt: number;
  indexedBlock: number;
  headBlock: number;
  headTimestamp?: number;
  gaps: { from: number; to: number }[];
}

export async function apiGet<T>(path: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, signal ? { signal } : undefined);
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
    throw new Error((err as { error?: string }).error || `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export async function apiPost<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
    throw new Error((err as { error?: string }).error || `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export async function uploadLogoFile(file: File): Promise<{
  url: string;
  filename: string;
  sha256: string;
  width: number;
  height: number;
  mime: string;
}> {
  const fd = new FormData();
  fd.append("file", file);
  const res = await fetch(`${API_BASE}/api/upload`, {
    method: "POST",
    body: fd,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
    throw new Error((err as { error?: string }).error || `HTTP ${res.status}`);
  }
  return res.json();
}

export function shortAddr(addr: string): string {
  if (!addr || addr.length < 12) return addr || "";
  return `${addr.slice(0, 6)}...${addr.slice(-4)}`;
}

export function fmtCompactNum(n: number, digits = 2): string {
  if (!Number.isFinite(n)) return "—";
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${(n / 1e9).toFixed(digits)}B`;
  if (abs >= 1e6) return `${(n / 1e6).toFixed(digits)}M`;
  if (abs >= 1e3) return `${(n / 1e3).toFixed(digits)}K`;
  if (abs === 0) return "0";
  if (abs < 0.0001) return n.toExponential(2);
  return Number(n.toFixed(digits)).toString();
}

export function fmtPrice(v: number | string | null | undefined): string {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return "—";
  if (n >= 1) return n.toFixed(4);
  if (n >= 0.001) return n.toFixed(6);
  const fixed = n.toFixed(12).replace(/0+$/, "");
  const m = fixed.match(/^0\.(0+)(\d+)$/);
  if (m && m[1]!.length >= 4) {
    return `0.0{${m[1]!.length}}${m[2]!.slice(0, 4)}`;
  }
  return fixed;
}

export function fmtCountdown(sec: number, zh: boolean): string {
  if (sec <= 0) return zh ? "已截止" : "Ended";
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  if (d > 0) return zh ? `${d}天 ${h}小时` : `${d}d ${h}h`;
  if (h > 0) return zh ? `${h}时 ${m}分` : `${h}h ${m}m`;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function explorerTx(tx: string, chainId = 97): string {
  return chainId === 56 ? `https://bscscan.com/tx/${tx}` : `https://testnet.bscscan.com/tx/${tx}`;
}

export function explorerAddr(addr: string, chainId = 97): string {
  return chainId === 56 ? `https://bscscan.com/address/${addr}` : `https://testnet.bscscan.com/address/${addr}`;
}
