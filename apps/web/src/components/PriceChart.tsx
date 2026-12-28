import { useEffect, useRef, useState } from "react";
import type { UTCTimestamp } from "lightweight-charts";
import type { Candle } from "../lib/marketApi.js";
import { Icon } from "./UI.js";

export function PriceChart({
  label,
  pool,
  candles,
  zh,
  theme,
}: {
  label?: string;
  pool: boolean;
  candles: Candle[];
  zh: boolean;
  theme: string;
}) {
  const [period, set] = useState(label ? 5 : 60);
  const [line, mode] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const encoded = JSON.stringify(candles);

  useEffect(() => {
    const node = ref.current;
    if (!node || !candles.length) return;
    let disposed = false;
    let cleanup = () => {};

    void import("lightweight-charts").then(({ createChart }) => {
      if (disposed) return;
      const styles = getComputedStyle(document.body);
      const grid = { color: styles.getPropertyValue("--line") };
      const chart = createChart(node, {
        autoSize: true,
        layout: {
          background: { color: styles.getPropertyValue("--card") },
          textColor: styles.getPropertyValue("--muted"),
        },
        grid: { vertLines: grid, horzLines: grid },
        ...(label ? {localization:{timeFormatter:(t:number)=>new Date(t*1000).toLocaleString("zh-CN",{hour12:false})}} : {}),
        timeScale: {
          timeVisible: true,
          secondsVisible: period < 60,
          ...(label ? {tickMarkFormatter: (t: number) => new Date(t * 1000).toLocaleTimeString("zh-CN", { hour12:false, hour:"2-digit", minute:"2-digit", second:period<60?"2-digit":undefined })} : {}),
          barSpacing: 12,
          rightOffset: 4,
        },
      });
      cleanup = () => chart.remove();

      const map = new Map<number, Candle>();
      for (const c of candles) {
        const time = Math.floor(c.time / period) * period;
        const v = map.get(time);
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
            : { ...c, time }
        );
      }

      const points = Array.from(map.values())
        .sort((a, b) => a.time - b.time)
        .map((c) => ({ ...c, time: c.time as UTCTimestamp }));

      const style = {
        priceFormat: { type: "price" as const, precision: 10, minMove: 1e-10 },
      };

      const series = line
        ? chart.addAreaSeries({
            ...style,
            lineColor: "#7364ef",
            topColor: "#7969ec44",
            bottomColor: "#7969ec00",
          })
        : chart.addCandlestickSeries({ ...style, borderVisible: false });

      series.setData(points.map((c) => ({ ...c, value: c.close })) as never);
      series.priceScale().applyOptions({ scaleMargins: { top: 0.1, bottom: 0.26 } });

      const vols = chart.addHistogramSeries({
        priceScaleId: "volume",
        priceLineVisible: false,
        lastValueVisible: false,
      });
      vols.priceScale().applyOptions({ scaleMargins: { top: 0.83, bottom: 0 } });
      vols.setData(
        points.map((c) => ({
          value: c.volume,
          time: c.time,
          color: c.close >= c.open ? "#19bc8966" : "#f4607366",
        }))
      );

      if (points.length > 2) {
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
          {(label ? [5, 15, 30, 60, 300] : [60, 300, 900, 3600, 14400]).map((sec, i) => (
            <button
              type="button"
              key={sec}
              className={period === sec ? "selected" : ""}
              onClick={() => set(sec)}
            >
              {(label ? ["5s","15s","30s","1m","5m"] : ["1m", "5m", "15m", "1h", "4h"])[i]}
            </button>
          ))}
        </div>
        <div className="row">
          <small>{label ?? (pool ? "PancakeSwap V2" : zh ? "OpenFour 内盘曲线" : "OpenFour Curve")}</small>
          <button
            type="button"
            className="gray mini"
            onClick={() => mode((v) => !v)}
            title={line ? "Candles" : "Line"}
          >
            <Icon name={line ? "chart-candlestick" : "chart-line"} size={14} />
          </button>
        </div>
      </div>
      <div className="chart" ref={ref}>
        {!candles.length && (
          <div className="empty" style={{ padding: "84px 16px" }}>
            <Icon name="chart-line" size={28} />
            <p>{label ? "当前区块范围内暂无成交" : zh ? "暂无公开成交记录，结算成交后自动生成真实 K 线。" : "No on-chain trades yet. Live candles appear once settlement executes."}</p>
          </div>
        )}
      </div>
    </>
  );
}
