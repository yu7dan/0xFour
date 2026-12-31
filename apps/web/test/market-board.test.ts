import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import { marketPage, marketStats, tradeChange } from "../src/lib/marketBoard.js";
import type { Listing, Snapshot } from "../src/lib/spot.js";

describe("market board", () => {
  it("keeps page three anchored through replacement and repricing without reviving a removed quote", () => {
    const rows = Array.from({ length: 70 }, (_, i) => ({ address: `0x${i.toString(16).padStart(40, "0")}` as Address, price: i }));
    const original = marketPage(rows, undefined, 3, 20);
    const update = [{ address: "0xabc" as Address, price: 100 }, ...rows.slice(1).reverse().filter((r) => r.price !== 42)
      .map((r) => ({ ...r, price: r.price + 1 }))];
    const next = marketPage(update, original.ranks, 3, 20);
    expect(next.items.map((r) => r.address)).toEqual(original.items.map((r) => r.address));
    expect(next.items[0]?.row?.price).toBe(41);
    expect(next.items[2]?.row).toBeUndefined();
    expect(next.added).toBe(1);
    expect(marketPage(update, undefined, 1, 10).items[0]?.row?.price).toBe(100);
    expect(marketPage(rows.slice(0, 20), undefined, 3, 10).number).toBe(2);
  });

  it("reports the actual move over observed trades and distinguishes missing observations from a flat move", () => {
    expect(tradeChange([2, 8, 1])).toBe(-50);
    expect(tradeChange([1, 1])).toBe(0);
    expect(tradeChange([2])).toBeNull();
    expect(tradeChange([0, 1])).toBeNull();
  });

  const launch: Listing = { address: "0xAB", name: "Cat", symbol: "CAT", source: "Classic", graduated: false,
    raised: "0", target: "10", price: null, trades: 0, volume: "0", block: 1, created: false, trend: [] };
  const market: Snapshot = { from: 10, to: 25, timestamp: 500, listings: [] };

  it("distinguishes an empty registry from missing market data and does not promote inactive launches", () => {
    expect(marketStats(market)).toMatchObject({ launches: 0, graduated: 0, trades: 0, volume: 0 });
    expect(marketStats({ ...market, partial: true })).toBeUndefined();
    expect(marketStats({ ...market, stale: true })).toBeUndefined();
    const stats = marketStats({ ...market, listings: [launch, { ...launch, address: "0xCD", raised: "7.99" }] });
    expect(stats).toMatchObject({ launches: 2, leader: undefined, closest: undefined });
  });

  it("counts older launches, uses complete window totals and excludes graduates from the finishing stretch", () => {
    const graduate: Listing = { ...launch, address: "0xAC", graduated: true, volume: "9.25", trades: 12 };
    const contender = { ...launch, raised: "8", volume: "1.5", trades: 1 };
    const listings = [graduate, contender];
    expect(marketStats({ ...market, listings, tape: [] })).toMatchObject({
      launches: 2, graduated: 1, trades: 13, volume: 10.75, leader: graduate, closest: contender,
    });
    expect(marketStats({ ...market, listings, partial: true })).toBeUndefined();
  });
});
