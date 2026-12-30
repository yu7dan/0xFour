import { describe, expect, it } from "vitest";
import type { Address, Hash } from "viem";
import {
  computePriceImpact,
  computeTradeFlow,
  filterAndSortListings,
  listingProgressPct,
  quoteCountdown,
} from "../src/lib/tokenAnalytics.ts";
import type { Listing, Trade } from "../src/lib/spot.ts";

const makeTrade = (buy: boolean, bnb: string, idx: number): Trade => ({
  tx: ("0x" + String(idx).padStart(64, "0")) as Hash,
  index: idx,
  block: 100 + idx,
  time: 1_798_600_000 + idx,
  buy,
  price: "0.00001",
  amount: "100",
  bnb,
});

const sampleListings: Listing[] = [
  {
    address: "0x1111111111111111111111111111111111111111" as Address,
    name: "Alpha Classic",
    symbol: "ALPC",
    source: "Classic",
    graduated: false,
    raised: "9",
    target: "18",
    price: "0.00001",
    trades: 20,
    volume: "5",
    block: 1000,
    created: true,
    trend: [1, 2],
  },
  {
    address: "0x2222222222222222222222222222222222222222" as Address,
    name: "Beta Open",
    symbol: "BTOP",
    source: "OpenFour",
    graduated: false,
    raised: "15",
    target: "17",
    price: "0.00002",
    trades: 45,
    volume: "2",
    block: 1020,
    created: false,
    trend: [2, 3],
  },
  {
    address: "0x3333333333333333333333333333333333333333" as Address,
    name: "Gamma Grad",
    symbol: "GMG",
    source: "Classic",
    graduated: true,
    raised: "18",
    target: "18",
    price: "0.00003",
    trades: 10,
    volume: "8",
    block: 990,
    created: false,
    trend: [3, 2],
  },
];

describe("token analytics (flow, price impact, countdown, filtering)", () => {
  it("computes buy/sell pressure, net flow and largest trade", () => {
    expect(computeTradeFlow([])).toMatchObject({ totalTrades: 0, buyRatioPct: 50, netFlowBnb: 0 });
    const flow = computeTradeFlow([
      makeTrade(true, "0.6", 1),
      makeTrade(true, "0.2", 2),
      makeTrade(false, "0.2", 3),
    ]);
    expect(flow.buyCount).toBe(2);
    expect(flow.sellCount).toBe(1);
    expect(flow.buyRatioPct).toBe(80);
    expect(flow.netFlowBnb).toBeCloseTo(0.6, 8);
    expect(flow.largestTradeBnb).toBe(0.6);
  });

  it("classifies execution price impact cleanly without double-counting disclosed project tax", () => {
    expect(computePriceImpact({ spotPriceBnb: null, bnbAmount: 1, tokenAmount: 100, buy: true })).toBeNull();

    // Spot = 0.001 BNB/token. Buy 1 BNB -> 995 tokens (exec ~0.001005 -> ~0.5% impact)
    const normal = computePriceImpact({ spotPriceBnb: "0.001", bnbAmount: 1, tokenAmount: 995, buy: true });
    expect(normal?.level).toBe("normal");

    // Buy with 5% tax: 1 BNB -> 950 tokens (exec 0.0010526; tax-adjusted 0.001000 -> ~0% impact!)
    const taxedNormal = computePriceImpact({
      spotPriceBnb: "0.001",
      bnbAmount: 1,
      tokenAmount: 950,
      buy: true,
      taxPct: 5,
    });
    expect(taxedNormal?.level).toBe("normal");

    // Caution (5% price impact)
    const caution = computePriceImpact({ spotPriceBnb: "0.001", bnbAmount: 1.05, tokenAmount: 1000, buy: true });
    expect(caution?.level).toBe("caution");

    // High (>= 10% price impact on sell)
    const high = computePriceImpact({ spotPriceBnb: "0.001", bnbAmount: 0.85, tokenAmount: 1000, buy: false });
    expect(high?.level).toBe("high");
    expect(high?.pct).toBeCloseTo(15, 1);
  });

  it("tracks 30s quote freshness countdown accurately", () => {
    expect(quoteCountdown(1000, 1000, 30000)).toEqual({ remainingSec: 30, progress: 1, expired: false });
    expect(quoteCountdown(1000, 16000, 30000)).toEqual({ remainingSec: 15, progress: 0.5, expired: false });
    expect(quoteCountdown(1000, 32000, 30000)).toEqual({ remainingSec: 0, progress: 0, expired: true });
  });

  it("filters by engine, stage, query and sorts by volume/new/trades/progress", () => {
    expect(listingProgressPct(sampleListings[0]!)).toBe(50);
    expect(listingProgressPct(sampleListings[2]!)).toBe(100);

    const openOnly = filterAndSortListings(sampleListings, {
      query: "",
      favourites: false,
      stars: [],
      source: "OpenFour",
      stage: "all",
      sort: "volume",
    });
    expect(openOnly.map((r) => r.symbol)).toEqual(["BTOP"]);

    const curveByProgress = filterAndSortListings(sampleListings, {
      query: "",
      favourites: false,
      stars: [],
      source: "all",
      stage: "curve",
      sort: "progress",
    });
    expect(curveByProgress.map((r) => r.symbol)).toEqual(["BTOP", "ALPC"]);

    const graduatedOnly = filterAndSortListings(sampleListings, {
      query: "",
      favourites: false,
      stars: [],
      source: "all",
      stage: "graduated",
      sort: "volume",
    });
    expect(graduatedOnly.map((r) => r.symbol)).toEqual(["GMG"]);

    const freshOnly = filterAndSortListings(sampleListings, {
      query: "",
      favourites: false,
      stars: [],
      source: "all",
      stage: "all",
      sort: "new",
    });
    expect(freshOnly.map((r) => r.symbol)).toEqual(["ALPC"]);
  });
});
