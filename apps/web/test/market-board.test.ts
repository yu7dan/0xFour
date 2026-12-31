import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import { historyMatches, marketPage, tradeChange } from "../src/lib/marketBoard.js";
import type { Listing } from "../src/lib/spot.js";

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

  it("keeps archived prices out of the active sample and excludes duplicate addresses regardless of case", () => {
    const row: Listing = { address: "0xAB", name: "Cat", symbol: "CAT", source: "Classic", graduated: false,
      raised: "0", target: "10", price: "9", trades: 1, volume: "1", block: 1, created: false, trend: [9] };
    const historical = { ...row, address: "0xAC" as Address };
    const active = new Map([["0xab", row]]);
    expect(historyMatches([row, historical], active, " cat ")).toEqual([historical]);
    expect(historyMatches([historical], active, "")).toEqual([]);
  });
});
