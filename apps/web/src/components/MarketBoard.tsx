import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { marketPage, marketStats, tradeChange, type MarketStats } from "../lib/marketBoard.js";
import "./MarketBoard.css";
import type { Address } from "viem";
import { reviewMode } from "../lib/review.js";
import { emptySearchState, type Detail, type Listing, type Snapshot } from "../lib/spot.js";
import { EmptyLaunch, MetricArt, Orbit } from "./MarketArtwork.js";
import {
  filterAndSortListings,
  type MarketSortKey,
  type MarketSourceFilter,
  type MarketStageFilter,
} from "../lib/tokenAnalytics.js";
import { Icon } from "./UI.js";
import {
  Change,
  Face,
  fmt,
  Notice,
  Price,
  Progress,
  short,
  Spark,
  Star,
  Sync,
  time,
  Token,
  tokenUrl,
  useRead,
  type Watch,
} from "./SpotShared.js";

function matches(row: Listing, filter: string) {
  return !filter || [row.address, row.name, row.symbol].some((v) => v.toLowerCase().includes(filter));
}

type Row = { address: Address; listing?: Listing; failed?: boolean };

function bnbAmount(value: number | string) {
  const amount = Number(value);
  return amount > 0 && amount < .0001 ? "<0.0001" : fmt(amount, 4);
}

function MarketRow({ address, listing, failed, watch, missing, position }: Row & {
  watch: Watch; missing: boolean; position: number;
}) {
  const row = failed ? undefined : listing;
  const points = row?.trend ?? [];
  const element = useRef<HTMLDivElement>(null);
  const lastPosition = useRef(position);
  useLayoutEffect(() => {
    const distance = lastPosition.current - position;
    lastPosition.current = position;
    const node = element.current;
    if (!distance || !node || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // Keep a long rank jump local so it doesn't travel over the entire list.
    const offset = Math.sign(distance) * Math.min(2, Math.abs(distance)) * node.offsetHeight;
    const motion = node.animate([
      { transform: `translateY(${offset}px)`, opacity: .25 },
      { transform: "translateY(0)", opacity: 1 },
    ], { duration: 380, easing: "cubic-bezier(.18,.75,.25,1)" });
    return () => motion.cancel();
  }, [position]);
  return (
    <div ref={element} className="mb-grid mb-row">
      <Star address={address} watch={watch} />
      <a className="cat-hit" href={tokenUrl(address)}>
        {listing ? <Token row={listing} showSource /> : (
          <span className="cat-unresolved" title={address}>
            {short(address)}
            <small>{missing ? "暂无当前报价" : failed ? "读取失败" : "读取中…"}</small>
          </span>
        )}
      </a>
      <span className="mb-price"><Price value={row?.price ?? null} /></span>
      <span className="mb-move" title={`最近 ${points.length} 笔成交的首尾价格变化`}>
        <Change value={tradeChange(points)} />
        {points.length > 1 && <Spark points={points} />}
      </span>
      <span className="mb-amount" title={row && `${row.volume} BNB`}><small>成交量</small><b key={row?.volume}>{row ? bnbAmount(row.volume) : "—"}</b></span>
      <span className="mb-count"><small>笔数</small><b key={row?.trades}>{row?.trades.toLocaleString("en-US") ?? "—"}</b></span>
      <span className="mb-progress">
        {row && (row.graduated || Number(row.target) > 0) ? <Progress row={row} /> : "—"}
      </span>
      <Icon name="chevron-right" size={15} />
    </div>
  );
}

type WatchDetails = Partial<Record<Address, { listing?: Listing; failed: boolean; round: number }>>;

// Resolve the entire saved list before filtering by text. A search must never
// change which contracts are read, even on a cold load with only addresses.
export function selectWatchRows(
  stars: Address[],
  active: Listing[],
  details: WatchDetails,
  query: string,
  round: number,
) {
  const filter = query.trim().toLowerCase();
  const live = new Map(active.map((row) => [row.address.toLowerCase(), row]));
  const rows: Row[] = [];
  const queue: Address[] = [];
  let pending = 0;
  let failed = 0;
  for (const address of stars) {
    const current = live.get(address.toLowerCase());
    const detail = details[address];
    const listing = current ?? detail?.listing;
    const unavailable = !current && detail?.failed;
    if (!current && detail?.round !== round) queue.push(address);
    if (unavailable && detail?.round === round) failed++;
    else if (!listing || unavailable) pending++;
    if (listing ? matches(listing, filter) : address.toLowerCase().includes(filter)) {
      rows.push({ address, listing, failed: unavailable });
    }
  }
  return { rows, queue, pending, failed };
}

function WatchRead({ address, finish }: { address: Address; finish: (a: Address, row?: Listing) => void }) {
  const { data, error } = useRead<Detail>("token/" + address, 30000);
  useEffect(() => {
    if (data || error) finish(address, data?.stale || data?.partial ? undefined : data?.listing);
  }, [address, data, error, finish]);
  return null;
}

function useWatchRows(stars: Address[], active: Listing[], query: string) {
  const [details, setDetails] = useState<WatchDetails>({});
  const [round, refresh] = useReducer((n: number) => n + 1, 0);
  const { rows, queue, pending, failed } = selectWatchRows(stars, active, details, query, round);
  const finish = useCallback((address: Address, listing?: Listing) => {
    setDetails((prev) => ({
      ...prev,
      [address]: { listing: listing ?? prev[address]?.listing, failed: !listing, round },
    }));
  }, [round]);

  // Only three detail readers can be mounted at once. Start the next poll
  // after the last one settles, so slow responses never starve later stars.
  useEffect(() => {
    if (queue.length || !stars.length) return;
    const timer = window.setTimeout(refresh, 30000);
    return () => clearTimeout(timer);
  }, [queue.length, stars.length, round]);
  return { rows, queue, pending, failed, finish, refresh };
}

function LaunchBanner() {
  return (
    <header className="mb-hero">
      <Orbit />
      <div className="mb-brand">
        <span className="mb-chain"><Icon name="bnb" size={15} />BNB SMART CHAIN</span>
        <h1><span>0xcat</span> 代币市场</h1>
        <p>用独立钱包公开发行，或先通过隐私充值减少与主钱包的资金关联。<br />发行地址与交易始终在链上公开。</p>
        <div className="mb-actions">
          <a className="cat-cta" href="#/issue"><Icon name="rocket" size={17} />{reviewMode ? "预览发行" : "发行代币"}</a>
          <a href="#/wallet"><Icon name="shield-check" size={16} />隐私增强<Icon name="arrow-up-right" size={14} /></a>
        </div>
      </div>
    </header>
  );
}

function Overview({ stats, blocks, loading }: { stats?: MarketStats; blocks?: number; loading: boolean }) {
  const scopeLabel = blocks ? `近 ${blocks.toLocaleString("en-US")} 区块` : "近期区块";
  return (
    <section aria-label="0xcat 市场概览" className="mb-summary" aria-busy={loading}>
      {([
        ["launches", "已发行代币", "平台累计"],
        ["graduated", "已毕业代币", "平台累计"],
        ["trades", "成交笔数", scopeLabel],
        ["volume", "成交量", scopeLabel],
      ] as const).map(([key, label, scope]) => {
        const value = stats?.[key];
        const amount = key === "volume";
        return (
          <div className="mb-metric" data-metric={key} key={key}>
            <MetricArt metric={key} />
            <span>{label}{amount && " · BNB"}</span>
            <strong title={value === undefined ? undefined : `${value}${amount ? " BNB" : ""}`}>
              {loading ? <i className="mb-placeholder" /> : <b key={value}>{value === undefined ? "—" : amount ? bnbAmount(value) : value.toLocaleString("en-US")}</b>}
            </strong>
            <small>{scope}</small>
          </div>
        );
      })}
    </section>
  );
}

function Leaders({ leader, closest }: MarketStats) {
  if (!leader && !closest) return null;
  return (
    <section className="mb-leaders" aria-label="平台焦点">
      {leader && <a href={tokenUrl(leader.address)} title="当前区块范围内成交量最高">
        <span><Icon name="flame" />成交量领先</span>
        <Face row={leader} /><bdi>{leader.symbol || leader.name}</bdi>
        <b key={leader.volume} title={`${leader.volume} BNB`}>{bnbAmount(leader.volume)} BNB</b><Icon name="arrow-up-right" size={15} />
      </a>}
      {closest && <a href={tokenUrl(closest.address)} title="尚未毕业且募资进度达到 80% 的代币中进度最高">
        <span><Icon name="zap" />即将毕业</span>
        <Face row={closest} /><bdi>{closest.symbol || closest.name}</bdi>
        <Progress row={closest} /><Icon name="arrow-up-right" size={15} />
      </a>}
    </section>
  );
}

type Tape = NonNullable<Snapshot["tape"]>;
function MarketTape({ tape, active, delayed }: {
  tape: Tape; active: Map<string, Listing>; delayed: boolean;
}) {
  const [expanded, expand] = useState(false);
  const [paused, pause] = useState<Tape>();
  const list = useRef<HTMLDivElement>(null);
  const shown = paused ?? tape;
  return (
    <aside className="mb-tape cat-panel" aria-label="最近成交" data-expanded={expanded}>
      <header>
        <h2><Icon name="activity" size={17} />{paused ? "已暂停" : delayed ? "最近成交" : "实时成交"}</h2>
        <button type="button" disabled={!tape.length && !paused} aria-pressed={!!paused} onClick={() => {
          pause(paused ? undefined : tape);
          if (list.current) list.current.scrollTop = 0;
        }}>{paused ? "继续" : "暂停"}</button>
        <button type="button" disabled={!shown.length} aria-expanded={expanded} onClick={() => {
          expand(!expanded);
          if (list.current) list.current.scrollTop = 0;
        }}>{expanded ? "收起" : "展开"}<Icon name="chevron-down" size={13} /></button>
      </header>
      <div className="mb-tape-list" ref={list} onScroll={(e) => {
        if (e.currentTarget.scrollTop > 0 && !paused) pause(tape);
      }} onFocus={() => { if (!paused) pause(tape); }}>
        {shown.slice(0, expanded ? 40 : 10).map((trade) => {
          const key = trade.address.toLowerCase();
          const row = active.get(key);
          return (
            <a key={`${trade.tx}-${trade.index}`} className={trade.buy ? "is-buy" : "is-sell"} href={tokenUrl(trade.address)} title={trade.address}>
              {row && <Face row={row} />}
              <bdi>{row?.symbol || row?.name || short(trade.address)}</bdi>
              <span className={trade.buy ? "cat-good" : "cat-bad"}>{trade.buy ? "买入" : "卖出"}</span>
              <span title={`${trade.bnb} BNB`}>{bnbAmount(trade.bnb)} <small>BNB</small></span>
              <small>{trade.time ? time(trade.time) : `#${trade.block}`}</small>
            </a>
          );
        })}
        {!shown.length && <p className="cat-empty">{delayed ? "成交记录更新中" : "近期区块内暂无成交"}</p>}
      </div>
    </aside>
  );
}

type View = {
  sort: MarketSortKey; source: MarketSourceFilter; stage: MarketStageFilter;
  query: string; page: number; size: number;
  order?: Address[]; watchSort: "added" | "volume" | "trades";
};
// Keep only the navigation context in memory. Quotes are fetched afresh on return.
let back: { view: View; favourites: boolean; y: number } | undefined;

type Props = { watch: Watch; query: string; favourites: boolean };
export function MarketBoard(props: Props) {
  return <Board key={String(props.favourites)} {...props} />;
}

function Board({ watch, query, favourites }: Props) {
  const filter = query.trim().toLowerCase();
  const [saved] = useState(() => back?.favourites === favourites && back.view.query === filter ? back : undefined);
  const [view, setView] = useState<View>(() => saved?.view ?? {
    sort: "new", source: "all", stage: "all", query: filter, page: 1, watchSort: "added",
    size: typeof window !== "undefined" && window.matchMedia("(max-width: 680px)").matches ? 10 : 20,
  });
  const reset = (patch: Partial<View>) => setView({ ...view, ...patch, page: 1, order: undefined });
  if (view.query !== filter) reset({ query: filter });
  const { sort, source, stage, watchSort } = view;
  const { data, error, retry } = useRead<Snapshot>(!favourites || watch.stars.length ? "markets" : "", 6000, 0, true);
  const loading = !data && !error;
  const delayed = !!error || !!data?.stale || !!data && Date.now() - data.timestamp * 1000 > 60000;
  const incomplete = delayed || !!data?.partial;
  const overview = !favourites && !filter;
  const stats = useMemo(() => overview && data && !incomplete ? marketStats(data) : undefined,
    [overview, data, incomplete]);
  const all = data?.listings ?? [];
  const active = useMemo(() => new Map<string, Listing>(overview ? data?.listings.map((row) => [row.address.toLowerCase(), row]) : []), [data, overview]);
  const stars = useWatchRows(favourites ? watch.stars : [], favourites ? all : [], query);
  const rows: (Listing | Row)[] = favourites ? stars.rows
    : filterAndSortListings(all, { query, favourites, stars: watch.stars, source, stage, sort });
  if (favourites && watchSort !== "added") {
    stars.rows.sort((a, b) => Number(b.listing?.[watchSort] ?? -1) - Number(a.listing?.[watchSort] ?? -1));
  }
  const order = favourites ? view.order?.filter((address) => watch.stars.includes(address)) : data && view.order;
  const page = marketPage(rows, order, view.page, view.size);
  const ready = favourites ? !stars.pending : !!data;
  const table = useRef<HTMLDivElement>(null);
  const restore = useRef(saved?.y);
  const previousQuery = useRef(filter);
  useLayoutEffect(() => {
    back = undefined;
    if (previousQuery.current === filter) return;
    previousQuery.current = filter;
    restore.current = undefined;
    if (table.current && table.current.getBoundingClientRect().top < 0) table.current.scrollIntoView();
  }, [filter]);
  useLayoutEffect(() => {
    if (!ready) return;
    if (restore.current != null) {
      window.scrollTo(0, restore.current);
      restore.current = undefined;
    }
    if (page.number !== view.page) setView({ ...view, page: page.number });
  }, [ready, view, page.number]);
  const hasFacet = !favourites && (source !== "all" || stage !== "all");
  const empty = emptySearchState(query, incomplete && !favourites, favourites);
  const debut = stats?.launches === 0;
  const showTape = overview && !!all.length;
  const firstButton = Math.max(1, Math.min(page.number - 1, page.pages - 2));
  function turn(number: number) {
    // The live first page can reorder. Freeze addresses when the reader starts paging.
    setView({ ...view, page: number, order: page.ranks });
    table.current?.scrollIntoView({ block: "start" });
  }
  return (
    <main className="mb-board" onClickCapture={(e) => {
      if (!(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) &&
          (e.target as Element).closest('a[href^="#/bsc/"]')) {
        back = { view: { ...view, order: page.total ? page.ranks : undefined }, favourites, y: window.scrollY };
      }
    }}>
      {overview && <>
        <LaunchBanner />
        <Overview stats={stats} loading={loading} blocks={data && data.to - data.from + 1} />
        {stats && <Leaders {...stats} />}
      </>}
      <div className="mb-title">
        {favourites ? <h1>我的自选</h1> : filter ? <h1>搜索结果</h1> : <h2>平台代币</h2>}
        {favourites ? <small>{watch.stars.length} 个 · 仅保存在本机浏览器</small> : data && !incomplete && (
          <small>{hasFacet || filter ? `匹配 ${rows.length} / ${all.length}` : "仅展示在 0xcat 发行的代币"}</small>
        )}
        {data && <Sync data={error ? { ...data, stale: true } : data} />}
      </div>
      {incomplete && <Notice retry={retry} message={error ? (data ? "更新失败，以下为上次同步的行情。" : error)
        : data?.partial ? "部分代币读取失败，列表和成交记录可能不完整。" : "链上数据延迟，以下为上次同步的行情。"} />}
      {loading && !favourites && <div className="mb-loading cat-panel" role="status">
        正在同步平台发行与链上成交…
        {[1, 2, 3].map((n) => <div className="mb-placeholder" key={n} />)}
      </div>}
      {debut && <section className="mb-debut cat-panel">
        <EmptyLaunch />
        <h2>等待首枚代币上线</h2>
        <p>在 0xcat 完成发行，链上确认后即可在这里查看行情与成交。</p>
        <a href="#/issue">{reviewMode ? "了解发行流程" : "发行首枚代币"} <Icon name="arrow-right" /></a>
      </section>}
      {!debut && (!loading || favourites) && <div className={"mb-layout" + (showTape ? " has-tape" : "")}>
        {showTape && <MarketTape tape={data?.tape ?? []} active={active} delayed={incomplete} />}
        <div className="mb-results" ref={table}>
          {favourites && watch.stars.length > 0 && <div className="mb-tools">
            <span>自选代币单独更新</span>
            <select aria-label="自选排序" value={watchSort} onChange={(e) => reset({ watchSort: e.target.value as View["watchSort"] })}>
              <option value="added">最近加入</option><option value="volume">按成交量</option><option value="trades">按成交笔数</option>
            </select>
          </div>}
          {!favourites && !!all.length && <div className="mb-tools">
            <div className="mb-sort" role="group" aria-label="行情排序">
              {([["new", "最新发行"], ["volume", "成交量"], ["trades", "成交笔数"], ["progress", "募资进度"]] as const)
                .map(([key, label]) => <button key={key} type="button" aria-pressed={sort === key} onClick={() => reset({ sort: key })}>{label}</button>)}
            </div>
            <select aria-label="发行引擎" value={source} onChange={(e) => reset({ source: e.target.value as MarketSourceFilter })}>
              <option value="all">全部引擎</option><option>Classic</option><option>OpenFour</option>
            </select>
            <select aria-label="发行阶段" value={stage} onChange={(e) => reset({ stage: e.target.value as MarketStageFilter })}>
              <option value="all">全部阶段</option><option value="curve">内盘中</option><option value="graduated">已毕业</option>
            </select>
          </div>}
          <div className="cat-panel mb-table">
            {!!page.total && <div className="mb-grid mb-caption">
              <span /><span>代币 / 合约</span><span>价格 · BNB</span><span>近期涨跌</span>
              <span>成交量 · BNB</span><span>笔数</span><span>募资进度</span><span />
            </div>}
            {page.changed && ready && !incomplete && <button className="mb-update" onClick={() => reset({})}>
              <Icon name="refresh-cw" size={14} />{page.added ? `${page.added} 个新代币 · ` : ""}更新排名
            </button>}
            {stars.queue.slice(0, 3).map((address) => <WatchRead key={address} address={address} finish={stars.finish} />)}
            {page.items.map(({ address, row }, position) => (
              <MarketRow key={address} address={address} listing={row && ("symbol" in row ? row : row.listing)}
                position={position} missing={!row} failed={row && "failed" in row && row.failed} watch={watch} />
            ))}
            {!!stars.pending && <p className="cat-watch-status" role="status">正在读取 {stars.pending} 个自选代币…</p>}
            {!!stars.failed && <Notice message={`${stars.failed} 个自选代币读取失败，搜索结果可能不完整。`} retry={stars.refresh} />}
            {!page.total && !stars.pending && !stars.failed && <div className="cat-empty mb-empty">
              <Icon name={incomplete && !favourites ? "triangle-alert" : favourites && !filter ? "star" : "search"} size={28} />
              <p>{hasFacet && !filter && !incomplete ? "当前筛选条件下暂无代币。" : favourites && filter ? "自选中没有匹配的代币。" : empty.message}</p>
              {hasFacet && <button type="button" className="cat-cta" onClick={() => reset({ source: "all", stage: "all" })}>重置筛选</button>}
              {favourites && !filter && <a href="#/">浏览市场 <Icon name="arrow-right" /></a>}
              {empty.address && <a className="cat-cta" href={tokenUrl(empty.address)}>按合约地址查询 <Icon name="arrow-right" /></a>}
            </div>}
            {!!page.total && <nav className="mb-pages" aria-label="行情分页">
              <label>每页<select aria-label="每页条数" value={view.size} onChange={(e) => { reset({ size: Number(e.target.value) }); table.current?.scrollIntoView(); }}>
                {[10, 20, 50].map((n) => <option key={n}>{n}</option>)}
              </select></label>
              <small>{(page.number - 1) * view.size + 1}–{(page.number - 1) * view.size + page.items.length} / {page.total}</small>
              <button disabled={page.number === 1} aria-label="上一页" onClick={() => turn(page.number - 1)}><Icon name="arrow-left" /></button>
              {Array.from({ length: Math.min(3, page.pages) }, (_, i) => firstButton + i).map((n) => (
                <button key={n} aria-current={n === page.number ? "page" : undefined} onClick={() => turn(n)}>{n}</button>
              ))}
              <button disabled={page.number === page.pages} aria-label="下一页" onClick={() => turn(page.number + 1)}><Icon name="arrow-right" /></button>
            </nav>}
          </div>
          {!!page.total && <p className="cat-footnote">{!favourites && data ?
            `成交量和笔数按当前交易市场近 ${fmt(data.to - data.from + 1)} 个区块统计。` : "成交量和笔数按各代币最近读取的区块统计。"}近期涨跌取最近至多 32 笔成交的首尾价格，不足两笔显示 —。</p>}
        </div>
      </div>}
    </main>
  );
}
