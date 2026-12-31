import { describe, expect, it } from "vitest";
import { aggregateCandles, anchoredRange, availablePeriods, formatQuote, initialPeriod, updateFrom } from "../src/lib/priceChart.js";

function trade(time: number, price = 1) {
  return { time, open: price, close: price, high: price, low: price, volume: 0.5 };
}

describe("price chart", () => {
  it("preserves empty, flat and sub-minute trades without filling idle periods", () => {
    expect(aggregateCandles([], 5)).toEqual([]);
    const first = trade(61, 2);
    expect(aggregateCandles([first], 5)).toEqual([trade(60, 2)]);
    expect(aggregateCandles([first, trade(62, 4), trade(64, 1), trade(80)], 5)).toEqual([
      { time: 60, open: 2, high: 4, low: 1, close: 1, volume: 1.5 }, trade(80),
    ]);
    expect(first).toEqual(trade(61, 2));
  });
  it("adapts to elapsed time while keeping long inactive spans bounded", () => {
    expect(initialPeriod([trade(100), trade(104)])).toBe(1);
    const sparse = [trade(100), trade(86500)];
    expect(initialPeriod(sparse)).toBeGreaterThanOrEqual(600);
    expect(availablePeriods(sparse, true)).not.toContain(1);
    expect(availablePeriods(sparse, false)).toContain(3600);
  });
  it("distinguishes append, current candle updates, historical corrections and rollovers", () => {
    const before = [trade(60), trade(65)];
    expect(updateFrom(before, [trade(60), trade(65), trade(85)])).toBe(2);
    expect(updateFrom(before, [trade(60), { ...trade(65), volume: 2 }, trade(85)])).toBe(1);
    expect(updateFrom(before, [trade(60, 2), trade(65)])).toBeNull();
    expect(updateFrom(before, [trade(65), trade(85)])).toBeNull();
    expect(updateFrom(before, [trade(55), ...before])).toBeNull();
  });
  it("anchors a panned viewport by elapsed slots while a live viewport follows the latest bar", () => {
    const previous = [trade(60), trade(65), trade(125)];
    const next = [trade(20), ...previous, trade(140)];
    expect(anchoredRange({ from: -0.5, to: 6.5 }, previous, next, 5)).toEqual({ from: 7.5, to: 14.5 });
    expect(anchoredRange({ from: 7, to: 14 }, previous, next, 5)).toEqual({ from: 18, to: 25 });
  });
  it("keeps tiny BNB quotes distinct and readable alongside whole values", () => {
    expect(formatQuote(1.23456e-15)).not.toBe(formatQuote(1.23457e-15));
    expect(Number(formatQuote(1e-19))).toBe(1e-19);
    expect(formatQuote(10.125)).toBe("10.125");
    expect(formatQuote(0)).toBe("0");
  });
});
