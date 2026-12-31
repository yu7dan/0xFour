import type { Candle } from "./marketApi.js";
import type { Trade } from "./spot.js";

export interface Observation extends Candle {
  buy?: boolean;
  trade?: Trade;
  slot: number;
}

// Keep every execution. Only the horizontal spacing of ties uses log order
// inside the shared second. Labels, lookups and OHLC use the block time.
export function tradePath(trades: readonly Trade[]) {
  const points: Observation[] = [];
  const ordered = [...trades].sort((a, b) => a.time - b.time || a.block - b.block || a.index - b.index);
  for (const trade of ordered) {
    const price = Number(trade.price);
    const volume = Number(trade.bnb);
    if (!(trade.time > 0 && price > 0 && Number.isFinite(price) && volume >= 0 && Number.isFinite(volume))) continue;
    points.push({
      time: trade.time, slot: trade.time, buy: trade.buy, trade, volume,
      open: price, high: price, low: price, close: price,
    });
  }
  for (let i = 0; i < points.length;) {
    let end = i + 1;
    while (points[end]?.time === points[i]!.time) end++;
    if (end > i + 1) {
      for (let j = i; j < end; j++) points[j]!.slot += (j - i + 0.5) / (end - i) - 0.5;
    }
    i = end;
  }
  return points;
}

export interface WindowRange { from: number; to: number }

// A free viewport is anchored in seconds. At the live edge keep the
// duration instead, so appending trades and prepending history commute.
export function visibleRange(points: Observation[], view?: WindowRange | number) {
  const from = points[0]!.slot;
  const to = points.at(-1)!.slot;
  if (view === undefined) return { from, to };
  const span = typeof view === "number" ? view : view.to - view.from;
  if (span >= to - from) return { from, to };
  if (typeof view === "number") return { from: to - span, to };
  const start = Math.max(from, Math.min(view.from, to - span));
  const nearest = points[nearestTrade(points, start + span / 2)]!.slot;
  if (nearest < start) return { from: nearest, to: nearest + span };
  if (nearest > start + span) return { from: nearest - span, to: nearest };
  return { from: start, to: start + span };
}

export function nearestTrade(points: Observation[], slot: number) {
  let lo = 0;
  let hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (points[mid]!.slot < slot) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 && slot - points[lo - 1]!.slot < points[lo]!.slot - slot ? lo - 1 : lo;
}

// Use a common precision for the whole axis. A flat market still needs
// headroom, but tiny prices must never inherit a fixed absolute tick size.
export function priceScale(low: number, high: number) {
  const span = Math.max(high - low, high * 1e-12);
  const pad = low === high ? high * 0.02 : span * 0.14;
  const min = Math.max(0, low - pad);
  const max = high + pad;
  const digits = Math.max(5, Math.min(15, Math.ceil(Math.log10(max / (max - min))) + 2));
  return { min, max, digits };
}

// Volume is additive even when several events share the same screen column.
export function volumeBins(points: Observation[], start: number, end: number, x: (slot: number) => number, width: number) {
  const bins: { x: number; up: number; down: number }[] = [];
  let peak = 0;
  for (let i = start; i <= end; i++) {
    const point = points[i]!;
    const left = x(point.slot);
    let bin = bins.at(-1);
    if (!bin || left - bin.x >= width) {
      bin = { x: left, up: 0, down: 0 };
      bins.push(bin);
    }
    if (point.buy ?? point.close >= point.open) bin.up += point.volume;
    else bin.down += point.volume;
    peak = Math.max(peak, bin.up + bin.down);
  }
  return { bins, peak };
}

export const spotPeriods = [1, 5, 15, 30, 60, 300, 900, 3600, 14400, 86400];
export const legacyPeriods = [60, 300, 900, 3600, 14400, 86400];

export function initialPeriod(candles: readonly Candle[]) {
  const span = (candles.at(-1)?.time ?? 0) - (candles[0]?.time ?? 0);
  return spotPeriods.find((seconds) => span <= seconds * 72) ?? 86400;
}

// The chart gives every time point one logical slot, including whitespace.
// Bound the cost of an explicitly selected short interval on long histories.
export function availablePeriods(candles: readonly Candle[], spot: boolean) {
  const span = (candles.at(-1)?.time ?? 0) - (candles[0]?.time ?? 0);
  return (spot ? spotPeriods : legacyPeriods).filter((seconds) => span <= seconds * 16000 || seconds === 86400);
}

export function aggregateCandles(candles: readonly Candle[], seconds: number) {
  const bars: Candle[] = [];
  for (const candle of candles) {
    const time = Math.floor(candle.time / seconds) * seconds;
    const last = bars.at(-1);
    if (last?.time === time) {
      last.high = Math.max(last.high, candle.high);
      last.low = Math.min(last.low, candle.low);
      last.close = candle.close;
      last.volume += candle.volume;
    } else {
      const { open, high, low, close, volume } = candle;
      bars.push({ time, open, high, low, close, volume });
    }
  }
  return bars;
}

// Only the last bar can be revised via series.update in lightweight-charts v4.
// A null result requires replacing the series and restoring the viewport.
export function updateFrom(previous: readonly Candle[], next: readonly Candle[]): number | null {
  if (!previous.length || previous.length > next.length) return null;
  for (let i = 0; i < previous.length; i++) {
    const a = previous[i]!;
    const b = next[i]!;
    if (a.time !== b.time) return null;
    if (a.open !== b.open || a.high !== b.high || a.low !== b.low || a.close !== b.close || a.volume !== b.volume) {
      return i === previous.length - 1 ? i : null;
    }
  }
  return previous.length;
}

export function anchoredRange(range: { from: number; to: number }, previous: Candle[], next: Candle[], seconds: number) {
  const last = (previous.at(-1)!.time - previous[0]!.time) / seconds;
  const following = range.from <= last && range.to >= last;
  const shift = following
    ? (next.at(-1)!.time - previous.at(-1)!.time + previous[0]!.time - next[0]!.time) / seconds
    : (previous[0]!.time - next[0]!.time) / seconds;
  return { from: range.from + shift, to: range.to + shift };
}

export function formatQuote(value: number, digits = 9) {
  if (!value) return "0";
  const rounded = Number(value.toPrecision(digits));
  return Math.abs(rounded) < 1e-5 || Math.abs(rounded) >= 1e9 ? rounded.toExponential() : String(rounded);
}

export interface PathLayout {
  start: number;
  end: number;
  x(slot: number): number;
  y(price: number): number;
  left: number;
  right: number;
  gutter: number;
  baseline: number;
  bottom: number;
  ticks: number[];
  label(price: number): string;
  path: string;
  buys: string;
  sells: string;
  volume: { bins: { x: number; up: number; down: number }[]; peak: number };
  volumeWidth: number;
}

export function pathLayout(points: Observation[], { from, to }: WindowRange, width: number, height: number): PathLayout {
  let start = nearestTrade(points, from);
  let end = nearestTrade(points, to);
  if (points[start]!.slot < from) start++;
  if (points[end]!.slot > to) end--;
  let low = points[start]!.close;
  let high = low;
  for (let i = start + 1; i <= end; i++) {
    low = Math.min(low, points[i]!.close);
    high = Math.max(high, points[i]!.close);
  }
  const { min, max, digits } = priceScale(low, high);
  const label = (price: number) => formatQuote(price, digits);
  const ticks = Array.from({ length: 5 }, (_, i) => min + (max - min) * i / 4);
  const gutter = Math.max(76, ...[...ticks, low, high].map((price) => label(price).length * 7 + 16));
  const left = 32;
  const right = Math.max(left + 1, width - gutter - 18);
  const baseline = height - 28;
  const bottom = Math.round(baseline * 0.78);
  const x = (slot: number) => from === to ? (left + right) / 2 : left + (slot - from) / (to - from) * (right - left);
  const y = (price: number) => 16 + (max - price) / (max - min) * (bottom - 16);
  const volumeWidth = Math.max(3, Math.min(10, (right - left) / (end - start + 1) * 0.65));
  const volume = volumeBins(points, start, end, x, volumeWidth + 1);

  // Preserve the open, extrema in execution order, and close of each pixel.
  // Hover still searches the complete series, including visually merged fills.
  let path = "";
  let buys = "";
  let sells = "";
  let lastBuy = -Infinity;
  let lastSell = -Infinity;
  for (let i = start; i <= end;) {
    const column = Math.round(x(points[i]!.slot));
    let lo = i;
    let hi = i;
    let j = i;
    while (j <= end && Math.round(x(points[j]!.slot)) === column) {
      const p = points[j]!;
      if (p.close < points[lo]!.close) lo = j;
      if (p.close > points[hi]!.close) hi = j;
      if (p.buy === true && column - lastBuy > 18) {
        buys += `M${column} ${Math.round(y(p.close)) + 6}l4 7h-8Z`;
        lastBuy = column;
      } else if (p.buy === false && column - lastSell > 18) {
        sells += `M${column} ${Math.round(y(p.close)) - 6}l4 -7h-8Z`;
        lastSell = column;
      }
      j++;
    }
    const add = (index: number) => { path += `${index === start ? "M" : "L"}${column} ${y(points[index]!.close).toFixed(1)}`; };
    add(i);
    const first = Math.min(lo, hi);
    const last = Math.max(lo, hi);
    if (first !== i) add(first);
    if (last !== first) add(last);
    if (j - 1 !== last) add(j - 1);
    i = j;
  }
  return { start, end, x, y, left, right, gutter, baseline, bottom, ticks, label, path, buys, sells, volume, volumeWidth };
}
