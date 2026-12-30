import { useState } from "react";
import type { Address } from "viem";
import { emptySearchState, type Detail, type DexBoard, type Snapshot } from "../lib/spot.js";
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

function Tracked({ address, watch }: { address: Address; watch: Watch }) {
  const { data, error } = useRead<Detail>("token/" + address, 30000);
  return (
    <div className="cat-saved">
      <Star address={address} watch={watch} />
      <a href={tokenUrl(address)}>
        {data ? <Token row={data.listing} showSource /> : short(address)}
        <span>{data ? <Price value={data.listing.price} /> : (error ?? "读取中…")}</span>
        <Icon name="chevron-right" />
      </a>
    </div>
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
  const rows = filterAndSortListings(all, {
    query,
    favourites,
    stars: watch.stars,
    source,
    stage,
    sort,
  });
  const missing = favourites
    ? watch.stars.filter((a) => !all.some((t) => a === t.address) && a.toLowerCase().includes(filter))
    : [];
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
                <Token row={byAddr.get(row.address) ?? row} showSource />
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
          仅统计近期活跃或新发行的 BNB 内盘，最多 80 个。美元参考价来自 DEX Screener。
        </p>
      )}
    </>
  );
}
