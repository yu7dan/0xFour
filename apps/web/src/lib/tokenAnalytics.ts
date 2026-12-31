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

export interface QuotePrice {
  bnb: bigint;
  tokens: bigint;
}

export interface PriceImpact {
  reference: QuotePrice;
  pct: number;
  level: "normal" | "caution" | "high";
  label: string;
}

// Compare same-side quotes with identical fee treatment. Keep raw units until
// after the thresholds so a one-wei difference at 10% is significant.
export function computePriceImpact(
  buy: boolean,
  execution: QuotePrice,
  reference: QuotePrice,
): PriceImpact | null {
  if (
    reference.bnb <= 0n ||
    reference.tokens <= 0n ||
    reference.bnb >= execution.bnb ||
    reference.tokens >= execution.tokens
  ) return null;
  const actual = execution.bnb * reference.tokens;
  const baseline = reference.bnb * execution.tokens;
  const adverse = buy ? actual - baseline : baseline - actual;
  const scaled = adverse > 0n ? adverse * 100n : 0n;
  const pct = Number(scaled) / Number(baseline);
  const level = scaled >= baseline * 10n ? "high" : scaled >= baseline * 3n ? "caution" : "normal";
  const label = pct < 0.01 ? "< 0.01%" : pct.toFixed(level === "high" ? 1 : 2) + "%";
  return { reference, pct, level, label };
}

export const quoteLifetimeMs = 30000;

export function quoteCountdown(created: number, now: number, ttlMs = quoteLifetimeMs) {
  const remainingMs = now < created ? 0 : Math.max(0, created + ttlMs - now);
  return {
    remainingSec: Math.ceil(remainingMs / 1000),
    progress: Math.max(0, Math.min(1, remainingMs / ttlMs)),
    expired: remainingMs <= 0,
  };
}

export type MarketSourceFilter = "all" | "Classic" | "OpenFour";
export type MarketStageFilter = "all" | "curve" | "graduated";
export type MarketSortKey = "volume" | "new" | "trades" | "progress";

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
      return true;
    })
    .sort((a, b) => {
      if (opts.sort === "new") return b.block - a.block;
      if (opts.sort === "progress") {
        // Completed launches no longer compete for positions on the curve.
        return Number(a.graduated) - Number(b.graduated) ||
          listingProgressPct(b) - listingProgressPct(a) || b.block - a.block;
      }
      if (opts.sort === "trades") return b.trades - a.trades || b.block - a.block;
      return Number(b.volume) - Number(a.volume) || b.block - a.block;
    });
}
