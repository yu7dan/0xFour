import { useEffect, useRef, useState } from "react";
import type { UTCTimestamp } from "lightweight-charts";
import { Candle } from "@/lib/api";
import { Icon } from "./UI";
export function PriceChart({
  pool,
  candles,
  zh,
  theme,
}: {
  pool: boolean;
  candles: Candle[];
  zh: boolean;
  theme: string;
}) {
  const [period, set] = useState(60),
    [line, mode] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const encoded = JSON.stringify(candles);
  useEffect(() => {
    const node = ref.current;
    if (!node || !candles.length) return;
    let disposed = false,
      cleanup = () => {};
    import("lightweight-charts").then(({ createChart }) => {
      if (disposed) return;
      const styles = getComputedStyle(document.body),
        grid = { color: styles.getPropertyValue("--line") };
      const chart = createChart(node, {
        autoSize: true,
        layout: {
          background: { color: styles.getPropertyValue("--card") },
          textColor: styles.getPropertyValue("--muted"),
        },
        grid: { vertLines: grid, horzLines: grid },
        timeScale: {
          timeVisible: true,
          secondsVisible: false,
          barSpacing: 12,
          rightOffset: 4,
        },
      });
      cleanup = () => chart.remove();
      const map = new Map<number, Candle>();
      for (const c of candles) {
        const time = Math.floor(c.time / period) * period,
          v = map.get(time);
        map.set(
          time,
          v
            ? {
                time,
                open: v.open,
                close: c.close,
                high: Math.max(v.high, c.high),
                low: Math.min(v.low, c.low),
                volume: v.volume + c.volume,
              }
            : { ...c, time },
        );
      }
      const points = Array.from(map.values()).map((c) => ({
        ...c,
        time: c.time as UTCTimestamp,
      }));
      const style = {
        priceFormat: { type: "price" as const, precision: 10, minMove: 1e-10 },
      };
      const s = line
        ? chart.addAreaSeries({
            ...style,
            lineColor: "#7364ef",
            topColor: "#7969ec44",
            bottomColor: "#7969ec00",
          })
        : chart.addCandlestickSeries({ ...style, borderVisible: false });
      s.setData(points.map((c) => ({ ...c, value: c.close })));
      s.priceScale().applyOptions({ scaleMargins: { top: 0.1, bottom: 0.26 } });
      const vols = chart.addHistogramSeries({
        priceScaleId: "volume",
        priceLineVisible: false,
        lastValueVisible: false,
      });
      vols
        .priceScale()
        .applyOptions({ scaleMargins: { top: 0.83, bottom: 0 } });
      vols.setData(
        points.map((c) => ({
          value: c.volume,
          time: c.time,
          color: c.close >= c.open ? "#19bc8966" : "#f4607366",
        })),
      );
      if (points.length > 8) {
        chart.timeScale().fitContent();
        const resize = new ResizeObserver(() => chart.timeScale().fitContent());
        resize.observe(node);
        cleanup = () => {
          resize.disconnect();
          chart.remove();
        };
      }
    });
    return () => {
      disposed = true;
      cleanup();
    };
  }, [encoded, period, line, theme]);
  return (
    <>
      <div className="between pad">
        <div className="tabs">
          {[60, 300, 900, 3600, 14400].map((sec, i) => (
            <button
              key={sec}
              className={period === sec ? "selected" : ""}
              onClick={() => set(sec)}
            >
              {["1m", "5m", "15m", "1h", "4h"][i]}
            </button>
          ))}
        </div>
        <div className="row">
          <small>BNB</small>
          <button aria-label="Chart type" onClick={() => mode(!line)}>
            <Icon name={line ? "chart-candlestick" : "chart-line"} />
          </button>
        </div>
      </div>
      {candles.length ? (
        <div className="chart" ref={ref} />
      ) : (
        <div className="empty">
          {zh ? "暂无链上成交记录" : "No trades recorded"}
        </div>
      )}
      <div className="between pad small">
        <span>
          {pool
            ? "PancakeSwap V2"
            : zh
              ? "OpenFour 成交记录"
              : "OpenFour trade history"}
        </span>
        <a href="https://www.tradingview.com/" target="_blank" rel="noreferrer">
          TradingView Lightweight Charts™ ↗
        </a>
      </div>
    </>
  );
}
