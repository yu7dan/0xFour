import { useCallback, useEffect, useReducer, useState } from "react";
import type { Address } from "viem";
import { useRead, type Watch } from "../components/SpotShared";
import { Icon } from "../components/UI";
import type { Detail, Listing } from "../lib/spot";
import { ListingBoard, type WatchRow } from "./Market";
import { Select } from "./Select";

type WatchDetails = Partial<Record<Address, { listing?: Listing; failed: boolean; round: number }>>;
type WatchSort = "added" | "volume" | "trades";

// Resolve all saved addresses before filtering. A search can match names that
// are still being fetched, even if they never appear in the market snapshot.
export function selectWatchRows(
  stars: Address[],
  active: Listing[],
  details: WatchDetails,
  query: string,
  round: number,
  demo = false,
) {
  const filter = query.trim().toLowerCase();
  const live = new Map(active.map((row) => [row.address.toLowerCase(), row]));
  const rows: WatchRow[] = [];
  const queue: Address[] = [];
  let pending = 0;
  let failed = 0;
  for (const address of stars) {
    const current = live.get(address.toLowerCase());
    const detail = demo ? undefined : details[address];
    const listing = current ?? detail?.listing;
    const unavailable = !current && detail?.failed;
    if (!current && !demo) {
      if (detail?.round !== round) queue.push(address);
      if (unavailable && detail?.round === round) failed++;
      else if (!listing || unavailable) pending++;
    }
    if (filter && ![address, listing?.name, listing?.symbol].some((v) => v?.toLowerCase().includes(filter))) continue;
    rows.push({
      address,
      listing,
      status: current ? undefined : demo ? "演示中暂无行情"
        : unavailable && detail?.round === round ? "读取失败"
        : !listing || unavailable ? "读取中…" : undefined,
    });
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

export function Watchlist({ watch, rows, pick, demo = false }: {
  watch: Watch;
  rows: Listing[];
  pick: (address: Address) => void;
  demo?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<WatchSort>("added");
  const [details, setDetails] = useState<WatchDetails>({});
  const [round, refresh] = useReducer((n: number) => n + 1, 0);
  const filter = query.trim().toLowerCase();
  const { rows: saved, queue, pending, failed } = selectWatchRows(watch.stars, rows, details, filter, round, demo);
  const finish = useCallback((address: Address, listing?: Listing) => {
    setDetails((prev) => ({
      ...prev,
      [address]: { listing: listing ?? prev[address]?.listing, failed: !listing, round },
    }));
  }, [round]);

  // Mount at most three readers. Start the next round only after the last
  // address settles, so a slow response cannot starve later addresses.
  useEffect(() => {
    if (demo || queue.length || !watch.stars.length) return;
    const timer = window.setTimeout(refresh, 30000);
    return () => clearTimeout(timer);
  }, [demo, queue.length, watch.stars.length, round]);

  if (sort !== "added") {
    saved.sort((a, b) => (b.status ? -1 : Number(b.listing?.[sort] ?? -1))
      - (a.status ? -1 : Number(a.listing?.[sort] ?? -1)));
  }

  return (
    <section className="ranking studio-watch">
      <header>
        <h1>我的自选</h1>
        <span className="count">{watch.stars.length}</span>
        <small>仅保存在本机浏览器</small>
        {!!watch.stars.length && <div className="engine">
          <Icon name="list-filter" />
          <Select<WatchSort>
            label="自选排序"
            value={sort}
            options={[
              { value: "added", label: "最近加入" },
              { value: "volume", label: "成交量" },
              { value: "trades", label: "成交笔数" },
            ]}
            onChange={setSort}
          />
        </div>}
      </header>
      {!watch.stars.length ? (
        <div className="board watch-empty">
          <Icon name="star" size={28} />
          <h2>还没有自选代币</h2>
          <small>点击代币旁的星标，在这里跟踪行情。</small>
          <a href="#/">浏览市场 <Icon name="arrow-right" /></a>
        </div>
      ) : (
        <>
          <label className="watch-search line">
            <Icon name="search" />
            <input
              type="search"
              aria-label="搜索自选代币"
              placeholder="搜索自选代币或合约地址"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          {queue.slice(0, 3).map((address) => (
            <WatchRead key={address} address={address} finish={finish} />
          ))}
          {!!pending && <p className="watch-reading" role="status">正在读取 {pending} 个自选代币…</p>}
          {!!failed && (
            <div className="warn" role="status">
              {failed} 个自选代币读取失败{filter && "，搜索结果可能不完整"}
              <button onClick={refresh}>重新读取</button>
            </div>
          )}
          <ListingBoard
            rows={saved}
            scope={`${sort}:${filter}`}
            watch={watch}
            pick={pick}
            watchOnly
            pending={!!pending}
            empty={pending || failed ? null : (
              <p>自选中没有匹配的代币<button onClick={() => setQuery("")}>清空搜索</button></p>
            )}
          />
          {!!saved.length && (
            <p className="hint">成交量和笔数按各代币最近读取的区块统计 · 涨跌按最近至多 32 笔成交计算</p>
          )}
        </>
      )}
    </section>
  );
}
