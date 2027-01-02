// Shared market/terminal display primitives and polling hook for 0xcat.
import { useEffect, useRef, useState } from "react";
import { isAddress, type Address } from "viem";
import { Icon } from "./UI.js";
import { StarNova } from "./ControlMotion.js";
import type { Detail, Listing, Snapshot } from "../lib/spot.js";

export const short = (a: string) => a.slice(0, 6) + "…" + a.slice(-4);
export const fmt = (value: number | string, precision = 5) =>
  Number(value).toLocaleString("en-US", { maximumSignificantDigits: precision });
export const time = (t: number) => new Date(t * 1000).toLocaleTimeString("zh-CN", { hour12: false });
export const tokenUrl = (a: string) => "#/bsc/" + a;

export const starsKey = "0xcat.bsc.watch";

export function readStars(key = starsKey): Address[] {
  try {
    const stars: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(stars)
      ? stars.filter((a) => typeof a === "string" && isAddress(a)).slice(0, 80)
      : [];
  } catch {
    return [];
  }
}

export function useRead<T>(path: string, interval: number, delay = 0, retain = false) {
  const [state, set] = useState<{ path: string; error?: string; data?: T }>({ path: "" });
  const [revision, refresh] = useState(0);
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    let timer: number;
    async function load() {
      try {
        const response = await fetch("/api/spot/" + path, {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(22000)]),
        });
        if (response.status === 404) throw new Error("unsupported");
        if (response.status === 429) throw new Error("busy");
        if (response.status === 422) throw new Error("unavailable");
        if (!response.ok) throw new Error("read");
        const data: T = await response.json();
        if (!controller.signal.aborted) set({ path, data });
      } catch (e) {
        if (!controller.signal.aborted)
          set((prev) => ({
            path,
            data: retain && path === prev.path ? prev.data : undefined,
            error:
              e instanceof Error && e.message === "unsupported"
                ? "不支持该交易对：仅支持 Four.meme Classic / OpenFour 的 18 位小数 BNB 交易对（含毕业后有流动性的 PCS V2 / WBNB 池）。"
                : e instanceof Error && e.message === "busy" ? "请求较多，稍后自动重试。"
                : e instanceof Error && e.message === "unavailable" ? "当前金额暂无可用报价，请调整数量。"
                : e instanceof Error && e.name === "TimeoutError" ? "读取超时，稍后自动重试。"
                : path.startsWith("quote/") ? "最新报价暂时不可用，请重试。"
                : "行情更新失败，稍后自动重试。",
          }));
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(load, interval);
      }
    }
    timer = window.setTimeout(load, delay);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [path, revision, delay, interval, retain]);
  return {
    data: state.path === path ? state.data : undefined,
    error: state.path === path ? state.error : undefined,
    retry: () => refresh((r) => r + 1),
  };
}

export type Watch = { stars: Address[]; toggle: (a: Address) => void };

export type Draft = {
  token: Address;
  wallet?: Address;
  venue: Detail["venue"];
  input: string;
  buy: boolean;
  bps: number;
  symbol: string;
};

export type TradeReturn = { draft?: Draft; remember: (next: Draft) => void; startSell: boolean };

export function Face({ row }: { row: Listing }) {
  const [failed, fail] = useState<string>();
  const src = row.image;
  if (src && src !== failed)
    return (
      <img
        className="cat-face"
        src={src}
        alt=""
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => fail(src)}
      />
    );
  const hue = parseInt(row.address.slice(2, 6), 16) % 360;
  const bits = parseInt(row.address.slice(-6), 16);
  let tiles = "";
  for (let i = 0; i < 15; i++) {
    if (!(bits & (1 << i)) && i !== 8) continue;
    const x = i % 3, y = Math.floor(i / 3);
    tiles += `M${x + 1} ${y + 1}h.9v.9h-.9z`;
    if (x < 2) tiles += `M${5 - x} ${y + 1}h.9v.9h-.9z`;
  }
  return (
    <span className="cat-face" style={{ "--h": hue } as React.CSSProperties} title="暂无代币图片 · 按合约地址生成图标">
      <svg width="100%" height="100%" viewBox="0 0 7 7" aria-hidden><path d={tiles} fill="currentColor" /></svg>
    </span>
  );
}

export function Token({ row, showSource = false }: { row: Listing; showSource?: boolean }) {
  return (
    <span className="cat-token">
      <Face row={row} />
      <span>
        <span className="cat-token-head">
          <bdi>{row.symbol || row.name}</bdi>
          {showSource && (
            <em className={"cat-tag" + (row.source === "OpenFour" ? " cat-tag-open" : "")}>
              {row.source}
            </em>
          )}
          {row.created && <em className="cat-new" title="当前区块窗口内发行">新</em>}
        </span>
        <small title={row.launchedAt ? `${row.name} · ${new Date(row.launchedAt * 1000).toLocaleString("zh-CN")} 发行` : row.name}>
          {row.name !== row.symbol && <span className="cat-token-name">{row.name} · </span>}
          {short(row.address)}
        </small>
      </span>
    </span>
  );
}

export function Spark({ points }: { points: number[] }) {
  if (points.length < 2) return <span className="cat-spark">—</span>;
  const min = Math.min(...points),
    max = Math.max(...points);
  const coords = points
    .map((p, i) =>
      [(i * 92) / (points.length - 1), max === min ? 15 : 27 - ((p - min) / (max - min)) * 24].join(","),
    )
    .join(" ");
  return (
    <span className="cat-spark">
      <svg width="94" height="30" viewBox="-1 0 94 30" aria-label="近期成交价格">
        <polyline
          fill="none"
          strokeWidth="1.8"
          strokeLinejoin="round"
          stroke={points.at(-1)! >= points[0]! ? "var(--good)" : "var(--bad)"}
          points={coords}
        />
      </svg>
    </span>
  );
}

export function Progress({ row }: { row: Listing }) {
  if (row.graduated) return <span className="cat-good">已毕业</span>;
  const pct = Number(row.target) > 0 ? Math.min(100, (Number(row.raised) / Number(row.target)) * 100) : 0;
  return (
    <span className="cat-progress" title={row.raised + " / " + row.target + " BNB"}>
      <span>
        <i style={{ width: pct + "%" }} />
      </span>
      {pct > 0 && pct < 0.01 ? "<0.01" : Number(pct.toFixed(2))}%
    </span>
  );
}

export function Price({ value }: { value: string | null }) {
  const node = useRef<HTMLSpanElement>(null);
  const previous = useRef(value);
  useEffect(() => {
    const old = previous.current;
    previous.current = value;
    if (!old || !value || Number(old) === Number(value) || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const up = Number(value) > Number(old);
    node.current?.animate([
      { color: up ? "var(--good)" : "var(--bad)", backgroundColor: up ? "#22cc942b" : "#f564732b" },
      { backgroundColor: "transparent" },
    ], { duration: 900, easing: "ease-out" });
  }, [value]);
  if (value == null) return <>—</>;
  const [, zeros, digits] =
    Number(value)
      .toFixed(18)
      .match(/^0\.(0{4,})([1-9]\d*)$/) ?? [];
  return (
    <span ref={node} title={value + " BNB"}>
      {zeros && digits ? <>0.0<sub>{zeros.length}</sub>{digits.slice(0, 5)}</> : fmt(value)}
    </span>
  );
}

export function Star({ address, watch }: { address: Address; watch: Watch }) {
  const active = watch.stars.includes(address);
  const [burst, showBurst] = useState(false);
  return (
    <button
      type="button"
      className={"cat-star" + (active ? " active" : "")}
      aria-label={active ? "取消自选" : "加入自选"}
      aria-pressed={active}
      onClick={() => {
        watch.toggle(address);
        showBurst(!active && !matchMedia("(prefers-reduced-motion: reduce)").matches);
      }}
    >
      <Icon name="star" size={17} />
      {active && burst && <StarNova finish={() => showBurst(false)} />}
    </button>
  );
}

export function Sync({ data }: { data: Pick<Snapshot, "timestamp" | "to" | "from" | "stale" | "partial"> }) {
  const [now, tick] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => tick(Date.now()), 5000);
    return () => clearInterval(t);
  }, []);
  const late = data.stale || now - data.timestamp * 1000 > 60000;
  return (
    <span className={"cat-sync" + (late || data.partial ? " is-late" : "")} title={"BSC #" + data.from + " – #" + data.to}>
      <i />
      {late ? "数据延迟 · " : data.partial ? "部分行情 · " : ""}#{data.to} · {time(data.timestamp)}
    </span>
  );
}

export function Notice({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div role="alert" className="cat-alert">
      {message}
      <button onClick={retry}>
        <Icon name="refresh-cw" />
        重试
      </button>
    </div>
  );
}

export function Waiting() {
  return (
    <div className="cat-loading" role="status">
      正在读取 BSC 主网…
      {[1, 2, 3, 4, 5].map((i) => (
        <div key={i} />
      ))}
    </div>
  );
}

export function Change({ value }: { value: number | null }) {
  return (
    <span className={value === null || value === 0 ? "" : value > 0 ? "cat-good" : "cat-bad"}>
      {value === null ? "—" : (value > 0 ? "+" : "") + fmt(value, 4) + "%"}
    </span>
  );
}
