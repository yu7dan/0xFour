import { useId, useState } from "react";
import { fmt, Price } from "../components/SpotShared";

export function Chart({ points, mini = false }: { points: number[]; mini?: boolean }) {
  const id = useId();
  const [cursor, setCursor] = useState<number>();
  if (points.length < 2)
    return mini ? (
      <small>—</small>
    ) : (
      <div className="no-chart">
        {points.length ? <>首笔成交 <Price value={String(points[0])} /> BNB · 等待下一笔成交</> : "等待首笔成交"}
      </div>
    );
  const low = Math.min(...points),
    high = Math.max(...points);
  const end = points.length - 1;
  const x = (i: number) => (i / end) * 100;
  const y = (i: number) => (low === high ? 50 : 90 - ((points[i]! - low) / (high - low)) * 80);
  const path = "M" + points.map((_, i) => `${x(i)},${y(i)}`).join("L");
  const color = points[end]! >= points[0]! ? "positive" : "negative";
  const index = Math.max(0, Math.min(cursor ?? end, end));
  const price = fmt(points[index]!, 6);
  return (
    <div className={(mini ? "mini " : "graph ") + color}>
      <div
        className="plot"
        tabIndex={mini ? undefined : 0}
        role={mini ? "img" : "slider"}
        aria-label="近期成交价"
        aria-valuemin={mini ? undefined : 1}
        aria-valuemax={mini ? undefined : points.length}
        aria-valuenow={mini ? undefined : index + 1}
        aria-valuetext={mini ? undefined : price + " BNB"}
        onPointerMove={
          mini
            ? undefined
            : (e) => {
                const box = e.currentTarget.getBoundingClientRect();
                setCursor(Math.max(0, Math.round(((e.clientX - box.left) / box.width) * end)));
              }
        }
        onPointerDown={
          mini
            ? undefined
            : (e) =>
                setCursor(
                  Math.round(
                    ((e.clientX - e.currentTarget.getBoundingClientRect().left) /
                      e.currentTarget.clientWidth) *
                      end,
                  ),
                )
        }
        onPointerLeave={(e) => {
          if (e.pointerType !== "touch") setCursor(undefined);
        }}
        onBlur={() => setCursor(undefined)}
        onKeyDown={
          mini
            ? undefined
            : (e) => {
                if (["ArrowLeft", "ArrowRight"].includes(e.key)) {
                  e.preventDefault();
                  setCursor(Math.max(0, Math.min(end, index + (e.key === "ArrowLeft" ? -1 : 1))));
                }
              }
        }
      >
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
          <defs>
            <linearGradient id={id} x2="0" y2="1">
              <stop stopColor="currentColor" stopOpacity=".23" />
              <stop offset="1" stopColor="currentColor" stopOpacity=".01" />
            </linearGradient>
          </defs>
          <path d={path + "V100H0Z"} fill={`url(#${id})`} />
          <path
            d={path}
            stroke="currentColor"
            strokeWidth={mini ? 1.7 : 2.6}
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
            fill="none"
          />
        </svg>
        {!mini && (
          <>
            <i style={{ left: x(index) + "%", top: y(index) + "%" }} />
            {cursor != null && (
              <aside style={{ left: x(index) + "%", transform: `translateX(-${x(index)}%)` }}>
                第 {index + 1} 笔 · {price} BNB
              </aside>
            )}
          </>
        )}
      </div>
      {!mini && (
        <footer>
          <span>近 {points.length} 笔成交</span>
          <span>
            <Price value={String(low)} /> – <Price value={String(high)} /> BNB
          </span>
        </footer>
      )}
    </div>
  );
}
