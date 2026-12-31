import { useCallback, useEffect, useId, useRef, useState } from "react";
import { formatEther } from "viem";
import type { Detail, Listing, Trade, TradePage } from "../lib/spot.ts";
import { stateLabel } from "../lib/history.ts";
import { useTradingAccount } from "./TradingAccount.js";
import { PriceChart } from "./PriceChart.js";
import { fmt, Price, short, time } from "./SpotShared.js";
import { Icon } from "./UI.js";
import { MotionTabs } from "./ControlMotion.js";
import "./TerminalHistory.css";

const id = (t: Trade) => `${t.tx}:${t.index}`;
const newest = (a: Trade, b: Trade) => b.block - a.block || b.index - a.index;
const txUrl = (hash: string) => `https://bscscan.com/tx/${hash}`;

function TokenInfo({ row }: { row: Listing }) {
  return <div className="cat-token-info">
    <strong><bdi>{row.name}</bdi></strong>
    <a href={`https://bscscan.com/token/${row.address}`} target="_blank" rel="noreferrer">合约 <code>{row.address}</code></a>
    {row.creator && <a href={`https://bscscan.com/address/${row.creator}`} target="_blank" rel="noreferrer">创建者 <code>{short(row.creator)}</code><Icon name="external-link" size={13} /></a>}
    {row.launchTx && <a href={txUrl(row.launchTx)} target="_blank" rel="noreferrer">发行交易 <code>{short(row.launchTx)}</code><Icon name="external-link" size={13} /></a>}
    {row.launchedAt && <span>发行于 {new Date(row.launchedAt * 1000).toLocaleString("zh-CN", { hour12: false })}</span>}
    {row.description && <p dir="auto">{row.description}</p>}
    {(row.website || row.twitter || row.telegram) && <>
      <small>外部链接由发行者提供，请自行核实。</small>
      <div>{[["网站", row.website], ["X", row.twitter], ["Telegram", row.telegram]].map(([label, href]) => href && (
        <a key={href} href={href} target="_blank" rel="noopener noreferrer nofollow">{label}<Icon name="arrow-up-right" size={13} /></a>
      ))}</div>
    </>}
  </div>;
}

function MyTrades({ row }: { row: Listing }) {
  const { activities, session } = useTradingAccount();
  const mine = activities.filter((a) => a.token.toLowerCase() === row.address.toLowerCase() && (a.action === "buy" || a.action === "sell"));
  return <div className="cat-my-trades">
    <small>{session ? `当前钱包 ${short(session.account)} · 仅显示本机保留的买卖记录` : "登录后查看当前钱包的买卖记录"}</small>
    {session && !mine.length && <p className="cat-empty">当前钱包暂无该代币的买卖记录</p>}
    {session && mine.map(({ hash, time, action, fill, status }) => (
      <a key={hash} href={txUrl(hash)} target="_blank" rel="noreferrer">
        <small>{new Date(time).toLocaleString("zh-CN", { hour12: false })}</small>
        <b className={action === "buy" ? "cat-good" : "cat-bad"}>{action === "buy" ? "买入" : "卖出"}</b>
        <span>{fill && `${fmt(formatEther(BigInt(fill.bnb)))} BNB`}</span>
        <span>{stateLabel[status]}</span><Icon name="arrow-up-right" size={13} />
      </a>
    ))}
  </div>;
}

function Trades({ row, trades, more, load, loading }: {
  row: Listing; trades: Trade[]; more: boolean; load: () => void; loading: boolean;
}) {
  const panelId = useId();
  const [tab, setTab] = useState("最近成交");
  const [side, setSide] = useState("全部");
  const [expanded, expand] = useState(false);
  const [page, setPage] = useState(0);
  const [paused, pause] = useState<Trade[]>();
  const area = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const filter = (t: Trade) => side === "全部" || t.buy === (side === "仅买");
  const rows = (paused ?? trades).filter(filter);
  const updates = paused?.length ? trades.filter((t) => newest(t, paused[0]!) < 0 && filter(t)).length : 0;
  const size = 40;
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const current = Math.min(pages - 1, page);
  function change(next = 0) {
    setPage(next);
    pause(next ? paused ?? trades : undefined);
    area.current?.scrollTo(0, 0);
  }
  useEffect(() => {
    if (!expanded) return;
    const escape = (e: KeyboardEvent) => { if (e.key === "Escape") expand(false); };
    window.addEventListener("keydown", escape);
    panel.current?.focus();
    return () => window.removeEventListener("keydown", escape);
  }, [expanded]);
  // Append older backfill pages below the reader without moving their anchor.
  useEffect(() => {
    if (!paused?.length) return;
    const extra = trades.filter((t) => newest(t, paused.at(-1)!) > 0);
    if (extra.length) pause([...paused, ...extra]);
  }, [trades, paused]);
  return <section className={`cat-panel cat-history${expanded ? " is-expanded" : ""}`} aria-label="成交和代币资料">
    <div className="cat-line" ref={panel} tabIndex={-1}>
      <MotionTabs names={["最近成交", "我的交易", "代币资料"]} label="成交和代币资料" panelId={panelId}
        active={tab} select={(name) => { setTab(name); change(); }} />
      <button className="cat-expand" aria-expanded={expanded} onClick={() => expand(!expanded)}>{expanded ? "收起" : "展开"}</button>
    </div>
    <div className="cat-history-body" role="tabpanel" id={panelId} aria-labelledby={`${panelId}-${tab}`} tabIndex={0}>
    {tab === "代币资料" ? <TokenInfo row={row} /> : tab === "我的交易" ? <MyTrades row={row} /> : <>
      <div className="cat-trade-filters cat-tape-controls">
        {["全部", "仅买", "仅卖"].map((name) => <button key={name} aria-pressed={side === name} onClick={() => { setSide(name); change(); }}>{name}</button>)}
        <small>{fmt(rows.length)} 笔</small>
        {paused && <button onClick={() => change()}>{updates ? `${updates} 笔新成交 · ` : ""}返回最新</button>}
      </div>
      <div ref={area} className="cat-deals" tabIndex={0} aria-label="成交明细" onScroll={(e) => {
        if (e.currentTarget.scrollTop > 8 && !paused) pause(trades);
        else if (!current && !e.currentTarget.scrollTop && paused && !updates) pause(undefined);
      }}>
        <div className="cat-deal cat-caption"><span>时间</span><span>方向</span><span>价格 · BNB</span><span>代币数量</span><span>成交额 · BNB</span><span /></div>
        {rows.slice(current * size, (current + 1) * size).map((t) => (
          <a className={t.buy ? "is-buy cat-deal" : "is-sell cat-deal"} key={id(t)} href={txUrl(t.tx)} rel="noopener noreferrer" target="_blank" title={new Date(t.time * 1000).toLocaleString("zh-CN")}>
            <span>{time(t.time)}</span><span className={t.buy ? "cat-good" : "cat-bad"}>{t.buy ? "买入" : "卖出"}</span>
            <span><Price value={t.price} /></span><span>{fmt(t.amount)}</span><span>{fmt(t.bnb)}</span><Icon name="arrow-up-right" size={13} />
          </a>
        ))}
        {!rows.length && <p className="cat-empty">{trades.length ? "当前筛选方向暂无成交" : "当前区块范围内暂无成交"}</p>}
      </div>
      {(pages > 1 || more) && <div className="cat-deal-nav">
        <button disabled={!current} onClick={() => change(current - 1)}>上一页</button><small>{current + 1} / {pages}</small>
        {current + 1 < pages ? <button onClick={() => change(current + 1)}>下一页</button> : <button disabled={!more || loading} onClick={load}>{loading ? "正在读取…" : more ? "更早成交" : "已到末页"}</button>}
      </div>}
    </>}
    </div>
  </section>;
}

// Mount per venue. A PCS pair has its own block cursor and price series.
export function TerminalHistory({ detail }: { detail: Detail }) {
  const { listing, pair } = detail;
  const [range, setRange] = useState({ from: detail.from, to: detail.to, trades: detail.history, more: !!detail.hasOlder, gap: false });
  const [loading, setLoading] = useState(false);
  const [message, show] = useState("");
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    setRange((prev) => {
      if (detail.to < prev.to || (detail.to === prev.to && detail.history === prev.trades)) return prev;
      const gap = prev.to + 1 < detail.from;
      if (gap) return { from: detail.from, to: detail.to, trades: detail.history, more: !!detail.hasOlder, gap };
      const older = prev.trades.filter((t) => t.block < detail.from);
      const trades = detail.history.concat(older);
      // Bound long-running tabs; never split trades within a single block.
      const cutoff = trades[9999]?.block;
      const trimmed = cutoff && trades.at(-1)!.block < cutoff;
      return {
        from: trimmed ? cutoff : prev.from, to: detail.to,
        trades: trimmed ? trades.filter((t) => t.block >= cutoff) : trades,
        more: trimmed ? true : prev.more, gap: prev.gap,
      };
    });
  }, [detail]);
  useEffect(() => () => { request.current?.abort(); request.current = null; }, []);
  const load = useCallback(async () => {
    if (!range.more || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    show("");
    try {
      const query = new URLSearchParams({ before: String(range.from), ...(pair && { pair }) });
      const response = await fetch(`/api/spot/history/${listing.address}?${query}`, {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]),
      });
      if (!response.ok) throw Error("history");
      const page: TradePage = await response.json();
      if (controller.signal.aborted) return;
      if (!page.history.length) show(page.hasOlder ? "这一段没有成交，可继续向前查看。" : "已到可查范围的起点。");
      const rows = page.history.reverse();
      setRange((prev) => prev.from !== range.from ? prev : ({
        from: page.before, to: prev.to, trades: prev.trades.concat(rows), more: page.hasOlder, gap: page.gap,
      }));
    } catch {
      if (!controller.signal.aborted) show("历史行情暂时不可用，当前行情仍会更新。请重试。");
    } finally {
      if (request.current === controller) { request.current = null; setLoading(false); }
    }
  }, [range.from, range.more, listing.address, pair]);
  // One bounded lookback for quiet markets. Additional pages are user-driven.
  const initial = useRef(true);
  useEffect(() => {
    if (!initial.current) return;
    const timer = window.setTimeout(() => {
      initial.current = false;
      if (range.trades.length < 6 && range.more && !loading) void load();
    }, 350);
    return () => clearTimeout(timer);
  }, [load, loading, range.trades.length, range.more]);
  return <>
    <div className="cat-panel cat-plot">
      <PriceChart label={pair ? "PCS V2 / BNB" : listing.source + " / BNB"} pool={!!pair} zh theme="dark"
        trades={range.trades} listing={listing} onOlder={load} loadingOlder={loading} hasOlder={range.more} gap={range.gap} />
      {message && <p className="cat-history-note" role="status">{message}</p>}
    </div>
    <Trades row={listing} trades={range.trades} more={range.more} load={load} loading={loading} />
  </>;
}
