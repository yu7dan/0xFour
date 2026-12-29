import { reviewMode } from "./lib/review.js";
import { lazy, Suspense, useEffect, useState, type FormEvent } from "react";
import { getAddress, isAddress, type Address } from "viem";
import { Icon } from "./components/UI.js";
import { LoginDialog } from "./components/LoginDialog.js";
import { WalletSummary } from "./components/Assets.js";
import { TradingAccount, useTradingAccount } from "./components/TradingAccount.js";
import { IssueStudio } from "./components/IssueStudio.js";
import { OrderPanel } from "./components/OrderPanel.js";
import { PriceChart } from "./components/PriceChart.js";
import {
  emptySearchState,
  toCandles,
  validAmount,
  type Detail,
  type DexBoard,
  type DexListing,
  type Estimate,
  type Listing,
  type Snapshot,
} from "./lib/spot.js";

const privyId = import.meta.env.VITE_PRIVY_APP_ID?.trim();
const Wallets = privyId ? lazy(() => import("./components/Wallets.js")) : null;
const short = (a: string) => a.slice(0, 6) + "…" + a.slice(-4);
const fmt = (value: number | string, precision = 5) =>
  Number(value).toLocaleString("en-US", { maximumSignificantDigits: precision });
const time = (t: number) => new Date(t * 1000).toLocaleTimeString("zh-CN", { hour12: false });
const tokenUrl = (a: string) => "#/bsc/" + a;
const starsKey = "0xcat.bsc.watch";
function readStars(): Address[] {
  try {
    const stars: unknown = JSON.parse(localStorage.getItem(starsKey) ?? "[]");
    return Array.isArray(stars)
      ? stars.filter((a) => typeof a === "string" && isAddress(a)).slice(0, 80)
      : [];
  } catch {
    return [];
  }
}
function useRead<T>(path: string, interval: number, delay = 0, retain = false) {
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
                : "暂时读不到链上数据，请稍后重试。",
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

function Face({ row }: { row: Listing }) {
  const [failed, fail] = useState("");
  const src = (row as Partial<DexListing>).image;
  if (src && failed !== src)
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
  return (
    <span className="cat-face" style={{ "--h": hue } as React.CSSProperties} aria-hidden>
      {Array.from(row.symbol || row.name || "?")[0]?.toUpperCase()}
    </span>
  );
}
function Token({ row }: { row: Listing }) {
  return (
    <span className="cat-token">
      <Face row={row} />
      <span>
        <bdi>{row.symbol || row.name}</bdi>
        <small title={row.name}>
          {row.name !== row.symbol ? row.name + " · " : ""}
          {short(row.address)}
        </small>
      </span>
    </span>
  );
}
function Spark({ points }: { points: number[] }) {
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
function Progress({ row }: { row: Listing }) {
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
function Price({ value }: { value: string | null }) {
  if (value == null) return <>—</>;
  const [, zeros, digits] =
    Number(value)
      .toFixed(18)
      .match(/^0\.(0{4,})([1-9]\d*)$/) ?? [];
  return zeros && digits ? (
    <span title={value + " BNB"}>
      0.0<sub>{zeros.length}</sub>
      {digits.slice(0, 5)}
    </span>
  ) : (
    <>{fmt(value)}</>
  );
}

type Watch = { stars: Address[]; toggle: (a: Address) => void };
function Star({ address, watch }: { address: Address; watch: Watch }) {
  const active = watch.stars.includes(address);
  return (
    <button
      className={"cat-star" + (active ? " active" : "")}
      aria-label={active ? "取消自选" : "加入自选"}
      aria-pressed={active}
      onClick={() => watch.toggle(address)}
    >
      <Icon name="star" size={17} />
    </button>
  );
}
function Sync({ data }: { data: Pick<Snapshot, "timestamp" | "to" | "from"> }) {
  const [now, tick] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => tick(Date.now()), 5000);
    return () => clearInterval(t);
  }, []);
  const late = now - data.timestamp * 1000 > 60000;
  return (
    <span className={"cat-sync" + (late ? " is-late" : "")} title={"BSC #" + data.from + " – #" + data.to}>
      <i />
      {late ? "数据延迟 · " : ""}#{data.to} · {time(data.timestamp)}
    </span>
  );
}
function Notice({ message, retry }: { message: string; retry: () => void }) {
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
function Waiting() {
  return (
    <div className="cat-loading" role="status">
      正在读取 BSC 主网…
      {[1, 2, 3, 4, 5].map((i) => (
        <div key={i} />
      ))}
    </div>
  );
}
function Tracked({ address, watch }: { address: Address; watch: Watch }) {
  const { data, error } = useRead<Detail>("token/" + address, 30000);
  return (
    <div className="cat-saved">
      <Star address={address} watch={watch} />
      <a href={tokenUrl(address)}>
        {data ? <Token row={data.listing} /> : short(address)}
        <span>{data ? <Price value={data.listing.price} /> : (error ?? "读取中…")}</span>
        <Icon name="chevron-right" />
      </a>
    </div>
  );
}
const dollars = (v: number | null) =>
  v === null ? "—" : "$" + v.toLocaleString("en-US", { notation: "compact", maximumSignificantDigits: 4 });
function Change({ value }: { value: number | null }) {
  return (
    <span className={value === null || value === 0 ? "" : value > 0 ? "cat-good" : "cat-bad"}>
      {value === null ? "—" : (value > 0 ? "+" : "") + fmt(value, 4) + "%"}
    </span>
  );
}
function DexTable({ board, watch, query }: { board: DexBoard; watch: Watch; query: string }) {
  const [rank, sort] = useState<"volume24" | "cap" | "change24">("volume24");
  const rows = board.listings
    .filter((t) => [t.address, t.name, t.symbol].some((v) => v.toLowerCase().includes(query)))
    .sort((a, b) => (b[rank] ?? -Infinity) - (a[rank] ?? -Infinity));
  return (
    <>
      <div className="cat-dex-line">
        <span>
          DEX Screener · {time(board.fetched)} {board.partial ? " · 部分数据延迟" : ""}
        </span>
        <select aria-label="行情排序" value={rank} onChange={(e) => sort(e.target.value as typeof rank)}>
          <option value="volume24">按成交额</option>
          <option value="cap">按市值</option>
          <option value="change24">按涨幅</option>
        </select>
      </div>
      <div className="cat-panel">
        <div className="cat-grid cat-caption cat-dex-grid">
          <span />
          <span>代币 / 合约</span>
          <span>价格 · USD</span>
          <span>24h 涨跌</span>
          <span>市值</span>
          <span>24h 成交额</span>
          <span>市场</span>
          <span />
        </div>
        {rows.map((r) => (
          <div className="cat-grid cat-row cat-dex-grid" key={r.address}>
            <Star address={r.address} watch={watch} />
            <a className="cat-hit" href={tokenUrl(r.address)}>
              <Token row={r} />
            </a>
            <span>{dollars(r.usd)}</span>
            <Change value={r.change24} />
            <span>{dollars(r.cap)}</span>
            <span>{dollars(r.volume24)}</span>
            <span>{r.graduated ? "PCS V2" : "内盘"}</span>
            <Icon name="chevron-right" size={15} />
          </div>
        ))}
        {!rows.length &&
          (() => {
            const empty = emptySearchState(query, false, false, true);
            return (
              <div className="cat-empty">
                <p>{empty.message}</p>
                {empty.address && (
                  <a className="cat-cta" href={tokenUrl(empty.address)}>
                    按合约地址查询 <Icon name="arrow-right" />
                  </a>
                )}
              </div>
            );
          })()}
      </div>
      <p className="cat-footnote">
        DEX Screener 报价样本，每 30 秒刷新。涨跌和成交额按各自交易对统计，缺失项显示为 — 。
      </p>
    </>
  );
}
function DexSummary({ point }: { point: DexListing }) {
  return (
    <div className="cat-dex-summary">
      <span>
        美元价 <b>{dollars(point.usd)}</b>
      </span>
      <span>
        24h 涨跌 <Change value={point.change24} />
      </span>
      <span>
        24h 成交额 <b>{dollars(point.volume24)}</b>
      </span>
      <span>
        市值 <b>{dollars(point.cap)}</b>
      </span>
      {point.graduated && (
        <span>
          流动性 <b>{dollars(point.liquidity)}</b>
        </span>
      )}
      <a href={"https://dexscreener.com/bsc/" + point.pairId} target="_blank" rel="noreferrer">
        DEX Screener <Icon name="arrow-up-right" size={13} />
      </a>
    </div>
  );
}
function MarketBoard({ watch, query, favourites }: { watch: Watch; query: string; favourites: boolean }) {
  const { data, error, retry } = useRead<Snapshot>("markets", 10000, 0, true);
  const [sort, order] = useState<"volume" | "new" | "trades" | "dex">("volume");
  const dex = useRead<DexBoard>(favourites ? "" : "dex", 30000);
  const daily = sort === "dex" && !favourites;
  const byAddr = new Map(dex.data?.listings.map((p) => [p.address, p]));
  const filter = query.trim().toLowerCase();
  const all = data?.listings ?? [];
  const fresh = all.filter((t) => t.created);
  const matches = (r: Listing) => [r.name, r.symbol, r.address].some((v) => v.toLowerCase().includes(filter));
  const rows = all
    .filter((t) => matches(t) && (favourites ? watch.stars.includes(t.address) : sort !== "new" || t.created))
    .sort((a, b) =>
      sort === "dex" ? 0 : sort === "new" ? b.block - a.block : Number(b[sort]) - Number(a[sort]),
    );
  const missing = favourites
    ? watch.stars.filter((a) => !all.some((t) => a === t.address) && a.toLowerCase().includes(filter))
    : [];
  const leader = [...all].sort((a, b) => Number(b.volume) - Number(a.volume))[0];
  const volume = all.reduce((v, t) => v + Number(t.volume), 0);
  const count = all.reduce((v, t) => v + t.trades, 0);
  return (
    <>
      <div className="cat-heading">
        <div>
          <h1>{favourites ? "我的自选" : "市场雷达"}</h1>
          <small>{favourites ? "自选仅保存在本机浏览器" : "Four.meme / OpenFour · BNB 本位"}</small>
        </div>
        {data && <Sync data={data} />}
      </div>
      {error && <Notice message={error} retry={retry} />}
      {!data && !error && <Waiting />}
      {data && !favourites && (
        <>
          <div className="cat-stats">
            <div>
              <Icon name="rocket" size={19} />
              <span>新发行</span>
              <strong>{fresh.length}</strong>
            </div>
            <div>
              <Icon name="activity" size={19} />
              <span>成交笔数</span>
              <strong>{fmt(count)}</strong>
            </div>
            <div>
              <Icon name="bnb" size={19} />
              <span>成交量</span>
              <strong>
                {fmt(volume)} <small>BNB</small>
              </strong>
            </div>
            <div className="cat-leader">
              <Icon name="flame" size={19} />
              <span>成交量领先</span>
              {volume > 0 && leader ? (
                <a href={tokenUrl(leader.address)}>
                  <bdi>{leader.symbol}</bdi>
                  <Icon name="arrow-up-right" />
                </a>
              ) : (
                <strong>—</strong>
              )}
            </div>
          </div>
          <div className="cat-filters">
            {(
              [
                ["volume", "成交量"],
                ["new", "最新发行"],
                ["trades", "最活跃"],
                ["dex", "24h 行情"],
              ] as const
            ).map(([s, label]) => (
              <button key={s} aria-pressed={sort === s} onClick={() => order(s)}>
                {label}
              </button>
            ))}
            <small>上方统计 · 近 {fmt(data.to - data.from + 1)} 区块内盘</small>
          </div>
        </>
      )}
      {daily && dex.error && (
        <Notice message="美元行情暂时不可用，内盘和交易报价可正常查询。" retry={dex.retry} />
      )}
      {daily && !dex.error && !dex.data && <div className="cat-empty">正在核对 DEX Screener 交易对…</div>}
      {daily && dex.data && <DexTable board={dex.data} query={filter} watch={watch} />}
      {!daily && data && (
        <div className="cat-panel">
          <div className="cat-grid cat-caption">
            <span />
            <span>代币 / 合约</span>
            <span>价格 · BNB</span>
            <span>成交量 · BNB</span>
            <span>笔数</span>
            <span className="cat-spark">近期走势</span>
            <span>募资进度</span>
            <span />
          </div>
          {rows.map((row) => (
            <div key={row.address} className="cat-grid cat-row">
              <Star address={row.address} watch={watch} />
              <a className="cat-hit" href={tokenUrl(row.address)}>
                <Token row={byAddr.get(row.address) ?? row} />
              </a>
              <span>
                <Price value={row.price} />
                {byAddr.has(row.address) && (
                  <small className="cat-usd" title="DEX Screener">
                    {dollars(byAddr.get(row.address)!.usd)}
                  </small>
                )}
              </span>
              <span>{fmt(row.volume)}</span>
              <span>{row.trades}</span>
              <Spark points={row.trend} />
              <Progress row={row} />
              <Icon name="chevron-right" size={15} />
            </div>
          ))}
          {missing.map((address) => (
            <Tracked key={address} address={address} watch={watch} />
          ))}
          {rows.length + missing.length === 0 &&
            (() => {
              const empty = emptySearchState(query, !!error, favourites, false);
              return (
                <div className="cat-empty">
                  <p>{empty.message}</p>
                  {empty.address && (
                    <a className="cat-cta" href={tokenUrl(empty.address)}>
                      按合约地址查询 <Icon name="arrow-right" />
                    </a>
                  )}
                </div>
              );
            })()}
        </div>
      )}
      {!daily && (
        <p className="cat-footnote">
          仅统计近期活跃或新发行的 BNB 内盘，最多 80 个。美元参考价来自 DEX Screener。
        </p>
      )}
    </>
  );
}
// Keep editable input only while visiting My assets. Quotes, allowances and
// confirmations are always re-read when the trading screen mounts again.
type Draft = {
  token: Address;
  wallet?: Address;
  venue: Detail["venue"];
  input: string;
  buy: boolean;
  bps: number;
  symbol: string;
};
type TradeReturn = { draft?: Draft; remember: (next: Draft) => void; startSell: boolean };
function Quote({ detail, draft, remember, startSell }: { detail: Detail } & TradeReturn) {
  const { listing: row, venue } = detail;
  const { session } = useTradingAccount();
  const prior =
    draft?.token === row.address && draft.venue === venue && draft.wallet === session?.account
      ? draft
      : undefined;
  const [buy, side] = useState(prior?.buy ?? !startSell);
  const [bps, slip] = useState(prior?.bps ?? 100);
  const [presets, setPresets] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("0xcat.buy-presets") ?? "null");
      if (
        Array.isArray(saved) &&
        saved.length === 4 &&
        saved.every((x) => typeof x === "string" && validAmount(x))
      )
        return saved as string[];
    } catch {
      /* no storage */
    }
    return ["0.01", "0.05", "0.1", "0.5"];
  });
  const [editing, edit] = useState<string[] | null>(null);
  const [input, change] = useState(prior?.input ?? (startSell ? "" : "0.01"));
  useEffect(() => {
    remember({ token: row.address, symbol: row.symbol, venue, wallet: session?.account, input, buy, bps });
  }, [remember, row.address, row.symbol, venue, session?.account, input, buy, bps]);
  const valid = validAmount(input);
  const enabled = venue !== "Unavailable";
  const { data, error, retry } = useRead<Estimate>(
    (reviewMode || !session) && valid && enabled
      ? "quote/" + row.address + "?side=" + (buy ? "buy" : "sell") + "&amount=" + input
      : "",
    12000,
    350,
  );
  const expired = data && Date.now() - data.timestamp * 1000 > 45000;
  const result = data?.venue === venue && !expired ? data : undefined;
  const unitIn = buy ? "BNB" : row.symbol;
  const unitOut = buy ? row.symbol : "BNB";
  const url =
    venue === "PCS V2"
      ? "https://pancakeswap.finance/swap?chain=bsc&" +
        (buy ? "outputCurrency" : "inputCurrency") +
        "=" +
        row.address
      : "https://four.meme/token/" + row.address;
  return (
    <div className="cat-panel cat-quote">
      <div className="cat-line">
        <h2>交易</h2>
        <small>{enabled ? venue : "暂停报价"}</small>
      </div>
      {enabled ? (
        <>
          <div className="cat-sides">
            {[true, false].map((b) => (
              <button
                key={String(b)}
                aria-pressed={buy === b}
                onClick={() => {
                  if (b !== buy) {
                    side(b);
                    change(b ? "0.01" : "10000");
                    edit(null);
                  }
                }}
              >
                {b ? "买入" : "卖出"}
              </button>
            ))}
          </div>
          <label>
            支付数量
            <div className="cat-value">
              <input
                aria-label="支付数量"
                value={input}
                maxLength={39}
                inputMode="decimal"
                onChange={(e) => change(e.target.value.trim())}
              />
              <strong>{unitIn}</strong>
            </div>
          </label>
          {editing ? (
            <div className="cat-preset-editor">
              {editing.map((x, i) => (
                <input
                  aria-label={"快捷金额 " + (i + 1)}
                  inputMode="decimal"
                  key={i}
                  value={x}
                  maxLength={39}
                  onChange={(e) => edit(editing.map((v, n) => (i === n ? e.target.value.trim() : v)))}
                />
              ))}
              <button onClick={() => edit(null)}>取消</button>
              <button
                disabled={!editing.every(validAmount) || new Set(editing).size !== 4}
                onClick={() => {
                  setPresets(editing);
                  edit(null);
                  try {
                    localStorage.setItem("0xcat.buy-presets", JSON.stringify(editing));
                  } catch {
                    /* this visit only */
                  }
                }}
              >
                保存快捷金额
              </button>
            </div>
          ) : (
            <div className="cat-presets">
              {(buy ? presets : ["1000", "10000", "100000", "1000000"]).map((v) => (
                <button key={v} onClick={() => change(v)}>
                  {buy ? v : Number(v).toLocaleString("en-US")}
                </button>
              ))}
              {buy && (
                <button title="编辑快捷金额" aria-label="编辑快捷金额" onClick={() => edit([...presets])}>
                  <Icon name="sliders-horizontal" size={14} />
                </button>
              )}
            </div>
          )}
          {(reviewMode || !session) && (
            <>
              <div className="cat-output" aria-live="polite">
                预计收到
                <strong>
                  {result ? fmt(result.output, 9) : "—"} <small>{unitOut}</small>
                </strong>
              </div>
              {!valid ? (
                <small>输入大于 0 的数量，最多 18 位小数。</small>
              ) : error || expired || (data && !result) ? (
                <Notice message={expired ? "报价已过期" : "当前数量无法报价"} retry={retry} />
              ) : result ? (
                <>
                  <div className="cat-line">
                    <small>预计支付</small>
                    <span>
                      {fmt(result.input, 7)} {unitIn}
                    </span>
                  </div>
                  {result.tax !== undefined && (
                    <div className="cat-line">
                      <small>{buy ? "买入" : "卖出"}税 · 已计入估算</small>
                      <span>{result.tax}%</span>
                    </div>
                  )}
                  {result.fee !== undefined && (
                    <div className="cat-line">
                      <small>协议费 · 已计入</small>
                      {fmt(result.fee)} BNB
                    </div>
                  )}
                  <Sync data={{ timestamp: result.timestamp, from: result.block, to: result.block }} />
                </>
              ) : (
                <small>读取最新报价…</small>
              )}
            </>
          )}
          {reviewMode ? (
            <small>仅供试算，预览期间不会提交订单。</small>
          ) : (
            <>
              <OrderPanel
                token={row.address}
                source={row.source}
                venue={venue}
                symbol={row.symbol}
                input={input}
                valid={valid}
                bps={bps}
                slip={slip}
                buy={buy}
                change={change}
              />
              <a className="cat-external" href={url} rel="noopener noreferrer" target="_blank">
                在 {venue === "PCS V2" ? "PancakeSwap" : "Four.meme"} 打开{" "}
                <Icon name="arrow-up-right" size={14} />
              </a>
            </>
          )}
        </>
      ) : (
        <p>当前内盘不可交易或未找到有流动性的 BNB / PCS V2 池。</p>
      )}
    </div>
  );
}
function Terminal({ address, watch, ...trade }: { address: Address; watch: Watch } & TradeReturn) {
  const { data, error, retry } = useRead<Detail>("token/" + address, 10000, 0, true);
  const [copied, copy] = useState(false);
  const { activities } = useTradingAccount();
  const last = activities.find((a) => a.token === address);
  useEffect(() => {
    if (last?.status === "confirmed") retry();
  }, [last?.status, last?.hash]);
  const row = data?.listing;
  const daily = useRead<DexBoard>("dex", 30000);
  const point = daily.data?.listings.find(
    (t) =>
      t.address === address &&
      (data?.pair ? t.pairId === data.pair.toLowerCase() : !row?.graduated && !t.graduated),
  );
  return (
    <>
      <div className="cat-heading">
        <a href="#/">
          <Icon name="arrow-left" /> 市场雷达
        </a>
        {data && <Sync data={data} />}
      </div>
      {error && <Notice message={error} retry={retry} />}
      {!error && !data && <Waiting />}
      {data && row && (
        <>
          <div className="cat-panel cat-summary">
            <Token row={point ?? row} />
            <Star watch={watch} address={address} />
            <button
              aria-label="复制合约地址"
              title={address}
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(address);
                  copy(true);
                  setTimeout(() => copy(false), 1500);
                } catch {
                  window.prompt("合约地址", address);
                }
              }}
            >
              <Icon name={copied ? "check" : "copy"} />
            </button>
            <a
              aria-label="查看合约"
              href={"https://bscscan.com/token/" + address}
              target="_blank"
              rel="noopener noreferrer"
            >
              <Icon name="external-link" />
            </a>
            <span className="cat-mainprice">
              <Price value={row.price} /> <small>BNB</small>
            </span>
            <Progress row={row} />
          </div>
          {point && <DexSummary point={point} />}
          <div className="cat-trade">
            <div className="cat-panel cat-plot">
              <PriceChart
                label={data.pair ? "PCS V2 / BNB" : row.source + " / BNB"}
                pool={!!data.pair}
                zh
                theme="dark"
                candles={toCandles(data.history)}
              />
            </div>
            <Quote key={data.venue} detail={data} {...trade} />
            <div className="cat-panel cat-history">
              <div className="cat-line">
                <h2>最近成交</h2>
                <small>
                  近 {fmt(data.to - data.from + 1)} 个区块 · {row.trades} 笔
                </small>
              </div>
              <div className="cat-deal cat-caption">
                <span>时间</span>
                <span>方向</span>
                <span>代币数量</span>
                <span>成交额 · BNB</span>
                <span />
              </div>
              {data.history.map((t) => (
                <a
                  className="cat-deal"
                  key={t.tx + t.index}
                  href={"https://bscscan.com/tx/" + t.tx}
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  <span>{time(t.time)}</span>
                  <span className={t.buy ? "cat-good" : "cat-bad"}>{t.buy ? "买入" : "卖出"}</span>
                  <span>{fmt(t.amount)}</span>
                  <span>{fmt(t.bnb)}</span>
                  <Icon name="arrow-up-right" size={14} />
                </a>
              ))}
              {!row.trades && <p className="cat-empty">当前区块范围内暂无成交</p>}
            </div>
          </div>
        </>
      )}
    </>
  );
}
export function Spot({ hash }: { hash: string }) {
  return (
    <TradingAccount>
      <MarketApp hash={hash} />
    </TradingAccount>
  );
}
function MarketApp({ hash }: { hash: string }) {
  const { session, activities, member } = useTradingAccount();
  const [stars, setStars] = useState(readStars);
  const [query, search] = useState("");
  const token = hash.split("/")[2] ?? "";
  const address = hash.startsWith("#/bsc/") && isAddress(token) ? getAddress(token) : undefined;
  const issuing = hash === "#/issue";
  const account = hash === "#/wallet";
  const [draft, remember] = useState<Draft>();
  const [back, setBack] = useState<{ href: string; label: string }>();
  useEffect(() => {
    if (account) return;
    remember((prev) =>
      address && prev?.token === address && prev.wallet === session?.account ? prev : undefined,
    );
    setBack(
      issuing
        ? { href: "#/issue", label: "返回发币" }
        : address
          ? { href: tokenUrl(address), label: "返回交易" }
          : undefined,
    );
  }, [account, issuing, address, session?.account]);
  useEffect(() => {
    if (account && draft?.wallet !== session?.account) remember(undefined);
  }, [account, draft?.wallet, session?.account]);
  const [issueOpened, openIssue] = useState(issuing);
  useEffect(() => {
    if (issuing) openIssue(true);
  }, [issuing]);
  const [login, setLogin] = useState<"closed" | "choose" | "email" | "wallet">("closed");
  const [authLoaded, loadAuth] = useState(() => {
    try {
      return (
        localStorage.getItem("0xcat.accountSession") === "1" ||
        sessionStorage.getItem("0xcat.emailSession") === "1"
      );
    } catch {
      return false;
    }
  });
  useEffect(() => {
    if (session || member) setLogin("closed");
  }, [session, member]);
  const favourites = hash === "#/watch";
  useEffect(() => {
    document.documentElement.dataset.theme = "dark";
    document.documentElement.lang = "zh-CN";
  }, []);
  useEffect(() => {
    try {
      localStorage.setItem(starsKey, JSON.stringify(stars));
    } catch {
      /* in-memory only */
    }
  }, [stars]);
  const watch = {
    stars,
    toggle: (a: Address) =>
      setStars((list) => (list.includes(a) ? list.filter((x) => x !== a) : [a, ...list].slice(0, 80))),
  };
  function submit(e: FormEvent) {
    e.preventDefault();
    if (isAddress(query.trim())) {
      location.hash = tokenUrl(getAddress(query.trim()));
      search("");
    } else location.hash = "#/";
  }
  return (
    <div className="cat">
      {reviewMode && (
        <div className="cat-review">
          <strong>内部预览</strong>可登录看行情。请勿充值，交易和发行已关闭。
        </div>
      )}
      <div className="cat-bar">
        <div>
          <a className="cat-brand" href="#/" onClick={() => search("")}>
            <img src="/orbit-cat.svg" alt="" width="36" height="36" />
            0xcat
          </a>
          <a
            href="#/"
            aria-current={!issuing && !address && !favourites && !account ? "page" : undefined}
            onClick={() => search("")}
          >
            市场
          </a>
          <a href="#/watch" aria-current={favourites ? "page" : undefined} onClick={() => search("")}>
            自选
          </a>
          <a href="#/issue" aria-current={issuing ? "page" : undefined}>
            发币
          </a>
          <form onSubmit={submit}>
            <Icon name="search" />
            <input
              type="search"
              aria-label="搜索"
              placeholder="搜索代币或粘贴合约地址"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
            {isAddress(query.trim()) && (
              <button>
                查询 <Icon name="arrow-right" />
              </button>
            )}
          </form>
          <span>
            <Icon name="bnb" />
            BSC 主网
          </span>
          {session || member ? (
            <a className="cat-cta" href="#/wallet" aria-current={account ? "page" : undefined}>
              <Icon name="wallet" size={16} />
              {session ? short(session.account) : "我的资产"}
              {activities.some((a) => a.status === "pending") ? " · 确认中" : ""}
            </a>
          ) : (
            <button
              className="cat-cta cat-login-trigger"
              aria-haspopup="dialog"
              onClick={() => setLogin("choose")}
            >
              登录
            </button>
          )}
        </div>
      </div>
      {login !== "closed" && !member && !session && (
        <LoginDialog
          close={() => setLogin("closed")}
          loading={login !== "choose"}
          start={
            Wallets
              ? (method) => {
                  loadAuth(true);
                  setLogin(method);
                }
              : undefined
          }
        />
      )}
      <div className="cat-wrap">
        {(account || authLoaded) && (
          <WalletSummary
            active={account}
            back={
              back && draft && back.href === tokenUrl(draft.token)
                ? { ...back, label: "返回 " + draft.symbol + " 交易" }
                : back
            }
          >
            {Wallets && authLoaded && (
              <Suspense fallback={<Waiting />}>
                <Wallets
                  appId={privyId}
                  requested={login === "email" || login === "wallet" ? login : null}
                  onHandled={() => setLogin("closed")}
                />
              </Suspense>
            )}
          </WalletSummary>
        )}
        {issueOpened && (
          <div hidden={!issuing}>
            <IssueStudio active={issuing} />
          </div>
        )}
        {issuing || account ? null : address ? (
          <Terminal
            key={hash}
            address={address}
            watch={watch}
            draft={hash.endsWith("/sell") ? undefined : draft}
            remember={remember}
            startSell={hash.endsWith("/sell")}
          />
        ) : (
          <MarketBoard query={query} favourites={favourites} watch={watch} />
        )}
        <div className="cat-bottom">
          <span>0xcat · BNB Smart Chain</span>
          {!reviewMode && (
            <a href="#/legacy">
              旧版 0xFour 测试网 <Icon name="arrow-right" size={14} />
            </a>
          )}
        </div>
      </div>
    </div>
  );
}
