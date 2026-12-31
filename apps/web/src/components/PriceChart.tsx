import { useEffect, useMemo, useRef, useState } from "react";
import type * as LightweightCharts from "lightweight-charts";
import type { HistogramData, Time, UTCTimestamp, WhitespaceData } from "lightweight-charts";
import type { Candle } from "../lib/marketApi.js";
import { aggregateCandles, anchoredRange, availablePeriods, formatQuote, initialPeriod, updateFrom } from "../lib/priceChart.js";
import { Icon } from "./UI.js";
import "../priceChart.css";

function intervalLabel(seconds: number) {
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${seconds / 60}m`;
  return seconds < 86400 ? `${seconds / 3600}h` : "1d";
}

interface Plot {
  sync(bars: Candle[]): void;
  reset(): void;
  scale: LightweightCharts.ITimeScaleApi<Time>;
  remove(): void;
}

function createPlot(
  node: HTMLDivElement,
  library: typeof LightweightCharts,
  seconds: number,
  line: boolean,
  zh: boolean,
  select: (time?: number) => void,
  older: () => void,
): Plot {
  const styles = getComputedStyle(node);
  const color = (name: string) => styles.getPropertyValue(name).trim();
  const grid = { color: color("--line") };
  const up = color("--good");
  const down = color("--bad");
  const accent = color("--lime") || color("--accent");
  const locale = zh ? "zh-CN" : "en-GB";
  const clock = new Intl.DateTimeFormat(locale, {
    hourCycle: "h23", hour: "2-digit", minute: "2-digit", second: seconds < 60 ? "2-digit" : undefined,
  });
  const day = new Intl.DateTimeFormat(locale, { month: "2-digit", day: "2-digit" });
  const date = (time: Time) => Number(time) * 1000;
  const chart = library.createChart(node, {
    autoSize: true,
    layout: { background: { color: color("--card") }, textColor: color("--muted"), fontSize: 11 },
    grid: { vertLines: grid, horzLines: grid },
    localization: { locale, timeFormatter: (time: Time) => `${day.format(date(time))} ${clock.format(date(time))}` },
    rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.1, bottom: 0.26 } },
    handleScroll: { vertTouchDrag: false },
    timeScale: {
      borderVisible: false, timeVisible: true, secondsVisible: seconds < 60, lockVisibleTimeRangeOnResize: true,
      tickMarkFormatter: (time: Time, type: number) =>
        (type <= library.TickMarkType.DayOfMonth ? day : clock).format(date(time)),
    },
  });
  const scale = chart.timeScale();
  let bars: Candle[] = [];
  // Normalize before charting so sub-wei changes remain above the library's tick epsilon.
  let unit = 1;
  const priceFormat = { type: "custom" as const, minMove: 1e-7, formatter: (n: number) => formatQuote(n * unit) };
  const sticks = line ? null : chart.addCandlestickSeries({
    priceFormat, borderVisible: false, upColor: up, downColor: down, wickUpColor: up, wickDownColor: down,
  });
  // Whitespace alone does not break v4 lines. Draw all actual closes as points
  // and suppress each connecting segment that would cross a missing bucket.
  const dots = line ? chart.addLineSeries({
    priceFormat, color: accent, lineVisible: false, pointMarkersVisible: true, pointMarkersRadius: 2,
  }) : null;
  const path = line ? chart.addLineSeries({
    priceFormat, color: accent, lineWidth: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false,
  }) : null;
  const volume = chart.addHistogramSeries({ priceScaleId: "volume", priceLineVisible: false, lastValueVisible: false });
  volume.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0.02 } });

  function reset() {
    if (!bars.length) return;
    const last = (bars.at(-1)!.time - bars[0]!.time) / seconds;
    const width = Math.max(12, Math.ceil(scale.width() / 14), Math.min(last + 6, Math.floor(scale.width() / 7)));
    const to = last + Math.max(3, (width - last) / 2);
    chart.priceScale("right").applyOptions({ autoScale: true });
    scale.setVisibleLogicalRange({ from: to - width, to });
  }

  function sync(next: Candle[]) {
    let start = updateFrom(bars, next);
    if (start === next.length) return;
    const previous = bars;
    const range = scale.getVisibleLogicalRange();
    bars = next;
    if (!previous.length && next[0]!.close > 0) unit = 10 ** Math.floor(Math.log10(next[0]!.close));
    const stick = (c: Candle) => ({
      time: c.time as UTCTimestamp, open: c.open / unit, high: c.high / unit, low: c.low / unit, close: c.close / unit,
    });
    const point = (c: Candle) => ({ time: c.time as UTCTimestamp, value: c.close / unit });
    const segment = (c: Candle, i: number) => ({
      ...point(c), color: next[i + 1] && next[i + 1]!.time > c.time + seconds ? "transparent" : accent,
    });
    const histogram = (c: Candle) => ({
      time: c.time as UTCTimestamp, value: c.volume, color: (c.close >= c.open ? up : down) + "80",
    });
    // Insert time-only points on one shared axis. Never forward-fill price or volume.
    function addVolume(i: number, add: (item: HistogramData | WhitespaceData) => void) {
      const c = next[i]!;
      if (i) {
        for (let time = next[i - 1]!.time + seconds; time < c.time; time += seconds) add({ time: time as UTCTimestamp });
      }
      add(histogram(c));
    }
    if (start !== null && (next.at(-1)!.time - previous.at(-1)!.time) / seconds > 128) start = null;
    if (start === null) {
      const volumes: (HistogramData | WhitespaceData)[] = [];
      for (let i = 0; i < next.length; i++) addVolume(i, (v) => volumes.push(v));
      volume.setData(volumes);
      sticks?.setData(next.map(stick));
      dots?.setData(next.map(point));
      path?.setData(next.map(segment));
      if (range && previous.length) scale.setVisibleLogicalRange(anchoredRange(range, previous, next, seconds));
      else reset();
    } else {
      if (start === previous.length && next[start]!.time > previous.at(-1)!.time + seconds) {
        path?.update(segment(next[start - 1]!, start - 1));
      }
      for (let i = start; i < next.length; i++) {
        const c = next[i]!;
        if (i < previous.length) volume.update(histogram(c));
        else addVolume(i, (v) => volume.update(v));
        sticks?.update(stick(c));
        dots?.update(point(c));
        path?.update(segment(c, i));
      }
    }
  }

  chart.subscribeCrosshairMove(({ time, point }) => select(point && typeof time === "number" ? time : undefined));
  // Arm only on user navigation. Resizes, polling and prepends must never page recursively.
  let panStart: number | undefined;
  function arm(event: PointerEvent | WheelEvent) {
    if (event instanceof WheelEvent && !event.deltaX) return;
    panStart = scale.getVisibleLogicalRange()?.from;
  }
  function disarm() { panStart = undefined; }
  node.addEventListener("pointerdown", arm, true);
  node.addEventListener("wheel", arm, { capture: true, passive: true });
  window.addEventListener("pointerup", disarm);
  window.addEventListener("pointercancel", disarm);
  scale.subscribeVisibleLogicalRangeChange((range) => {
    if (range && panStart !== undefined && range.from < panStart && range.from < 5) {
      disarm();
      older();
    }
  });
  return {
    sync, reset, scale,
    remove() {
      node.removeEventListener("pointerdown", arm, true);
      node.removeEventListener("wheel", arm, true);
      window.removeEventListener("pointerup", disarm);
      window.removeEventListener("pointercancel", disarm);
      chart.remove();
    },
  };
}

export function PriceChart({
  label, pool, candles, zh, theme, onOlder, loadingOlder, hasOlder, gap, tradeCount,
}: {
  label?: string;
  pool: boolean;
  candles: Candle[];
  zh: boolean;
  theme: string;
  onOlder?: () => void;
  loadingOlder?: boolean;
  hasOlder?: boolean;
  gap?: boolean;
  tradeCount?: number;
}) {
  const [selected, setPeriod] = useState<number>();
  const [manualLine, setLine] = useState<boolean>();
  const sparse = tradeCount !== undefined && tradeCount < 6;
  const line = manualLine ?? sparse;
  const [expanded, expand] = useState(false);
  const [hover, select] = useState<number>();
  const frame = useRef<HTMLElement>(null);
  const node = useRef<HTMLDivElement>(null);
  const plot = useRef<Plot | null>(null);
  const saved = useRef<{ seconds: number; range: { from: number; to: number } } | null>(null);
  const periods = availablePeriods(candles, !!label);
  const seconds = Math.max(periods[0]!, selected ?? (label ? initialPeriod(candles) : 60));
  const bars = useMemo(() => aggregateCandles(candles, seconds), [candles, seconds]);
  const data = useRef(bars);
  const older = useRef(onOlder);
  const single = tradeCount === 1 && bars.length === 1;
  const populated = !single && !!bars.length;
  const requestOlder = hasOlder !== false && !loadingOlder ? onOlder : undefined;
  useEffect(() => { older.current = requestOlder; }, [requestOlder]);
  useEffect(() => {
    // Keep the initial resolution stable as the rolling window grows.
    if (candles.length > 1 && selected !== seconds) setPeriod(seconds);
  }, [candles.length, seconds, selected]);
  useEffect(() => {
    data.current = bars;
    if (bars.length) plot.current?.sync(bars);
  }, [bars]);
  useEffect(() => {
    select(undefined);
    if (!populated) {
      saved.current = null;
      return;
    }
    let disposed = false;
    void import("lightweight-charts").then((library) => {
      if (disposed || !node.current) return;
      const view = createPlot(node.current, library, seconds, line, zh, select, () => older.current?.());
      plot.current = view;
      view.sync(data.current);
      if (saved.current?.seconds === seconds) view.scale.setVisibleLogicalRange(saved.current.range);
    });
    return () => {
      disposed = true;
      const range = plot.current?.scale.getVisibleLogicalRange();
      if (range) saved.current = { seconds, range };
      plot.current?.remove();
      plot.current = null;
    };
  }, [populated, seconds, line, theme, zh]);

  useEffect(() => {
    if (!expanded) return;
    const exit = (event: KeyboardEvent) => {
      if (event.key === "Escape") expand(false);
    };
    const fullscreen = () => { if (!document.fullscreenElement) expand(false); };
    document.addEventListener("keydown", exit);
    document.addEventListener("fullscreenchange", fullscreen);
    const element = frame.current;
    return () => {
      document.removeEventListener("keydown", exit);
      document.removeEventListener("fullscreenchange", fullscreen);
      if (element && document.fullscreenElement === element) void document.exitFullscreen();
    };
  }, [expanded]);

  const active = hover === undefined ? bars.at(-1) : bars.find((c) => c.time === hover);
  const timestamp = hover ?? active?.time;
  const formatter = useMemo(() => new Intl.DateTimeFormat(zh ? "zh-CN" : "en-GB", {
    hourCycle: "h23", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }), [zh]);
  const title = label ?? (pool ? "PancakeSwap V2" : zh ? "OpenFour 内盘曲线" : "OpenFour Curve");
  const modeTitle = line ? (zh ? "切换至 K 线" : "Candles") : (zh ? "切换至折线" : "Line");
  const expandTitle = expanded ? (zh ? "退出全屏" : "Exit fullscreen") : (zh ? "全屏图表" : "Fullscreen");
  return (
    <section ref={frame} className={`price-chart${expanded ? " is-expanded" : ""}`} aria-label={title}>
      <div className="price-controls">
        <div className="price-periods" role="group" aria-label={zh ? "K 线周期" : "Interval"}>
          {periods.map((sec) => (
            <button type="button" key={sec} aria-pressed={seconds === sec} onClick={() => setPeriod(sec)}>
              {intervalLabel(sec)}
            </button>
          ))}
        </div>
        <div className="price-tools">
          {populated && <button type="button" title={modeTitle} aria-label={modeTitle} onClick={() => setLine(!line)}>
            <Icon name={line ? "chart-candlestick" : "chart-line"} />
          </button>}
          <button type="button" title={expandTitle} aria-label={expandTitle} onClick={() => {
            if (!expanded) void frame.current?.requestFullscreen?.().catch(() => expand(true));
            expand(!expanded);
          }}>
            <Icon name={expanded ? "x" : "expand"} />
          </button>
        </div>
      </div>
      {populated && (
        <div className="price-readout" data-direction={active && (active.close >= active.open ? "up" : "down")}>
          {timestamp !== undefined && <span title={new Date(timestamp * 1000).toLocaleString()}>{formatter.format(timestamp * 1000)}</span>}
          {(["open", "high", "low", "close", "volume"] as const).map((key, index) => (
            <span key={key}>{(zh ? "开高低收量" : "OHLCV")[index]} <b title={String(active?.[key] ?? "")}>
              {active ? formatQuote(active[key], key === "volume" ? 5 : 9) : "—"}
            </b></span>
          ))}
        </div>
      )}
      {populated ? <div className="chart" ref={node} /> : (
        <div className="chart price-empty">
          <Icon name="chart-line" size={28} />
          {single ? <>
            <span>当前范围内仅一笔成交</span>
            <strong>{formatQuote(candles[0]!.close)} BNB</strong>
            <time>{new Date(candles[0]!.time * 1000).toLocaleString("zh-CN", { hour12: false })}</time>
          </> : label ? (zh ? "当前区块范围内暂无成交" : "No trades in this block range")
            : zh ? "暂无公开成交记录，结算成交后自动生成真实 K 线。" : "No on-chain trades yet. Live candles appear once settlement executes."}
        </div>
      )}
      <div className="price-footer">
        <span>{title}</span>
        {populated && sparse && <span>仅 {tradeCount} 笔成交</span>}
        {gap && <span className="price-gap" role="status">{zh ? "历史数据不完整" : "Incomplete history"}</span>}
        {onOlder && (hasOlder !== false || loadingOlder) && (
          <button type="button" disabled={!requestOlder} onClick={requestOlder}>
            <Icon name="history" size={14} />
            {loadingOlder ? (zh ? "加载中…" : "Loading…") : (zh ? "更早成交" : "Older trades")}
          </button>
        )}
        {populated && <button className="price-reset" type="button" onClick={() => { select(undefined); plot.current?.reset(); }}>
          <Icon name="arrow-right" size={14} />{zh ? "回到最新" : "Latest"}
        </button>}
      </div>
    </section>
  );
}
