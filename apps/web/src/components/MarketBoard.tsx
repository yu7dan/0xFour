import { useCallback, useEffect, useReducer, useState } from "react";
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

function MarketRow({ address, listing, failed, watch, dex }: Row & { watch: Watch; dex?: DexListing }) {
  const row = failed ? undefined : listing;
  return (
    <div className="cat-grid cat-row">
      <Star address={address} watch={watch} />
      <a className="cat-hit" href={tokenUrl(address)}>
        {listing ? (
          <Token row={dex ?? listing} showSource />
        ) : (
          <span className="cat-unresolved" title={address}>
            {short(address)}
            <small>{failed ? "读取失败" : "读取中…"}</small>
          </span>
        )}
      </a>
      <span>
        <Price value={row?.price ?? null} />
        {dex && <small className="cat-usd" title="DEX Screener">{dollars(dex.usd)}</small>}
      </span>
      <span>{row?.volume == null ? "—" : fmt(row.volume)}</span>
      <span>{row?.trades ?? "—"}</span>
      <Spark points={row?.trend ?? []} />
      {row && (row.graduated || Number(row.target) > 0) ? <Progress row={row} /> : <span>—</span>}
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

function WatchRows({ watch, active, query }: { watch: Watch; active: Listing[]; query: string }) {
  const [details, setDetails] = useState<WatchDetails>({});
  const [round, refresh] = useReducer((n: number) => n + 1, 0);
  const { rows, queue, pending, failed } = selectWatchRows(watch.stars, active, details, query, round);
  const finish = useCallback((address: Address, listing?: Listing) => {
    setDetails((prev) => ({
      ...prev,
      [address]: { listing: listing ?? prev[address]?.listing, failed: !listing, round },
    }));
  }, [round]);

  // Only three detail readers can be mounted at once. Start the next poll
  // after the last one settles, so slow responses never starve later stars.
  useEffect(() => {
    if (queue.length || !watch.stars.length) return;
    const timer = window.setTimeout(refresh, 30000);
    return () => clearTimeout(timer);
  }, [queue.length, watch.stars.length, round]);

  const empty = !rows.length && !pending && !failed && emptySearchState(query, false, true);
  return (
    <>
      {queue.slice(0, 3).map((address) => (
        <WatchRead key={address} address={address} finish={finish} />
      ))}
      {rows.map((row) => <MarketRow key={row.address} {...row} watch={watch} />)}
      {!!pending && <p className="cat-watch-status" role="status">正在读取 {pending} 个自选代币…</p>}
      {!!failed && (
        <Notice message={`${failed} 个自选代币读取失败，搜索结果可能不完整。`} retry={refresh} />
      )}
      {empty && (
        <div className="cat-empty">
          <p>{query.trim() ? "自选中没有匹配的代币。" : empty.message}</p>
          {empty.address && (
            <a className="cat-cta" href={tokenUrl(empty.address)}>
              按合约地址查询 <Icon name="arrow-right" />
            </a>
          )}
        </div>
      )}
    </>
  );
}

function DexTable({ board, watch, query }: { board: DexBoard; watch: Watch; query: string }) {
  const [rank, sort] = useState<"volume24" | "cap" | "change24">("volume24");
  const rows = board.listings
    .filter((t) => matches(t, query))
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
              <Token row={r} showSource />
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

export function MarketBoard({
  watch,
  query,
  favourites,
}: {
  watch: Watch;
  query: string;
  favourites: boolean;
}) {
  const { data, error, retry } = useRead<Snapshot>("markets", 10000, 0, true);
  const [sort, order] = useState<MarketSortKey>("volume");
  const [source, setSource] = useState<MarketSourceFilter>("all");
  const [stage, setStage] = useState<MarketStageFilter>("all");
  const dex = useRead<DexBoard>(favourites ? "" : "dex", 30000);
  const daily = sort === "dex" && !favourites;
  const byAddr = new Map(dex.data?.listings.map((p) => [p.address, p]));
  const filter = query.trim().toLowerCase();
  const all = data?.listings ?? [];
  const fresh = all.filter((t) => t.created);
  const rows = favourites || daily ? [] : filterAndSortListings(all, {
    query,
    favourites,
    stars: watch.stars,
    source,
    stage,
    sort,
  });
  const showBoard = !daily && (!!data || favourites);
  const leader = [...all].sort((a, b) => Number(b.volume) - Number(a.volume))[0];
  const volume = all.reduce((v, t) => v + Number(t.volume), 0);
  const count = all.reduce((v, t) => v + t.trades, 0);
  const hasFacet = !favourites && (source !== "all" || stage !== "all");

  return (
    <>
      <div className="cat-heading">
        <div>
          <h1>{favourites ? "我的自选" : "市场雷达"}</h1>
          <small>{favourites ? "自选仅保存在本机浏览器" : "Four.meme / OpenFour · BNB 本位"}</small>
        </div>
        {data && <Sync data={data} />}
      </div>
      {!favourites && (
        <div className="cat-wallet-intro">
          <strong><Icon name="wallet" size={17} />独立交易钱包</strong>
          <span>
            {reviewMode
              ? "预览仅供查看，充提与交易已关闭。"
              : "可选 Hinkal 隐私充提，减少与主钱包的直接关联。买卖和发币仍在链上公开。"}
          </span>
          <a href="#/wallet">管理钱包 <Icon name="arrow-right" size={14} /></a>
        </div>
      )}
      {error && <Notice message={error} retry={retry} />}
      {!data && !error && !favourites && <Waiting />}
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
                ["progress", "近毕业"],
                ["dex", "24h 行情"],
              ] as const
            ).map(([s, label]) => (
              <button key={s} aria-pressed={sort === s} onClick={() => order(s)}>
                {label}
              </button>
            ))}
            <small>上方统计 · 近 {fmt(data.to - data.from + 1)} 区块内盘</small>
          </div>
          {!daily && (
            <div className="cat-facets" aria-label="引擎与状态筛选">
              <div className="cat-facet-group">
                {(
                  [
                    ["all", "全部引擎"],
                    ["Classic", "Classic"],
                    ["OpenFour", "OpenFour"],
                  ] as const
                ).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    aria-pressed={source === val}
                    onClick={() => setSource(val)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="cat-facet-group">
                {(
                  [
                    ["all", "全部阶段"],
                    ["curve", "内盘中"],
                    ["graduated", "已毕业"],
                  ] as const
                ).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    aria-pressed={stage === val}
                    onClick={() => setStage(val)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {hasFacet && (
                <small className="cat-facet-count">匹配 {rows.length} / {all.length}</small>
              )}
            </div>
          )}
        </>
      )}
      {daily && dex.error && (
        <Notice message="美元行情暂时不可用，内盘和交易报价可正常查询。" retry={dex.retry} />
      )}
      {daily && !dex.error && !dex.data && <div className="cat-empty">正在核对 DEX Screener 交易对…</div>}
      {daily && dex.data && <DexTable board={dex.data} query={filter} watch={watch} />}
      {showBoard && (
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
          {favourites && <WatchRows watch={watch} active={all} query={query} />}
          {rows.map((row) => (
            <MarketRow key={row.address} address={row.address} listing={row} watch={watch} dex={byAddr.get(row.address)} />
          ))}
          {!favourites && !rows.length &&
            (() => {
              const empty = emptySearchState(query, !!error, favourites, false);
              return (
                <div className="cat-empty">
                  <p>{hasFacet && !query.trim() ? "当前引擎或阶段筛选下暂无匹配代币。" : empty.message}</p>
                  {hasFacet && !query.trim() && (
                    <button
                      type="button"
                      className="cat-cta"
                      onClick={() => {
                        setSource("all");
                        setStage("all");
                      }}
                    >
                      重置筛选
                    </button>
                  )}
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
          {favourites
            ? "按加入时间从新到旧排列。近期样本外的代币单独更新，缺失数据以 — 显示。"
            : "仅统计近期活跃或新发行的 BNB 内盘，最多 80 个。美元参考价来自 DEX Screener。"}
        </p>
      )}
    </>
  );
}
