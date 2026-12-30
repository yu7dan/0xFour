// Pure deterministic market, trade-flow, price-impact and quote-freshness analytics.
import type { Address } from "viem";
import type { Listing, Trade } from "./spot.ts";

export interface TradeFlowSummary {
  totalTrades: number;
  buyCount: number;
  sellCount: number;
  buyRatioPct: number;
  buyVolumeBnb: number;
  sellVolumeBnb: number;
  netFlowBnb: number;
  largestTradeBnb: number;
}

export function computeTradeFlow(trades: Trade[]): TradeFlowSummary {
  let buyCount = 0,
    sellCount = 0,
    buyVolumeBnb = 0,
    sellVolumeBnb = 0,
    largestTradeBnb = 0;

  for (const t of trades) {
    const bnb = Number(t.bnb);
    if (!Number.isFinite(bnb) || bnb < 0) continue;
    if (bnb > largestTradeBnb) largestTradeBnb = bnb;
    if (t.buy) {
      buyCount++;
      buyVolumeBnb += bnb;
    } else {
      sellCount++;
      sellVolumeBnb += bnb;
    }
  }
  const totalVolume = buyVolumeBnb + sellVolumeBnb;
  const totalTrades = buyCount + sellCount;
  const buyRatioPct =
    totalVolume > 0
      ? Math.round((buyVolumeBnb / totalVolume) * 100)
      : totalTrades > 0
        ? Math.round((buyCount / totalTrades) * 100)
        : 50;

  return {
    totalTrades,
    buyCount,
    sellCount,
    buyRatioPct,
    buyVolumeBnb,
    sellVolumeBnb,
    netFlowBnb: buyVolumeBnb - sellVolumeBnb,
    largestTradeBnb,
  };
}

export interface PriceImpact {
  pct: number;
  level: "normal" | "caution" | "high";
  label: string;
}

// Compares effective execution price against observed spot price, adjusting for
// disclosed project tax so tax rates are not misreported as liquidity price impact.
export function computePriceImpact(params: {
  spotPriceBnb?: string | null;
  bnbAmount: number;
  tokenAmount: number;
  buy: boolean;
  taxPct?: number;
}): PriceImpact | null {
  const spot = Number(params.spotPriceBnb);
  if (
    !Number.isFinite(spot) ||
    spot <= 0 ||
    !Number.isFinite(params.bnbAmount) ||
    params.bnbAmount <= 0 ||
    !Number.isFinite(params.tokenAmount) ||
    params.tokenAmount <= 0
  ) {
    return null;
  }
  const taxFactor = params.taxPct && params.taxPct > 0 && params.taxPct < 100 ? 1 - params.taxPct / 100 : 1;
  const execPrice = params.bnbAmount / params.tokenAmount;
  const rawDiff = params.buy
    ? (execPrice * taxFactor - spot) / spot
    : (spot - execPrice / taxFactor) / spot;
  const pct = Math.max(0, rawDiff * 100);
  if (!Number.isFinite(pct)) return null;
  const level: PriceImpact["level"] = pct >= 10 ? "high" : pct >= 3 ? "caution" : "normal";
  const label = pct < 0.01 ? "< 0.01%" : pct.toFixed(pct >= 10 ? 1 : 2) + "%";
  return { pct, level, label };
}

export function quoteCountdown(created: number, now: number, ttlMs = 30000) {
  const remainingMs = Math.max(0, created + ttlMs - now);
  return {
    remainingSec: Math.ceil(remainingMs / 1000),
    progress: Math.max(0, Math.min(1, remainingMs / ttlMs)),
    expired: remainingMs <= 0,
  };
}

export type MarketSourceFilter = "all" | "Classic" | "OpenFour";
export type MarketStageFilter = "all" | "curve" | "graduated";
export type MarketSortKey = "volume" | "new" | "trades" | "progress" | "dex";

export function listingProgressPct(row: Pick<Listing, "graduated" | "raised" | "target">): number {
  if (row.graduated) return 100;
  const target = Number(row.target);
  const raised = Number(row.raised);
  if (!Number.isFinite(target) || target <= 0 || !Number.isFinite(raised) || raised <= 0) return 0;
  return Math.min(100, (raised / target) * 100);
}

export function filterAndSortListings(
  listings: Listing[],
  opts: {
    query: string;
    favourites: boolean;
    stars: Address[];
    source: MarketSourceFilter;
    stage: MarketStageFilter;
    sort: MarketSortKey;
  },
): Listing[] {
  const filter = opts.query.trim().toLowerCase();
  return listings
    .filter((row) => {
      if (filter && ![row.name, row.symbol, row.address].some((v) => v.toLowerCase().includes(filter))) {
        return false;
      }
      if (opts.favourites) return opts.stars.includes(row.address);
      if (opts.source !== "all" && row.source !== opts.source) return false;
      if (opts.stage === "curve" && row.graduated) return false;
      if (opts.stage === "graduated" && !row.graduated) return false;
      if (opts.sort === "new" && !row.created) return false;
      return true;
    })
    .sort((a, b) => {
      if (opts.sort === "dex") return 0;
      if (opts.sort === "new") return b.block - a.block;
      if (opts.sort === "progress") return listingProgressPct(b) - listingProgressPct(a);
      if (opts.sort === "trades") return b.trades - a.trades;
      return Number(b.volume) - Number(a.volume);
    });
}
