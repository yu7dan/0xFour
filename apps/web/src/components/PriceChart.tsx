import { memo, useEffect, useId, useImperativeHandle, useMemo, useRef, useState, type Ref } from "react";
import type * as LightweightCharts from "lightweight-charts";
import type { AutoscaleInfo, HistogramData, Time, UTCTimestamp, WhitespaceData } from "lightweight-charts";
import type { Candle } from "../lib/marketApi.js";
import type { Listing, Trade } from "../lib/spot.js";
import {
  aggregateCandles, anchoredRange, availablePeriods, formatQuote, initialPeriod, nearestTrade, pathLayout,
  tradePath, updateFrom, visibleRange, type Observation, type PathLayout, type WindowRange,
} from "../lib/priceChart.js";
import { Icon } from "./UI.js";
import "../priceChart.css";

function intervalLabel(seconds: number) {
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${seconds / 60}m`;
  return seconds < 86400 ? `${seconds / 3600}h` : "1d";
}

interface Navigation {
  reset(): void;
  zoom(factor: number): void;
}

const Drawing = memo(function Drawing({ points, layout, zh }: { points: Observation[]; layout: PathLayout; zh: boolean }) {
  const id = useId();
  const { start, end, x, y, ticks, label, right, gutter, path, buys, sells, bottom, baseline, volume, volumeWidth } = layout;
  const first = points[start]!;
  const last = points[end]!;
  const days = last.time - first.time >= 86400;
  const clock = new Intl.DateTimeFormat(zh ? "zh-CN" : "en-GB", days
    ? { month: "2-digit", day: "2-digit" }
    : { hourCycle: "h23", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const dates = [];
  const intervals = Math.max(1, Math.floor((x(last.slot) - x(first.slot)) / 88));
  let previous = -Infinity;
  let previousTime = "";
  for (let i = 0; i <= intervals; i++) {
    const slot = first.slot + (last.slot - first.slot) * i / intervals;
    const point = points[nearestTrade(points, slot)]!;
    const px = first.time === last.time ? (x(first.slot) + x(last.slot)) / 2 : x(point.slot);
    const time = clock.format(point.time * 1000);
    if (px - previous < 66 || time === previousTime) continue;
    dates.push(<g key={i}>
      <path className="price-grid" d={`M${px} 10V${baseline}`} />
      <text x={px} y={baseline + 17}>{time}</text>
    </g>);
    previous = px;
    previousTime = time;
  }
  const volumeScale = volume.peak ? (baseline - bottom - 10) / volume.peak : 0;
  return <>
    <defs>
      <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
        <stop stopColor="var(--chart-accent)" stopOpacity="0.23" />
        <stop offset="1" stopColor="var(--chart-accent)" stopOpacity="0.008" />
      </linearGradient>
    </defs>
    {dates}
    {ticks.map((price) => <g key={price}>
      <path className="price-grid" d={`M10 ${y(price)}H${right + 9}`} />
      <text x={right + 14 + gutter / 2} y={y(price) + 4}>{label(price)}</text>
    </g>)}
    {start !== end && <>
      <path fill={`url(#${id})`} d={`${path}V${bottom}H${x(first.slot)}Z`} />
      <path className="price-line" d={path} />
    </>}
    <path className="price-marker" fill="var(--good)" d={buys} />
    <path className="price-marker" fill="var(--bad)" d={sells} />
    <g opacity="0.68" strokeWidth={volumeWidth}>
      {volume.bins.map((bin) => {
        const split = baseline - bin.up * volumeScale;
        return <g key={bin.x}>
          {!!bin.up && <path stroke="var(--good)" d={`M${bin.x} ${baseline}V${split}`} />}
          {!!bin.down && <path stroke="var(--bad)" d={`M${bin.x} ${split}v${-bin.down * volumeScale}`} />}
        </g>;
      })}
    </g>
    <text x={right + 14 + gutter / 2} y={baseline - 8}>VOL · BNB</text>
  </>;
});

function TransactionPath({ points, navigation, zh, older }: {
  points: Observation[]; navigation: Ref<Navigation>; zh: boolean; older?: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [size, resize] = useState({ width: 0, height: 0 });
  const [view, setView] = useState<WindowRange | number>();
  const [hover, select] = useState<Observation>();
  const pointers = useRef(new Map<number, number>());
  const drag = useRef<{ origin: number; distance: number; range: WindowRange; moved: boolean; paged: boolean }>(null);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      if (entry) resize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(host.current!);
    return () => observer.disconnect();
  }, []);
  const { from, to } = visibleRange(points, view);
  const span = to - from;
  const first = points[0]!.slot;
  const latest = points.at(-1)!.slot;
  const layout = useMemo(() => pathLayout(points, { from, to }, size.width, size.height), [points, from, to, size]);
  const { start, end, x, y, left, right, baseline, gutter, label } = layout;
  const clamp = (value: number) => Math.max(start, Math.min(end, value));
  function inspect(px: number) {
    const slot = from + (px - left) / (right - left) * span;
    select(points[clamp(nearestTrade(points, slot))]);
  }
  let hovered = hover ? nearestTrade(points, hover.slot) : -1;
  // Appending another fill in the same second redistributes those slots.
  const trade = hover?.trade;
  if (trade && points[hovered]?.trade !== trade) {
    hovered = points.findIndex((p) => p.trade?.tx === trade.tx && p.trade.index === trade.index);
  }
  const inspecting = hovered >= start && hovered <= end;
  const index = inspecting ? hovered : end;
  const point = points[index]!;
  const px = x(point.slot);
  const py = y(point.close);
  const time = new Date(point.time * 1000);
  const clock = useMemo(() => new Intl.DateTimeFormat(zh ? "zh-CN" : "en-GB", {
    hourCycle: "h23", hour: "2-digit", minute: "2-digit", second: "2-digit",
  }), [zh]);
  const timestamp = clock.format(time);
  const cursorX = Math.max(38, Math.min(right, px));
  function navigate(start: number, duration: number) {
    select(undefined);
    if (duration >= latest - first) setView(undefined);
    else if (start + duration >= latest) setView(duration);
    else setView({ from: Math.max(first, start), to: Math.max(first, start) + duration });
  }
  function zoom(factor: number, at = 1) {
    const duration = Math.max(0.0001, span * factor);
    navigate(from + (span - duration) * Math.max(0, Math.min(1, at)), duration);
  }
  useImperativeHandle(navigation, () => ({
    reset() { setView(undefined); select(undefined); },
    zoom,
  }));
  useEffect(() => {
    const node = host.current!;
    const wheel = (event: WheelEvent) => {
      if (!span) return;
      const horizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY);
      if (!horizontal && !event.ctrlKey && !event.metaKey && document.activeElement !== node) return;
      event.preventDefault();
      if (horizontal) navigate(from + event.deltaX / (right - left) * span, span);
      else zoom(Math.exp(Math.max(-1, Math.min(1, event.deltaY * 0.005))), (event.clientX - node.getBoundingClientRect().left - left) / (right - left));
    };
    node.addEventListener("wheel", wheel, { passive: false });
    return () => node.removeEventListener("wheel", wheel);
  }, [from, to, first, latest, left, right]);
  const release = (id: number) => {
    pointers.current.delete(id);
    drag.current = null;
  };
  return <>
    <div className="price-readout">
      <span>{inspecting ? (zh ? "选中" : "Selected") : end === points.length - 1 ? (zh ? "最新" : "Last") : (zh ? "区间末笔" : "Last in view")}</span>
      <strong title={String(point.close)}>{formatQuote(point.close)} <small>BNB</small></strong>
      {point.buy !== undefined && <b data-side={point.buy ? "buy" : "sell"}>{point.buy ? (zh ? "买入" : "Buy") : (zh ? "卖出" : "Sell")}</b>}
      <span>{zh ? "成交额" : "Volume"} <b>{formatQuote(point.volume, 5)}</b> BNB</span>
      <time dateTime={time.toISOString()} title={point.trade ? `#${point.trade.block} · log ${point.trade.index}` : time.toLocaleString()}>
        {time.getMonth() + 1}/{time.getDate()} {timestamp}
      </time>
    </div>
    <div className="chart price-path" ref={host} tabIndex={0}
      aria-label={zh ? "价格走势，左右方向键查看成交，拖动平移，双指缩放" : "Price. Use arrow keys to inspect, drag to pan or pinch to zoom."}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          const next = Math.max(0, Math.min(points.length - 1, index + (event.key === "ArrowLeft" ? -1 : 1)));
          const slot = points[next]!.slot;
          if (slot < from || slot > to) navigate(slot - span / 2, span);
          select(points[next]);
        } else if (event.key === "Escape") select(undefined);
        else if (event.key === "+" || event.key === "-") zoom(event.key === "+" ? 0.6 : 1.7);
      }}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        const node = event.currentTarget;
        node.setPointerCapture(event.pointerId);
        const local = event.clientX - node.getBoundingClientRect().left;
        pointers.current.set(event.pointerId, local);
        const [a = local, b = a] = pointers.current.values();
        drag.current = { origin: (a + b) / 2, distance: Math.abs(a - b), range: { from, to }, moved: false, paged: false };
        inspect(local);
      }}
      onPointerMove={(event) => {
        const local = event.clientX - event.currentTarget.getBoundingClientRect().left;
        const gesture = drag.current;
        if (!gesture || !pointers.current.has(event.pointerId)) {
          if (event.pointerType !== "touch") inspect(local);
          return;
        }
        pointers.current.set(event.pointerId, local);
        const [a = local, b = a] = pointers.current.values();
        const center = (a + b) / 2;
        if (!gesture.moved && !gesture.distance && Math.abs(center - gesture.origin) < 5) return;
        gesture.moved = true;
        const original = gesture.range.to - gesture.range.from;
        const duration = gesture.distance ? Math.max(0.0001, original * gesture.distance / Math.max(1, Math.abs(a - b))) : original;
        const offset = ((gesture.origin - left) * original - (center - left) * duration) / (right - left);
        const next = gesture.range.from + offset;
        if (!gesture.paged && !gesture.distance && next <= first && center - gesture.origin > 30) {
          gesture.paged = true;
          older?.();
        }
        if (!gesture.distance && original === latest - first) inspect(local);
        else navigate(next, duration);
      }}
      onPointerUp={(event) => release(event.pointerId)}
      onPointerCancel={(event) => release(event.pointerId)}
      onLostPointerCapture={(event) => release(event.pointerId)}
      onPointerLeave={(event) => { if (event.pointerType !== "touch") select(undefined); }}
      onDoubleClick={() => { setView(undefined); select(undefined); }}>
      {size.width > 0 && <svg width="100%" height="100%" aria-hidden="true">
        <Drawing points={points} layout={layout} zh={zh} />
        <g className={inspecting ? "price-cursor" : "price-latest"}>
          <path stroke="currentColor" strokeDasharray="4 4" opacity="0.65" d={`M10 ${py}H${right + 14}`} />
          <circle cx={px} cy={py} r={10} opacity="0.18" />
          <circle cx={px} cy={py} r={4.5} stroke="var(--card)" strokeWidth={1.5} />
          <rect x={right + 14} y={py - 11} width={gutter} height={22} rx={5} />
          <text x={right + 14 + gutter / 2} y={py + 4}>{label(point.close)}</text>
          {inspecting && <>
            <path stroke="currentColor" strokeDasharray="4 4" opacity="0.6" d={`M${px} 6V${baseline}`} />
            <rect x={cursorX - 35} y={baseline} width={70} height={23} rx={5} />
            <text x={cursorX} y={baseline + 16}>{timestamp}</text>
          </>}
        </g>
      </svg>}
    </div>
  </>;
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
  zh: boolean,
  select: (time?: number) => void,
  older: () => void,
): Plot {
  const styles = getComputedStyle(node);
  const color = (name: string) => styles.getPropertyValue(name).trim();
  const grid = { color: color("--line") };
  const up = color("--good");
  const down = color("--bad");
  const accent = color("--chart-accent") || color("--accent");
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
  const priceFormat = { type: "custom" as const, minMove: 1e-12, formatter: (n: number) => formatQuote(n * unit, 10) };
  const sticks = chart.addCandlestickSeries({
    priceFormat, borderVisible: false, upColor: up, downColor: down, wickUpColor: up, wickDownColor: down,
    autoscaleInfoProvider: (original: () => AutoscaleInfo | null) => {
      const info = original();
      if (info && info.priceRange.maxValue === info.priceRange.minValue) {
        const price = info.priceRange.maxValue;
        return { ...info, priceRange: { minValue: price * 0.98, maxValue: price * 1.02 } };
      }
      return info;
    },
    priceLineColor: accent,
  });
  const volume = chart.addHistogramSeries({ priceScaleId: "volume", priceLineVisible: false, lastValueVisible: false });
  volume.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0.02 } });

  function reset() {
    if (!bars.length) return;
    const last = (bars.at(-1)!.time - bars[0]!.time) / seconds;
    const width = Math.max(12, Math.ceil(scale.width() / 17), Math.min(last + 6, Math.max(40, Math.floor(scale.width() / 5))));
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
      sticks.setData(next.map(stick));
      if (range && previous.length) scale.setVisibleLogicalRange(anchoredRange(range, previous, next, seconds));
      else reset();
    } else {
      for (let i = start; i < next.length; i++) {
        const c = next[i]!;
        if (i < previous.length) volume.update(histogram(c));
        else addVolume(i, (v) => volume.update(v));
        sticks.update(stick(c));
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

type ChartProps = {
  label?: string;
  pool: boolean;
  zh: boolean;
  theme: string;
  onOlder?: () => void;
  loadingOlder?: boolean;
  hasOlder?: boolean;
  gap?: boolean;
} & ({ trades: Trade[]; listing: Listing; candles?: never } | { candles: Candle[]; trades?: never; listing?: never });

export function PriceChart(props: ChartProps) {
  const venue = `${props.listing?.address}:${props.pool}:${props.label}`;
  return <ChartView key={venue} {...props} />;
}

function ChartView({ label, pool, candles, trades, listing, zh, theme, onOlder, loadingOlder, hasOlder, gap }: ChartProps) {
  const points = useMemo(() => trades ? tradePath(trades) : candles.map((c) => ({ ...c, slot: c.time })), [trades, candles]);
  const [selected, setPeriod] = useState<number>();
  const [pro, setPro] = useState(false);
  const [chartError, setChartError] = useState(false);
  const line = useRef<Navigation>(null);
  const [expanded, expand] = useState(false);
  const [hover, select] = useState<number>();
  const frame = useRef<HTMLElement>(null);
  const node = useRef<HTMLDivElement>(null);
  const plot = useRef<Plot | null>(null);
  const saved = useRef<{ seconds: number; range: { from: number; to: number } } | null>(null);
  const periods = availablePeriods(points, !!trades);
  const seconds = Math.max(periods[0]!, selected ?? (trades ? initialPeriod(points) : 60));
  const bars = useMemo(() => pro ? aggregateCandles(points, seconds) : [], [points, seconds, pro]);
  const data = useRef(bars);
  const older = useRef(onOlder);
  const populated = points.length > 0;
  const requestOlder = hasOlder !== false && !loadingOlder ? onOlder : undefined;
  useEffect(() => { older.current = requestOlder; }, [requestOlder]);
  useEffect(() => {
    // Keep the initial resolution stable as the rolling window grows.
    if (pro && points.length > 1 && selected !== seconds) setPeriod(seconds);
  }, [points.length, pro, seconds, selected]);
  useEffect(() => {
    data.current = bars;
    if (bars.length) plot.current?.sync(bars);
  }, [bars]);
  useEffect(() => {
    select(undefined);
    if (!populated || !pro) {
      saved.current = null;
      return;
    }
    let disposed = false;
    setChartError(false);
    void import("lightweight-charts").then((library) => {
      if (disposed || !node.current) return;
      const view = createPlot(node.current, library, seconds, zh, select, () => older.current?.());
      plot.current = view;
      view.sync(data.current);
      if (saved.current?.seconds === seconds) view.scale.setVisibleLogicalRange(saved.current.range);
    }).catch(() => {
      if (!disposed) {
        setChartError(true);
        setPro(false);
      }
    });
    return () => {
      disposed = true;
      const range = plot.current?.scale.getVisibleLogicalRange();
      if (range) saved.current = { seconds, range };
      plot.current?.remove();
      plot.current = null;
    };
  }, [populated, seconds, pro, theme, zh]);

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
  const title = label ?? (pool ? "PancakeSwap V2" : zh ? "OpenFour 内盘曲线" : "OpenFour Curve");
  const expandTitle = expanded ? (zh ? "退出全屏" : "Exit fullscreen") : (zh ? "全屏图表" : "Fullscreen");
  const progress = listing && !pool && !listing.graduated && Number(listing.target) > 0
    ? Math.min(100, Number(listing.raised) / Number(listing.target) * 100) : undefined;
  function zoom(factor: number) {
    if (!pro) return line.current?.zoom(factor);
    const scale = plot.current?.scale;
    const range = scale?.getVisibleLogicalRange();
    if (!range || !scale) return;
    const last = (bars.at(-1)!.time - bars[0]!.time) / seconds;
    const pivot = range.from <= last && range.to >= last ? last : (range.from + range.to) / 2;
    const span = range.to - range.from;
    const duration = Math.max(5, span * factor);
    const from = pivot - (pivot - range.from) * duration / span;
    scale.setVisibleLogicalRange({ from, to: from + duration });
  }
  return (
    <section ref={frame} className={`price-chart${expanded ? " is-expanded" : ""}`} aria-label={title}>
      <div className="price-controls">
        <div className="price-modes" role="group" aria-label={zh ? "图表模式" : "Chart type"}>
          <button type="button" aria-pressed={!pro} onClick={() => setPro(false)}>
            <Icon name="chart-line" />{zh ? "价格走势" : "Price"}
          </button>
          <button type="button" aria-pressed={pro} onClick={() => setPro(true)}>
            <Icon name="chart-candlestick" />{zh ? "专业 K 线" : "Candles"}
          </button>
        </div>
        {trades && !pro && populated && <div className="price-legend">
          <span data-side="buy">{zh ? "买入" : "Buy"}</span><span data-side="sell">{zh ? "卖出" : "Sell"}</span>
        </div>}
        <div className="price-tools">
          {points.length > 1 && <>
            <button type="button" aria-label={zh ? "缩小" : "Zoom out"} onClick={() => zoom(1.65)}>−</button>
            <button type="button" aria-label={zh ? "放大" : "Zoom in"} onClick={() => zoom(0.6)}><Icon name="plus" /></button>
          </>}
          <button type="button" title={expandTitle} aria-label={expandTitle} onClick={() => {
            if (!expanded) void frame.current?.requestFullscreen?.().catch(() => expand(true));
            expand(!expanded);
          }}>
            <Icon name={expanded ? "x" : "expand"} />
          </button>
        </div>
      </div>
      {chartError && <div className="price-gap" role="alert">
        {zh ? "K 线加载失败，已切换为价格走势。点击「专业 K 线」可重试。" : "Candles unavailable. Showing price data. Select Candles to retry."}
      </div>}
      {!populated ? <div className="chart price-empty">
        <Icon name="chart-line" size={28} />
        <strong>{zh ? "暂无成交" : "No trades yet"}</strong>
        {zh ? "当前区块范围内暂无成交，成交后将自动更新" : "No trades in this block range. Prices update after execution."}
      </div> : !pro ? <TransactionPath points={points} navigation={line} zh={zh} older={requestOlder} /> : <>
        <div className="price-periods" role="group" aria-label={zh ? "K 线周期" : "Interval"}>
          {periods.map((sec) => <button type="button" key={sec} aria-pressed={seconds === sec} onClick={() => setPeriod(sec)}>
            {intervalLabel(sec)}
          </button>)}
        </div>
        <div className="price-readout price-ohlc" data-side={active && (active.close >= active.open ? "buy" : "sell")}>
          {timestamp !== undefined && <time>{new Date(timestamp * 1000).toLocaleString(zh ? "zh-CN" : "en-GB", { hourCycle: "h23" })}</time>}
          {(["open", "high", "low", "close", "volume"] as const).map((key, index) => (
            <span key={key}>{(zh ? "开高低收量" : "OHLCV")[index]} <b title={String(active?.[key] ?? "")}>
              {active ? formatQuote(active[key], key === "volume" ? 5 : 9) : "—"}
            </b></span>
          ))}
        </div>
        <div className="chart" ref={node} />
      </>}
      <div className="price-footer">
        <span>{title}</span>
        {trades && populated && <span>{points.length} {zh ? "笔成交" : "trades"}</span>}
        {progress !== undefined && <span className="price-progress" title={`${listing!.raised} / ${listing!.target} BNB`}>
          {zh ? "毕业进度" : "Graduation"}<i><i style={{ width: `${progress}%` }} /></i>{progress > 0 && progress < 0.01 ? "<0.01" : Number(progress.toFixed(2))}%
        </span>}
        {gap && <span className="price-gap" role="status">{zh ? "历史数据不完整" : "Incomplete history"}</span>}
        {onOlder && (hasOlder !== false || loadingOlder) && (
          <button type="button" disabled={!requestOlder} onClick={requestOlder}>
            <Icon name="history" size={14} />
            {loadingOlder ? (zh ? "加载中…" : "Loading…") : (zh ? "更早成交" : "Older trades")}
          </button>
        )}
        {populated && <button className="price-reset" type="button" onClick={() => { select(undefined); plot.current?.reset(); line.current?.reset(); }}>
          <Icon name="arrow-right" size={14} />{zh ? "回到最新" : "Latest"}
        </button>}
      </div>
    </section>
  );
}
