import { getAddress, isAddress, type Address, type Hash } from "viem";
import type { Candle } from "./marketApi.js";
import type { SocialProfile } from "./social.ts";

export type Venue = "Classic" | "OpenFour" | "PCS V2" | "Unavailable";
export interface Listing extends SocialProfile {
  address: Address;
  name: string;
  symbol: string;
  source: "Classic" | "OpenFour";
  presetId?: string;
  graduated: boolean;
  raised: string;
  target: string;
  price: string | null;
  trades: number;
  volume: string;
  block: number;
  created: boolean;
  trend: number[];
  image?: string;
  launchTx?: Hash;
  launchedAt?: number;
  observedAt?: number;
  creator?: Address;
  description?: string;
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
  tape?: (Trade & { address: Address })[];
  partial?: boolean;
  stale?: boolean;
}
export interface TokenMechanics {
  venueContract: Address;
  remainingToGraduate: string;
  buyTax: number | null;
  sellTax: number | null;
  creatorIncentives?: boolean | null;
  buyCount: number;
  sellCount: number;
  buyVolume: string;
  sellVolume: string;
  netFlow: string;
}
export interface TradePage {
  history: Trade[];
  before: number;
  gap: boolean;
  hasOlder: boolean;
}
export interface Detail extends Omit<Snapshot, "listings" | "tape"> {
  hasOlder?: boolean;
  listing: Listing;
  venue: Venue;
  pair?: Address;
  history: Trade[];
  mechanics?: TokenMechanics;
}

export function tradingRules({ listing, mechanics }: Pick<Detail, "listing" | "mechanics">) {
  if (listing.source === "OpenFour") {
    if (!listing.presetId) return "OpenFour 模板未知";
    if (mechanics?.creatorIncentives) return "创作者激励模板（毕业后生效）";
    return `模板 ${listing.presetId} · ${mechanics?.creatorIncentives == null ? "读取失败" : "规则未核实"}`;
  }
  const rate = (tax?: number | null) => (tax == null ? "未知" : `${tax}%`);
  return `项目税 买 ${rate(mechanics?.buyTax)} / 卖 ${rate(mechanics?.sellTax)}`;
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

export type EmptySearchState = {
  kind: "read_error" | "address_outside_sample" | "sample_miss" | "empty";
  message: string;
  address?: Address;
};

export function emptySearchState(
  query: string,
  hasError: boolean,
  favourites: boolean,
): EmptySearchState {
  const trimmed = query.trim();
  if (hasError) {
    return {
      kind: "read_error",
      message: "暂时读不到行情数据，请重试；若已有完整合约地址，仍可直接查询链上详情。",
      ...(isAddress(trimmed) ? { address: getAddress(trimmed) } : {}),
    };
  }
  if (trimmed && isAddress(trimmed)) {
    return {
      kind: "address_outside_sample",
      address: getAddress(trimmed),
      message: "当前列表未收录此合约，可按地址直接查链上详情。",
    };
  }
  if (trimmed) {
    return {
      kind: "sample_miss",
      message: "当前列表未找到匹配项，可粘贴完整合约地址查询。",
    };
  }
  return {
    kind: "empty",
    message: favourites
      ? "点击代币旁的星标，关注的代币会出现在这里。"
      : "暂无符合条件的 0xcat 发行。",
  };
}
