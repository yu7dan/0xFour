import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PriceChart } from "../src/components/PriceChart.js";
import { describe, expect, it } from "vitest";
import {
  aggregateCandles, anchoredRange, availablePeriods, formatQuote, initialPeriod, nearestTrade, pathLayout,
  tradePath, updateFrom, visibleRange,
} from "../src/lib/priceChart.js";
import type { Listing, Trade } from "../src/lib/spot.js";

function trade(time: number, price = 1) {
  return { time, open: price, close: price, high: price, low: price, volume: 0.5 };
}

function fill(time: number, index: number, price: number, buy = true): Trade {
  return { time, block: time, index, tx: "0x01", buy, price: String(price), bnb: "0.25", amount: "1" };
}

describe("transaction path", () => {
  it("shows only observed prices and keeps issuance progress off the pool chart", () => {
    const listing: Listing = {
      address: "0x01", name: "Test", symbol: "T", source: "Classic", created: true, graduated: false,
      raised: "1", target: "4", price: "99.91", trades: 0, volume: "0", block: 1, trend: [],
    };
    const render = (trades: Trade[], pool: boolean) => renderToStaticMarkup(createElement(PriceChart, {
      pool, label: pool ? "PCS V2 / BNB" : "Classic / BNB", zh: true, theme: "dark", listing, trades,
    }));
    const empty = render([], false);
    expect(empty).toContain("暂无成交");
    expect(empty).not.toContain("99.91");
    const curve = render([fill(60, 0, 1.25, false)], false);
    expect(curve).toContain("1.25");
    expect(curve).toContain("1 笔成交");
    expect(curve).toContain("毕业进度");
    expect(curve).toContain("25%");
    const pool = render([fill(90, 1, 5.75), fill(90, 0, 4)], true);
    expect(pool).toContain("5.75");
    expect(pool).not.toContain("毕业进度");
  });

  it("does not turn missing prices or a single execution into a line", () => {
    expect(tradePath([])).toEqual([]);
    const points = tradePath([fill(61, 1, 0), fill(61, 2, 1e-19), fill(62, 3, NaN)]);
    const layout = pathLayout(points, visibleRange(points), 320, 270);
    expect(layout.start).toBe(layout.end);
    expect(layout.path).not.toContain("L");
    expect(layout.volume.peak).toBe(0.25);
    expect(layout.x(points[0]!.slot)).toBe((layout.left + layout.right) / 2);
    expect(new Set(layout.ticks.map(layout.label)).size).toBe(layout.ticks.length);
    expect(layout.ticks[0]).toBeGreaterThan(0);
  });

  it("keeps both sides, timestamps and log order on ties, including crossing blocks", () => {
    const input = [{ ...fill(100, 0, 9), block: 101 }, fill(100, 4, 2, false), fill(100, 2, 7), fill(100, 3, 11, false)];
    const points = tradePath(input);
    expect(points.map((p) => [p.time, p.close, p.buy])).toEqual([[100, 7, true], [100, 11, false], [100, 2, false], [100, 9, true]]);
    const layout = pathLayout(points, visibleRange(points), 320, 270);
    expect(layout.x(points[0]!.slot)).toBeLessThan(layout.x(points[1]!.slot));
    expect(layout.buys).not.toBe("");
    expect(layout.sells).not.toBe("");
    expect(aggregateCandles(points, 1)).toEqual([{ time: 100, open: 7, high: 11, low: 2, close: 9, volume: 1 }]);
    expect(input[0]!.price).toBe("9");
  });

  it("uses actual elapsed time across idle periods with no speculative bars", () => {
    const points = tradePath([fill(100, 1, 2), fill(160, 2, 3), fill(700, 3, 2)]);
    const layout = pathLayout(points, visibleRange(points), 840, 400);
    expect((layout.x(160) - layout.x(100)) / (layout.x(700) - layout.x(100))).toBeCloseTo(0.1);
    expect(layout.volume.bins).toHaveLength(3);
    expect(nearestTrade(points, 390)).toBe(1);
    expect(nearestTrade(points, 450)).toBe(2);
    const quiet = visibleRange(points, { from: 500, to: 510 });
    expect(quiet).toEqual({ from: 690, to: 700 });
    const zoom = pathLayout(points, quiet, 320, 270);
    expect(zoom.start).toBe(2);
    expect(zoom.end).toBe(2);
  });

  it("holds an inspected range on prepend and follows the live edge on append", () => {
    const points = tradePath([100, 200, 300].map((time) => fill(time, 1, 1)));
    const updated = tradePath([10, 100, 200, 300, 400].map((time) => fill(time, 1, 1)));
    const panned = visibleRange(points, { from: 140, to: 240 });
    expect(visibleRange(updated, panned)).toEqual({ from: 140, to: 240 });
    expect(visibleRange(points, 100)).toEqual({ from: 200, to: 300 });
    expect(visibleRange(updated, 100)).toEqual({ from: 300, to: 400 });
    expect(visibleRange(updated)).toEqual({ from: 10, to: 400 });
  });

  it("retains intrapixel spikes, side volumes and tiny price distinctions in a dense mobile view", () => {
    const points = tradePath(Array.from({ length: 10000 }, (_, i) => fill(1700000000 + i, i,
      i === 101 ? 1.000000005e-15 : i === 102 ? 9.99999995e-16 : 1e-15, i % 2 === 0)));
    const layout = pathLayout(points, visibleRange(points), 320, 280);
    expect(layout.path).toContain(layout.y(points[101]!.close).toFixed(1));
    expect(layout.path).toContain(layout.y(points[102]!.close).toFixed(1));
    expect(layout.path.split("L").length).toBeLessThan(320 * 4);
    expect(layout.volume.bins.reduce((total, bin) => total + bin.up, 0)).toBe(1250);
    expect(layout.volume.bins.reduce((total, bin) => total + bin.down, 0)).toBe(1250);
    expect(new Set(layout.ticks.map(layout.label)).size).toBe(5);
    expect(nearestTrade(points, points[101]!.slot)).toBe(101);
  });
});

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
