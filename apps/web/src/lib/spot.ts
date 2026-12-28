import type { Address, Hash } from "viem";
import type { Candle } from "./marketApi.js";

export type Venue = "Classic" | "OpenFour" | "PCS V2" | "Unavailable";
export interface Listing {
  address: Address;
  name: string;
  symbol: string;
  source: "Classic" | "OpenFour";
  graduated: boolean;
  raised: string;
  target: string;
  price: string | null;
  trades: number;
  volume: string;
  block: number;
  created: boolean;
  trend: number[];
}
export interface Trade {
  tx: Hash;
  index: number;
  block: number;
  time: number;
  buy: boolean;
  price: string;
  amount: string;
  bnb: string;
}
export interface Snapshot {
  from: number;
  to: number;
  timestamp: number;
  listings: Listing[];
}
export interface Detail extends Omit<Snapshot, "listings"> {
  listing: Listing;
  venue: Venue;
  pair?: Address;
  history: Trade[];
}
export interface Estimate {
  venue: Venue;
  block: number;
  timestamp: number;
  output: string;
  input: string;
  fee?: string;
  tax?: number;
}

export function toCandles(history: Trade[]): Candle[] {
  const candles: Candle[] = [];
  for (const trade of [...history].sort((a, b) => a.block - b.block || a.index - b.index)) {
    const time = trade.time;
    const p = Number(trade.price);
    if (!time || !(p > 0)) continue;
    const last = candles.at(-1);
    if (last?.time === time) {
      last.high = Math.max(p, last.high);
      last.low = Math.min(p, last.low);
      last.close = p;
      last.volume += Number(trade.bnb);
    } else {
      candles.push({ time, open: p, high: p, low: p, close: p, volume: Number(trade.bnb) });
    }
  }
  return candles;
}

export function validAmount(input: string): boolean {
  return /^(?:0|[1-9]\d{0,19})(?:\.\d{1,18})?$/.test(input) && Number(input) > 0;
}

// Display-only observations, never used to select a contract or build an order.
export interface DexListing extends Listing {
  pairId: string;
  usd: number;
  volume24: number | null;
  change24: number | null;
  cap: number | null;
  liquidity: number | null;
  image?: string;
}
export interface DexBoard {
  fetched: number;
  listings: DexListing[];
  partial: boolean;
}
