import { useMemo, useRef, useState, type ReactNode } from "react";
import type { Address } from "viem";
import { Icon } from "../components/UI";
import { ProjectLinks } from "../components/ProjectLinks";
import { Face, fmt, Price, short, type Watch } from "../components/SpotShared";
import { marketPage, marketStats, tradeChange } from "../lib/marketBoard";
import {
  filterAndSortListings,
  listingProgressPct,
  type MarketSourceFilter,
  type MarketSortKey,
} from "../lib/tokenAnalytics";
import type { Listing, Snapshot } from "../lib/spot";
import { Chart } from "./Chart";
import { Meter, Tabs } from "./Controls";
import { Select } from "./Select";

export const age = (timestamp?: number) => {
  if (!timestamp) return "—";
  const seconds = Math.max(0, Math.floor(Date.now() / 1000) - timestamp);
  return seconds < 60
    ? `${seconds} 秒前`
    : seconds < 3600
      ? `${Math.floor(seconds / 60)} 分前`
      : seconds < 86400
        ? `${Math.floor(seconds / 3600)} 小时前`
        : `${Math.floor(seconds / 86400)} 天前`;
};
function Move({ row }: { row: Listing }) {
  const d = tradeChange(row.trend);
  if (d === null) return <small>—</small>;
  return (
    <b className={d >= 0 ? "positive" : "negative"}>
      {d > 0 ? "+" : ""}
      {d.toFixed(2)}%
    </b>
  );
}
function Star({ address, symbol, watch }: { address: Address; symbol?: string; watch: Watch }) {
  const key = address.toLowerCase();
  const saved = watch.stars.find((star) => star.toLowerCase() === key);
  return (
    <button
      className="star"
      aria-label={(saved ? "取消自选 " : "加入自选 ") + (symbol || short(address))}
      aria-pressed={!!saved}
      onClick={(e) => {
        if (!saved) {
          const box = e.currentTarget.getBoundingClientRect();
          window.SakugaFX.starNova(
            scrollX + box.left + box.width / 2,
            scrollY + box.top + box.height / 2,
            {
              r: 42,
            },
          );
        }
        watch.toggle(saved ?? address);
      }}
    >
      <Icon name="star" size={18} />
    </button>
  );
}
export function Identity({ row }: { row: Listing }) {
  return (
    <>
      <Face row={row} />
      <span className="identity">
        <bdi>{row.symbol || row.name}</bdi>
        <small>
          {row.name} · {short(row.address)}
        </small>
      </span>
    </>
  );
}
function pct(row: Listing) {
  return row.graduated
    ? "已毕业"
    : Number(row.target) > 0
      ? `${fmt(listingProgressPct(row), 3)}%`
      : "—";
}
type Props = { pick: (row: Listing) => void; watch: Watch };
export function Hero({
  row,
  pick,
  watch,
  detail = false,
}: { row: Listing; detail?: boolean } & Props) {
  return (
    <article className="focus">
      <header>
        <Face row={row} />
        <div className="grow">
          <div className="line">
            <h2>
              <bdi>{row.symbol || row.name}</bdi>
            </h2>
            <span className="chip">{row.source}</span>
          </div>
          <small>
            {row.name} · {age(row.launchedAt)}
          </small>
        </div>
        <Star address={row.address} symbol={row.symbol} watch={watch} />
        {!detail && (
          <button
            className="enter"
            aria-label={"打开 " + row.symbol}
            onClick={() => pick(row)}
          >
            <Icon name="arrow-up-right" size={22} />
          </button>
        )}
      </header>
      {detail && <ProjectLinks profile={row} variant="demo" />}
      <div className="quote line">
        <strong><Price value={row.price} /></strong>
        <small>BNB</small>
        {row.trend.length > 1 && <Move row={row} />}
      </div>
      <div className="facts">
        <span>
          成交量 <b>{fmt(row.volume, 4)} BNB</b>
        </span>
        <span>
          笔数 <b>{row.trades}</b>
        </span>
        <span>
          {row.graduated ? "" : "进度 "}
          <b>{pct(row)}</b>
        </span>
      </div>
      {row.trend.length < 2 && !row.graduated && Number(row.target) > 0 && (
        <div className="launch-progress">
          <Meter pct={listingProgressPct(row)} />
          <small>已募 {fmt(row.raised, 4)} / {fmt(row.target, 4)} BNB</small>
        </div>
      )}
      <Chart key={row.address} points={row.trend} />
    </article>
  );
}
export function Tape({ snapshot, pick, address }: { snapshot: Snapshot; pick: Props["pick"]; address?: Address }) {
  const byAddress = new Map(snapshot.listings.map((row) => [row.address.toLowerCase(), row]));
  const trades = snapshot.tape?.filter((t) => byAddress.has(t.address.toLowerCase()) && (!address || t.address.toLowerCase() === address.toLowerCase())).slice(0, 16);
  if (!trades?.length) return <small>近期暂无成交</small>;
  return (
    <div className="tape">
      {trades.map((t) => {
        const row = byAddress.get(t.address.toLowerCase())!;
        return (
          <button key={`${t.tx}-${t.index}`} onClick={() => pick(row)}>
            <Face row={row} />
            <span className="grow">
              <bdi>{row.symbol}</bdi>
              <small>{age(t.time)}</small>
            </span>
            <span className={t.buy ? "positive" : "negative"}>
              {t.buy ? "买入" : "卖出"}
              <small>{fmt(t.bnb, 3)} BNB</small>
            </span>
          </button>
        );
      })}
    </div>
  );
}
export type WatchRow = { address: Address; listing?: Listing; status?: string };
type PageView = { scope: string; number: number; size: number; order?: Address[] };

export function ListingBoard({ rows, scope, watch, pick, watchOnly, pending, paused, empty }: {
  rows: (Listing | WatchRow)[];
  scope: string;
  watch: Watch;
  pick: (address: Address, listing?: Listing) => void;
  watchOnly?: boolean;
  pending?: boolean;
  paused?: boolean;
  empty: ReactNode;
}) {
  const table = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<PageView>({ scope, number: 1, size: 10 });
  if (view.scope !== scope) setView({ scope, number: 1, size: view.size });
  const order = watchOnly ? view.order?.filter((a) => watch.stars.includes(a)) : view.order;
  const page = marketPage(rows, order?.length ? order : undefined, view.number, view.size);
  const offset = (page.number - 1) * view.size;
  const first = Math.max(1, Math.min(page.number - 1, page.pages - 2));
  function turn(number: number, size = view.size) {
    // Freeze addresses, never prices. A dropped address keeps its slot until refresh.
    setView({ scope, number, size, order: page.ranks });
    table.current?.scrollIntoView({ block: "start" });
  }
  if (!page.total) return empty && <div className="board board-empty">{empty}</div>;
  return (
    <div className="board" ref={table}>
      <div className="row legend">
        <span />
        <span>{!paused && "#"}</span>
        <span>代币</span>
        <span>价格 · BNB</span>
        <span>走势</span>
        <span>近期涨跌</span>
        <span>成交量 · BNB</span>
        <span>笔数</span>
        <span>发行时间</span>
        <span>进度</span>
      </div>
      {page.changed && !pending && !paused && (
        <button className="update-ranks" onClick={() => setView({ scope, number: 1, size: view.size })}>
          <Icon name="refresh-cw" size={14} />
          {page.added > 0 && `${page.added} 个新代币 · `}更新排名
        </button>
      )}
      {page.items.map(({ address, row }, i) => {
        const listing = row && ("symbol" in row ? row : row.listing);
        const status = !row ? "暂无当前报价" : "status" in row ? row.status : undefined;
        const quote = status ? undefined : listing;
        return (
          <div key={address} className="row">
            <Star address={address} symbol={listing?.symbol} watch={watch} />
            <small>{!paused && offset + i + 1}</small>
            <button
              disabled={!listing && !watchOnly}
              title={address}
              onClick={() => {
                if (!view.order && !pending) setView({ ...view, order: page.ranks });
                pick(address, listing);
              }}
            >
              {status ? (
                <span className="identity">
                  <bdi>{listing?.symbol || short(address)}</bdi>
                  <small>{status}</small>
                </span>
              ) : listing && <Identity row={listing} />}
            </button>
            <strong><Price value={quote?.price ?? null} /></strong>
            {quote ? <Chart points={quote.trend} mini /> : <small>—</small>}
            {quote ? <Move row={quote} /> : <small>—</small>}
            <span>{quote ? fmt(quote.volume, 4) : "—"}</span>
            <span>{quote?.trades ?? "—"}</span>
            <span>{age(quote?.launchedAt)}</span>
            <span>{quote ? pct(quote) : "—"}</span>
          </div>
        );
      })}
      {(page.total > 10 || view.size !== 10) && (
        <nav className="market-pages" aria-label={watchOnly ? "自选分页" : "行情分页"}>
          <label>每页
            <select aria-label="每页条数" value={view.size} onChange={(e) => turn(1, Number(e.target.value))}>
              {[10, 20, 50].map((n) => <option key={n}>{n}</option>)}
            </select>
          </label>
          <small>{offset + 1}–{offset + page.items.length} / {page.total}</small>
          <button disabled={page.number === 1} aria-label="上一页" onClick={() => turn(page.number - 1)}>
            <Icon name="arrow-left" />
          </button>
          {Array.from({ length: Math.min(3, page.pages) }, (_, i) => first + i).map((n) => (
            <button key={n} aria-current={n === page.number ? "page" : undefined} onClick={() => turn(n)}>{n}</button>
          ))}
          <button disabled={page.number === page.pages} aria-label="下一页" onClick={() => turn(page.number + 1)}>
            <Icon name="arrow-right" />
          </button>
        </nav>
      )}
    </div>
  );
}

const tabs = ["全部", "最新发行", "热门", "即将毕业", "已毕业"];
export function Market({
  snapshot,
  pick,
  watch,
}: { snapshot: Snapshot } & Props) {
  const [filter, select] = useState(0);
  const [source, engine] = useState<MarketSourceFilter>("all");
  const [sort, order] = useState<MarketSortKey>();
  const [tabKey, resetTabs] = useState(0);
  const stats = useMemo(() => marketStats(snapshot), [snapshot]);
  const overview = !!stats && filter === 0 && source === "all";
  // A volume showcase needs a leader and three other active launches.
  const sparse = useMemo(() => {
    let active = 0;
    for (const row of snapshot.listings) {
      if (row.trades > 0) active++;
      if (active === 4) return false;
    }
    return true;
  }, [snapshot.listings]);
  const featuredSort = sparse ? "new" : "volume";
  const ranking = sort ?? (filter === 1 ? "new" : filter === 3 ? "progress" : filter === 2 ? "volume" : featuredSort);
  const { rows, lead, other, near } = useMemo(() => {
    const options = {
      source,
      stars: [],
      query: "",
      favourites: false,
      sort: stats ? ranking : "new",
      stage: filter === 4 ? "graduated" : filter === 3 ? "curve" : "all",
    } satisfies Parameters<typeof filterAndSortListings>[1];
    const sorted = filterAndSortListings(snapshot.listings, options);
    const rows = filter === 3 ? sorted.filter((r) => listingProgressPct(r) >= 80)
      : filter === 2 ? sorted.filter((r) => r.trades > 0) : sorted;
    const top = !overview ? [] : ranking === featuredSort ? rows
      : filterAndSortListings(snapshot.listings, { ...options, sort: featuredSort });
    const near = top.filter((r) => !r.graduated && listingProgressPct(r) >= 80)
      .sort((a, b) => listingProgressPct(b) - listingProgressPct(a)).slice(0, 4);
    return { rows, lead: top[0], other: top.slice(1, 4), near };
  }, [snapshot.listings, source, stats, ranking, filter, overview, featuredSort]);
  function change(i: number) {
    select(i);
    order(undefined);
  }
  function reset() {
    change(0);
    engine("all");
    resetTabs((key) => key + 1);
  }
  return (
    <>
      <div className="filters">
        <div className="rail" key={tabKey}>
          <Tabs names={tabs} select={change} />
        </div>
        <div className="engine">
          {rows.length > 0 && (filter !== 0 || source !== "all" || sort) && (
            <button className="reset-market" onClick={reset}>重置筛选</button>
          )}
          <Icon name="layers" />
          <Select<MarketSourceFilter>
            label="发行引擎"
            value={source}
            options={[
              { value: "all", label: "全部引擎" },
              { value: "Classic", label: "Classic" },
              { value: "OpenFour", label: "OpenFour" },
            ]}
            onChange={engine}
          />
        </div>
      </div>
      {lead && (
        <div className={"showcase" + (other.length ? " paired" : "")}>
          <Hero row={lead} pick={pick} watch={watch} />
          {!!other.length && (
            <section className="hot">
              <header>
                <Icon name={sparse ? "layers" : "flame"} size={21} />
                <h2>{sparse ? "其他发行" : "热门代币"}</h2>
                <small>{sparse ? "按发行时间" : "按成交量"}</small>
              </header>
              {other.map((row) => (
                <button key={row.address} onClick={() => pick(row)}>
                  <Face row={row} />
                  <span className="identity">
                    <bdi>{row.symbol || row.name}</bdi>
                    <small>{sparse ? age(row.launchedAt) : `${fmt(row.volume, 4)} BNB`}</small>
                  </span>
                  {sparse ? (
                    <span className="launch-quote">
                      <b><Price value={row.price} /> BNB</b>
                      <small>{row.trades ? `${row.trades} 笔成交` : "等待首笔成交"}</small>
                    </span>
                  ) : (
                    <><Chart points={row.trend} mini /><Move row={row} /></>
                  )}
                </button>
              ))}
            </section>
          )}
        </div>
      )}
      {!!near.length && (
        <section className="graduating">
          <header>
            <Icon name="zap" size={21} />
            <h2>即将毕业</h2>
            <small>募资进度 ≥ 80%</small>
          </header>
          <div>
            {near.map((row) => (
              <button key={row.address} onClick={() => pick(row)}>
                <span className="line">
                  <Face row={row} />
                  <bdi>{row.symbol}</bdi>
                  <strong>{pct(row)}</strong>
                </span>
                <Meter pct={listingProgressPct(row)} />
                <small>
                  还差{" "}
                  {fmt(Math.max(0, Number(row.target) - Number(row.raised)), 4)}{" "}
                  BNB
                </small>
              </button>
            ))}
          </div>
        </section>
      )}
      <section className="ranking">
        <header>
          <h2>{tabs[filter]}代币</h2>
          {!!stats && <span className="count">{rows.length}</span>}
          {overview && (
            <small>
              已毕业 {stats.graduated}　成交 {stats.trades} 笔 ·{" "}
              {fmt(stats.volume, 4)} BNB
            </small>
          )}
          {!stats ? <span className="ranking-paused" role="status">排名暂停</span> : <div className="engine">
            <Icon name="list-filter" />
            <Select<MarketSortKey>
              label="排序"
              value={ranking}
              options={[
                { value: "volume", label: "成交量" },
                { value: "new", label: "发行时间" },
                { value: "trades", label: "成交笔数" },
                { value: "progress", label: "募资进度" },
              ]}
              onChange={order}
            />
          </div>}
        </header>
        <ListingBoard
          rows={rows}
          scope={`${filter}:${source}:${sort ?? ""}:${tabKey}`}
          watch={watch}
          pick={(_, row) => { if (row) pick(row); }}
          paused={!stats}
          empty={
            <p>
              {stats ? "当前筛选条件下没有代币" : "行情同步中，暂无可显示的代币"}
              <button onClick={reset}>重置筛选</button>
            </p>
          }
        />
        <p className="hint">
          近 {(snapshot.to - snapshot.from + 1).toLocaleString()}{" "}
          个区块的成交量和笔数 · 涨跌按最近至多 32 笔成交计算
        </p>
      </section>
    </>
  );
}
