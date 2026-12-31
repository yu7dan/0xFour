import type { Candle } from "./marketApi.js";

export const spotPeriods = [1, 5, 15, 30, 60, 300, 900, 3600, 14400, 86400];
export const legacyPeriods = [60, 300, 900, 3600, 14400, 86400];

export function initialPeriod(candles: readonly Candle[]) {
  const span = (candles.at(-1)?.time ?? 0) - (candles[0]?.time ?? 0);
  return spotPeriods.find((seconds) => span <= seconds * 140) ?? 86400;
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
      bars.push({ ...candle, time });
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
