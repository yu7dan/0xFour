import { createElement, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Face, fmt } from "../components/SpotShared";
import type { Listing, Snapshot, Trade } from "../lib/spot";
import { age, Identity } from "./Market";
import "./feed.css";

type FeedProps = {
  snapshot?: Snapshot;
  saved: Listing[];
  live: boolean;
  incomplete: boolean;
  pick: (row: Listing) => void;
  compact?: boolean;
};

type Entry = { row: Listing; trade: Trade; id: string; amount: string };
type Cursor = { block: number; index: number; id?: string; live: boolean; stale: boolean };

function tradesFor(snapshot?: Snapshot) {
  if (!snapshot?.tape?.length) return [];
  const tokens = new Map(snapshot.listings.map(row => [row.address.toLowerCase(), row]));
  const trades: Entry[] = [];
  for (const trade of snapshot.tape) {
    const row = tokens.get(trade.address.toLowerCase());
    if (!row) continue;
    trades.push({
      row, trade, id: `${trade.tx.toLowerCase()}-${trade.index}`,
      amount: +trade.bnb > 0 && +trade.bnb < 0.0001 ? "<0.0001" : fmt(trade.bnb, 3),
    });
  }
  return trades;
}

export function SideFeed({ snapshot, saved, live, incomplete, pick, compact = false }: FeedProps) {
  const trades = useMemo(() => tradesFor(snapshot), [snapshot]);
  const [buy, filter] = useState<boolean>();
  const [held, hold] = useState<{ rows: Entry[]; unread: number }>();
  const visible = useMemo(() => buy === undefined ? trades : trades.filter(({ trade }) => trade.buy === buy), [trades, buy]);
  const scroll = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLButtonElement>(null);
  const dial = useRef<HTMLElement>(null);
  const cursor = useRef<Cursor>(undefined);
  const [, tick] = useState(0);
  const populated = !!trades.length;
  useEffect(() => {
    if (!populated) return;
    const timer = window.setInterval(() => {
      if (!document.hidden && dial.current?.offsetWidth) tick(t => t + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [populated]);

  const now = Math.floor(Date.now() / 1000);
  const stale = incomplete || !!snapshot?.partial || !!snapshot?.stale ||
    (live && !!snapshot && now - snapshot.timestamp > 60);
  const recent = stale ? 0 : visible.reduce((count, { trade }) =>
    trade.time > now - 30 ? count + 1 : count, 0);

  // Compare against the unfiltered chain position so backfills, filters and
  // recovery from stale data never appear as new trades.
  useLayoutEffect(() => {
    if (!snapshot) {
      cursor.current = undefined;
      return;
    }
    const previous = cursor.current;
    const head = trades[0];
    const block = head?.trade.block ?? snapshot.to;
    const index = head?.trade.index ?? -1;
    if (previous && previous.live === live && (block < previous.block ||
        (block === previous.block && index <= previous.index))) {
      previous.stale = stale;
      return;
    }
    cursor.current = { block, index, id: head?.id, live, stale };
    if (!previous || previous.live !== live || previous.stale || stale) return;
    let incoming = 0;
    for (const { trade, id } of visible) {
      if (id === previous.id || trade.block < previous.block ||
          (trade.block === previous.block && trade.index <= previous.index)) break;
      incoming++;
    }
    if (!incoming) return;
    if (held) {
      hold(current => current && { ...current, unread: current.unread + incoming });
      return;
    }
    const row = first.current;
    if (!row || visible[0]!.trade.time <= Math.floor(Date.now() / 1000) - 30 ||
        document.hidden || document.documentElement.dataset.motion === "reduced" ||
        window.matchMedia("(prefers-reduced-motion: reduce)").matches || !row.offsetWidth) return;
    row.dataset.arrival = "";
    dial.current?.setAttribute("latest", visible[0]!.id);
    const timer = window.setTimeout(() => delete row.dataset.arrival, 900);
    return () => {
      window.clearTimeout(timer);
      delete row.dataset.arrival;
    };
  }, [snapshot, trades, visible, live, stale, held]);

  function resume() {
    if (scroll.current) scroll.current.scrollTop = 0;
    hold(undefined);
  }
  function pause() {
    hold({ rows: visible, unread: 0 });
  }

  const gauge = createElement("sakuga-dial", {
    ref: dial, "aria-hidden": true, count: recent,
    inactive: stale || !!held ? "" : undefined,
  });
  const status = stale ? "行情延迟或不完整" : !snapshot ? "正在同步成交…" : `近 30 秒 ${recent} 笔`;
  const empty = `近期暂无${buy === undefined ? "" : buy ? "买入" : "卖出"}成交`;
  function entry({ id, row, trade, amount }: Entry, index: number) {
    const name = row.symbol || row.name;
    const description = `${name} · ${trade.buy ? "买入" : "卖出"} ${trade.bnb} BNB`;
    const elapsed = age(trade.time);
    return (
      <button className="side-trade" key={id} ref={index === 0 ? first : undefined}
        onClick={() => pick(row)} title={description} aria-label={`${description}，${elapsed}`}>
        <Face row={row} />
        <bdi>{name}</bdi>
        <small>{elapsed.replace(" ", "").replace("前", "")}</small>
        <span className={trade.buy ? "positive" : "negative"}>
          {trade.buy ? "+" : "−"}{amount} BNB
        </span>
      </button>
    );
  }

  if (compact) return (
    <section className="feed-ticker" aria-label="最近成交">
      {gauge}
      <h2>{live ? stale ? "最近成交" : "实时成交" : "演示成交"}
        <small>{stale ? "行情延迟" : status}</small>
      </h2>
      {visible[0] ? entry(visible[0], 0) : <small>{snapshot && !stale ? empty : "—"}</small>}
    </section>
  );

  return (
    <div className="side-feed">
      <section>
        <h2>自选</h2>
        {saved.length ? (
          <div className="side-stars">
            {saved.map(row => (
              <button key={row.address} onClick={() => pick(row)}><Identity row={row} /></button>
            ))}
          </div>
        ) : <p>点亮代币的星标，它就会显示在这里。</p>}
      </section>
      <section className="feed-tape">
        <header>
          <h2>{gauge}{stale ? "最近成交" : "实时成交"}</h2>
          <div role="group" aria-label="成交方向">
            {[true, false].map(side => (
              <button key={String(side)} className={side ? "positive" : "negative"}
                aria-pressed={buy === side} onClick={() => {
                  resume();
                  filter(buy === side ? undefined : side);
                }}>
                {side ? "买入" : "卖出"}
              </button>
            ))}
          </div>
        </header>
        <div className="feed-status">
          <small>{!live && "演示 · "}{held && !stale ? "已暂停" : status}</small>
          {held ? (
            <button onClick={resume}>{held.unread > 0 && `${held.unread} 笔新成交 · `}恢复</button>
          ) : visible.length > 0 && <button onClick={pause}>暂停</button>}
        </div>
        <div className="feed-scroll" ref={scroll}
          onFocus={event => {
            if (!held && event.target.matches(":focus-visible")) pause();
          }}
          onScroll={event => {
            if (!held && event.currentTarget.scrollTop > 2) pause();
          }}>
          {snapshot && !stale && !visible.length && !held && <p>{empty}</p>}
          {(held?.rows ?? visible).map(entry)}
        </div>
      </section>
    </div>
  );
}
