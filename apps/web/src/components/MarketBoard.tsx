import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { historyMatches, marketPage, marketStats, tradeChange } from "../lib/marketBoard.js";
import "./MarketBoard.css";
import type { Address } from "viem";
import { reviewMode } from "../lib/review.js";
import { emptySearchState, type Detail, type DexBoard, type DexListing, type Listing, type Snapshot } from "../lib/spot.js";
import {
  filterAndSortListings,
  type MarketSortKey,
  type MarketSourceFilter,
  type MarketStageFilter,
} from "../lib/tokenAnalytics.js";
import { Icon } from "./UI.js";
import {
  Change,
  dollars,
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
  Waiting,
  type Watch,
} from "./SpotShared.js";

function matches(row: Listing, filter: string) {
  return !filter || [row.address, row.name, row.symbol].some((v) => v.toLowerCase().includes(filter));
}

type Row = { address: Address; listing?: Listing; failed?: boolean };

function withImage(row: Listing, dex?: DexListing) {
  const dexImage = dex?.dexImage ?? dex?.image;
  return dexImage && !row.dexImage && dexImage !== row.image ? { ...row, dexImage } : row;
}

function MarketRow({ address, listing, failed, watch, dex, daily, expired }: Row & {
  watch: Watch; dex?: DexListing; daily: boolean; expired: boolean;
}) {
  const row = failed ? undefined : listing;
  const points = row?.trend ?? [];
  return (
    <div className={"cat-grid cat-row" + (daily ? " cat-dex-grid" : "")}>
      <Star address={address} watch={watch} />
      <a className="cat-hit" href={tokenUrl(address)}>
        {listing ? <Token row={withImage(listing, dex)} showSource /> : (
          <span className="cat-unresolved" title={address}>
            {short(address)}
            <small>{expired ? "已离开当前样本" : failed ? "读取失败" : "读取中…"}</small>
          </span>
        )}
      </a>
      {daily ? <>
        <span key={dex?.usd} className="mb-usd">{dollars(dex?.usd ?? null)}</span>
        <Change value={dex?.change24 ?? null} />
        <span>{dollars(dex?.cap ?? null)}</span>
        <span>{dollars(dex?.volume24 ?? null)}</span>
        <span>{row ? row.graduated ? "PCS V2" : "内盘" : "—"}</span>
      </> : <>
        <span className="mb-price">
          <Price value={row?.price ?? null} />
          {dex && row && <small className="cat-usd" title="DEX Screener">{dollars(dex.usd)}</small>}
        </span>
        <span className="mb-move" title={`最近 ${points.length} 笔成交的首尾价格变化`}>
          <Change value={tradeChange(points)} />
          <Spark points={points} />
        </span>
        <span key={`v${row?.volume}`} className="mb-number">{row ? fmt(row.volume) : "—"}</span>
        <span key={`n${row?.trades}`} className="mb-number">{row?.trades ?? "—"}</span>
        {row && (row.graduated || Number(row.target) > 0) ? <Progress row={row} /> : <span>—</span>}
      </>}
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
    if (data || error) finish(address, data?.listing);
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

function Bars({ values, label }: { values: number[]; label: string }) {
  const max = Math.max(...values);
  if (!max) return null;
  return (
    <span className="mb-bars" role="img" aria-label={label} title={label}>
      {values.map((value, i) => <i key={i} style={{ height: `${value / max * 100}%` }} />)}
    </span>
  );
}

function StatValue({ value, bnb }: { value: number; bnb: boolean }) {
  const previous = useRef(value);
  const node = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const start = previous.current;
    previous.current = value;
    if (start === value || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const begin = performance.now();
    let frame: number;
    function roll(now: number) {
      if (!node.current) return;
      const progress = Math.min(1, Math.max(0, now - begin) / 380);
      const next = value + (start - value) * (1 - progress) ** 3;
      node.current.textContent = bnb ? fmt(next, 4) : fmt(Math.round(next));
      if (progress < 1) frame = requestAnimationFrame(roll);
    }
    frame = requestAnimationFrame(roll);
    return () => cancelAnimationFrame(frame);
  }, [value, bnb]);
  return <strong title={String(value)}><span ref={node} key={value}>{fmt(value, bnb ? 4 : 5)}</span></strong>;
}

function Stats({ data, dex }: { data: Snapshot; dex: Map<string, DexListing> }) {
  const stats = useMemo(() => marketStats(data), [data]);
  const { leader } = stats;
  return (
    <div className="cat-stats">
      {([
        ["rocket", "新发行", stats.fresh, stats.creations, "窗口内各时段新发行数量"],
        ["activity", "成交笔数", stats.trades, stats.counts, "最近成交记录按区块分组的笔数"],
        ["bnb", "成交量 · BNB", stats.volume, stats.amounts, "最近成交记录按区块分组的 BNB 成交量"],
      ] as const).map(([icon, label, value, bars, hint]) => (
        <div key={icon}>
          <span className="mb-label"><Icon name={icon} size={16} />{label}</span>
          <StatValue value={value} bnb={icon === "bnb"} />
          <Bars values={bars} label={hint} />
        </div>
      ))}
      <div className="cat-leader">
        <span className="mb-label"><Icon name="flame" size={16} />成交量领先</span>
        {leader ? <a key={leader.address} href={tokenUrl(leader.address)}>
          <Face row={withImage(leader, dex.get(leader.address.toLowerCase()))} />
          <bdi>{leader.symbol || leader.name}</bdi>
          <small>{fmt(leader.volume, 4)} BNB</small>
          <Icon name="arrow-up-right" size={15} />
        </a> : <strong>—</strong>}
      </div>
    </div>
  );
}

type Tape = NonNullable<Snapshot["tape"]>;
function MarketTape({ tape, active, dex, delayed }: {
  tape: Tape; active: Map<string, Listing>; dex: Map<string, DexListing>; delayed: boolean;
}) {
  const [expanded, expand] = useState(false);
  const [paused, pause] = useState<Tape>();
  const list = useRef<HTMLDivElement>(null);
  const shown = paused ?? tape;
  return (
    <aside className="mb-tape cat-panel" aria-label="最近成交" data-expanded={expanded}>
      <header>
        <h2><Icon name="activity" size={17} />{paused ? "已暂停" : delayed ? "最近成交" : "实时成交"}</h2>
        <button type="button" aria-pressed={!!paused} onClick={() => {
          pause(paused ? undefined : tape);
          if (list.current) list.current.scrollTop = 0;
        }}>{paused ? "继续" : "暂停"}</button>
        <button type="button" aria-expanded={expanded} onClick={() => {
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
              {row && <Face row={withImage(row, dex.get(key))} />}
              <bdi>{row?.symbol || row?.name || short(trade.address)}</bdi>
              <span className={trade.buy ? "cat-good" : "cat-bad"}>{trade.buy ? "买入" : "卖出"}</span>
              <span>{fmt(trade.bnb, 4)} <small>BNB</small></span>
              <small>{trade.time ? time(trade.time) : `#${trade.block}`}</small>
            </a>
          );
        })}
        {!shown.length && <p className="cat-empty">暂无近期成交</p>}
      </div>
    </aside>
  );
}

type View = {
  sort: MarketSortKey; source: MarketSourceFilter; stage: MarketStageFilter;
  rank: "volume24" | "cap" | "change24"; query: string; page: number; size: number;
  order?: Address[]; archiveLimit: number; watchSort: "added" | "volume" | "trades";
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
    sort: "volume", source: "all", stage: "all", rank: "volume24", query: filter, page: 1, archiveLimit: 10, watchSort: "added",
    size: typeof window !== "undefined" && window.matchMedia("(max-width: 680px)").matches ? 10 : 20,
  });
  const reset = (patch: Partial<View>) => setView({ ...view, ...patch, page: 1, archiveLimit: 10, order: undefined });
  if (view.query !== filter) reset({ query: filter });
  const { sort, source, stage, rank } = view;
  const daily = sort === "dex" && !favourites;
  const { data, error, retry } = useRead<Snapshot>("markets", 6000, 0, true);
  const dex = useRead<DexBoard>("dex", 30000, 0, true);
  const history = useRead<{ listings: Listing[] }>(filter && !favourites && !daily ? "archive" : "", 60000);
  const all = data?.listings ?? [];
  const active = useMemo(() => new Map(all.map((r) => [r.address.toLowerCase(), r])), [data]);
  const prices = useMemo(() => new Map(dex.data?.listings.map((r) => [r.address.toLowerCase(), r])), [dex.data]);
  const stars = useWatchRows(favourites ? watch.stars : [], all, query);
  const rows: (Listing | Row)[] = favourites ? stars.rows : daily
    ? (dex.data?.listings ?? []).filter((r) => matches(r, filter))
        .sort((a, b) => (b[rank] ?? -Infinity) - (a[rank] ?? -Infinity))
    : filterAndSortListings(all, { query, favourites, stars: watch.stars, source, stage, sort });
  const watchSort = view.watchSort;
  if (favourites && watchSort !== "added") {
    stars.rows.sort((a, b) => Number(b.listing?.[watchSort] ?? -1) - Number(a.listing?.[watchSort] ?? -1));
  }
  const archive = useMemo(() => history.data && data ? historyMatches(history.data.listings, active, filter)
    .filter((r) => (source === "all" || r.source === source) &&
      (stage === "all" || r.graduated === (stage === "graduated"))) : [], [history.data, data, active, filter, source, stage]);
  const order = favourites ? view.order?.filter((address) => watch.stars.includes(address)) : view.order;
  const page = marketPage(rows, order, view.page, view.size);
  const ready = daily ? !!dex.data : favourites || !!data;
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
    if (restore.current != null && !(favourites && filter && stars.pending) &&
        !(filter && !daily && !favourites && !history.data && !history.error)) {
      window.scrollTo(0, restore.current);
      restore.current = undefined;
    }
    if ((!favourites || (watchSort !== "added" && !stars.pending)) && !view.order && page.total) setView({ ...view, order: page.ranks });
    if (favourites && !stars.pending && page.number !== view.page) setView({ ...view, page: page.number });
  }, [ready, view, favourites, filter, daily, history.data, history.error, stars.pending, page.number, page.total, page.ranks]);
  const hasFacet = !favourites && !daily && (source !== "all" || stage !== "all");
  const empty = emptySearchState(query, !!error && !daily, favourites, daily);
  const firstButton = Math.max(1, Math.min(page.number - 1, page.pages - 2));
  function turn(number: number) {
    setView({ ...view, page: number });
    table.current?.scrollIntoView({ block: "start" });
  }
  return (
    <main className="mb-board" onClickCapture={(e) => {
      if (!(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) &&
          (e.target as Element).closest('a[href^="#/bsc/"]')) back = { view, favourites, y: window.scrollY };
    }}>
      <div className="cat-heading">
        <div>
          <h1>{favourites ? "我的自选" : "市场雷达"}</h1>
          <small>{favourites ? "自选仅保存在本机浏览器" : `Four.meme / OpenFour · BNB 内盘${data ? ` · 近 ${fmt(data.to - data.from + 1)} 区块` : ""}`}</small>
        </div>
        {data && <Sync data={data} />}
      </div>
      {error && <Notice message={error} retry={retry} />}
      {!data && !error && !favourites && <Waiting />}
      {data && !favourites && <Stats data={data} dex={prices} />}
      <div className={"mb-layout" + (data && !favourites ? " has-tape" : "")}>
        {data && !favourites && <MarketTape tape={data.tape ?? []} active={active} dex={prices} delayed={!!error || !!data.stale || !!data.partial || Date.now() - data.timestamp * 1000 > 60000} />}
        <div className="mb-results" ref={table}>
          {favourites && <div className="cat-dex-line">
            <span>关注 {watch.stars.length} 个代币 · 样本外单独更新</span>
            <select aria-label="自选排序" value={watchSort} onChange={(e) => reset({ watchSort: e.target.value as View["watchSort"] })}>
              <option value="added">最近加入</option><option value="volume">按成交量</option><option value="trades">按成交笔数</option>
            </select>
          </div>}
          {!favourites && (data || daily) && <>
            <div className="cat-filters" aria-label="行情类型">
              {([["volume", "成交量"], ["new", "最新发行"], ["trades", "最活跃"], ["progress", "近毕业"], ["dex", "24h 行情"]] as const)
                .map(([key, label]) => <button key={key} aria-pressed={sort === key} onClick={() => reset({ sort: key })}>{label}</button>)}
            </div>
            {daily ? <div className="cat-dex-line">
              <span>DEX Screener · {dex.data ? time(dex.data.fetched) : "读取中"}{dex.data?.partial ? " · 部分数据延迟" : ""}</span>
              <select aria-label="行情排序" value={rank} onChange={(e) => reset({ rank: e.target.value as View["rank"] })}>
                <option value="volume24">按成交额</option><option value="cap">按市值</option><option value="change24">按涨幅</option>
              </select>
            </div> : <div className="cat-facets" aria-label="引擎与状态筛选">
              <div className="cat-facet-group">
                {([["all", "全部引擎"], ["Classic", "Classic"], ["OpenFour", "OpenFour"]] as const).map(([val, label]) => (
                  <button key={val} type="button" aria-pressed={source === val} onClick={() => reset({ source: val })}>{label}</button>
                ))}
              </div>
              <div className="cat-facet-group">
                {([["all", "全部阶段"], ["curve", "内盘中"], ["graduated", "已毕业"]] as const).map(([val, label]) => (
                  <button key={val} type="button" aria-pressed={stage === val} onClick={() => reset({ stage: val })}>{label}</button>
                ))}
              </div>
              <small className="cat-facet-count">{hasFacet || filter ? `匹配 ${rows.length} / ${all.length}` : `${all.length} 个代币`}</small>
            </div>}
          </>}
          {daily && dex.error && <Notice message="美元行情更新失败，请稍后重试。" retry={dex.retry} />}
          {daily && !dex.error && !dex.data && <div className="cat-empty">正在核对 DEX Screener 交易对…</div>}
          {ready && <div className="cat-panel mb-table">
            <div className={"cat-grid cat-caption" + (daily ? " cat-dex-grid" : "")}>
              <span /><span>代币 / 合约</span>
              <span>{daily ? "价格 · USD" : "价格 · BNB"}</span>
              <span>{daily ? "24h 涨跌" : "近期涨跌"}</span>
              <span>{daily ? "市值" : "成交量 · BNB"}</span>
              <span>{daily ? "24h 成交额" : "笔数"}</span>
              <span>{daily ? "市场" : "募资进度"}</span><span />
            </div>
            {page.changed && <button className="mb-update" onClick={() => reset({})}>
              <Icon name="refresh-cw" size={14} />{page.added ? `${page.added} 个新代币 · ` : ""}更新排名
            </button>}
            {stars.queue.slice(0, 3).map((address) => <WatchRead key={address} address={address} finish={stars.finish} />)}
            {page.items.map(({ address, row }) => {
              const key = address.toLowerCase();
              const listing = row && ("symbol" in row ? (daily ? active.get(key) ?? row : row) : row.listing);
              return <MarketRow key={address} address={address} listing={listing} daily={daily} expired={!row}
                failed={row && "failed" in row && row.failed} watch={watch} dex={row && (daily || !dex.error) ? prices.get(key) : undefined} />;
            })}
            {!!stars.pending && <p className="cat-watch-status" role="status">正在读取 {stars.pending} 个自选代币…</p>}
            {!!stars.failed && <Notice message={`${stars.failed} 个自选代币读取失败，搜索结果可能不完整。`} retry={stars.refresh} />}
            {!page.total && !stars.pending && !stars.failed && <div className="cat-empty">
              <p>{archive.length ? "当前样本中暂无匹配，以下为历史记录。" : hasFacet && !filter ? "当前引擎或阶段筛选下暂无匹配代币。" : favourites && filter ? "自选中没有匹配的代币。" : empty.message}</p>
              {hasFacet && <button type="button" className="cat-cta" onClick={() => reset({ source: "all", stage: "all" })}>重置筛选</button>}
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
          </div>}
          {history.error && filter && !daily && !favourites && <Notice message="历史记录暂时无法读取。" retry={history.retry} />}
          {!!archive.length && <section className="cat-panel mb-archive">
            <h2><Icon name="history" />历史匹配 · {archive.length}<small>最后观测时间</small></h2>
            <div>{archive.slice(0, view.archiveLimit).map((r) => <a key={r.address} href={tokenUrl(r.address)}>
              <Token row={r} showSource /><small>{r.observedAt ? new Date(r.observedAt * 1000).toLocaleString("zh-CN", { hour12: false }) : "时间未知"}</small>
            </a>)}</div>
            {archive.length > view.archiveLimit && <button className="mb-update" onClick={() => setView({ ...view, archiveLimit: view.archiveLimit + 20 })}>查看更多历史记录</button>}
          </section>}
          <p className="cat-footnote">{daily ? "DEX Screener 每 30 秒刷新。24h 涨跌和成交额按交易对统计。" :
            "美元参考价来自 DEX Screener。近期涨跌按最近至多 32 笔成交首尾价格计算，不足两笔显示 —。"}</p>
        </div>
      </div>
      {!favourites && <div className="cat-wallet-intro">
        <strong><Icon name="wallet" size={17} />独立交易钱包</strong>
        <span>{reviewMode ? "预览仅供查看，充提与交易已关闭。" : "可选 Hinkal 隐私充提，减少与主钱包的直接关联。买卖和发币仍在链上公开。"}</span>
        <a href="#/wallet">管理钱包 <Icon name="arrow-right" size={14} /></a>
      </div>}
    </main>
  );
}
