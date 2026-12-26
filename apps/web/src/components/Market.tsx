import React from "react";
import { fmtCompactNum, fmtPrice, shortAddr, type TokenItem } from "../lib/marketApi.js";
import {
  Badge,
  Bar,
  Bnb,
  Change,
  Coin,
  Countdown,
  Icon,
  Spark,
  deadline,
  group,
  pct,
  price,
  progress,
  stage,
} from "./UI.js";

interface Props {
  filter: number;
  setFilter: (n: number) => void;
  sort: string;
  setSort: (s: string) => void;
  tokens: TokenItem[];
  zh: boolean;
  ts: number;
  query: string;
  open: (addr: string) => void;
  favorite: (a: TokenItem) => React.ReactNode;
  stars: string[];
  watch: boolean;
  toggle: () => void;
  loading: boolean;
  offline: boolean;
  retry: () => void;
  reset: () => void;
  create?: () => void;
}

export function Market({
  filter,
  setFilter,
  sort,
  setSort,
  tokens,
  zh,
  ts,
  query,
  open,
  favorite,
  stars,
  watch,
  toggle,
  loading,
  offline,
  retry,
  reset,
  create,
}: Props) {
  const l = (en: string, cn: string) => (zh ? cn : en);

  const sorters: Record<string, (t: TokenItem) => number> = {
    new: (a) => a.blockNumber,
    volume: (a) => Number(a.volume24h || 0),
    price: (a) => price(a) || 0,
    progress: (a) => progress(a),
    time: (a) => -deadline(a),
  };

  const list = tokens
    .filter(
      (a) =>
        (!filter || group(a) === filter - 1) &&
        (!watch || stars.includes(a.address)) &&
        [a.symbol, a.name, a.creator, a.address]
          .join(" ")
          .toLowerCase()
          .includes(query.trim().toLowerCase())
    )
    .sort((a, b) => (sorters[sort]?.(b) ?? 0) - (sorters[sort]?.(a) ?? 0));

  const hot = [...tokens]
    .sort((a, b) => (sorters.volume?.(b) ?? 0) - (sorters.volume?.(a) ?? 0) || b.blockNumber - a.blockNumber)
    .slice(0, 4);

  return (
    <>
      {hot.length > 0 && !query && (
        <>
          <div className="between">
            <h2 className="inline">
              <Icon name="flame" size={22} />
              {hot.some((a) => !!a.volume24h)
                ? l("Trending now", "当前热门")
                : l("Latest launches", "最新隐私发射")}
            </h2>
            <span className="pill">
              <Icon name="bnb" />
              BNB Smart Chain Testnet
            </span>
          </div>
          <div className="cards" style={{ "--num": hot.length } as React.CSSProperties}>
            {hot.map((a, i) => {
              const g = group(a);
              const px = price(a);
              return (
                <button
                  type="button"
                  className="tile"
                  key={a.address}
                  onClick={() => open(a.address)}
                  style={{ "--glow": ["#946aff", "#f976ac", "#23bdf6", "#9868fa"][i] } as React.CSSProperties}
                >
                  <div className="between">
                    <Coin token={a} />
                    {a.change24h != null ? <Change value={a.change24h} /> : <Badge token={a} zh={zh} />}
                  </div>
                  <div className="between">
                    <div>
                      <small>
                        {g === 0
                          ? l("Ticket / Countdown", "单票 / 关窗倒计时")
                          : g === 3
                            ? l("Cancelled · 100% Refund", "未满 3 票 · 全额退款")
                            : l("Fully diluted value", "全稀释估值")}
                      </small>
                      <div className="value">
                        {g === 0 ? (
                          <span>
                            {a.launch.denominationBnb} BNB · <Countdown token={a} ts={ts} zh={zh} />
                          </span>
                        ) : g === 3 ? (
                          <span>{a.launch.participantCount}/3</span>
                        ) : px ? (
                          <Bnb>{fmtCompactNum(px * Number(a.maxSupply), 4)}</Bnb>
                        ) : (
                          "—"
                        )}
                      </div>
                    </div>
                    <div>
                      <Spark prices={a.priceHistory} />
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </>
      )}

      <div className="between toolbar">
        <div className="tabs">
          {[l("All", "全部"), stage(0, zh), stage(1, zh), stage(2, zh), stage(3, zh)].map((s, i) => (
            <button
              type="button"
              className={filter === i ? "selected" : ""}
              key={s}
              onClick={() => {
                setFilter(i);
                setSort(["new", "time", "progress", "volume", "new"][i] ?? "new");
              }}
            >
              {s}
            </button>
          ))}
        </div>
        <div className="row">
          <button
            type="button"
            className={watch ? "selected" : "gray"}
            title={l("Watchlist", "自选")}
            onClick={toggle}
          >
            <Icon name="star" />
            {l("Watchlist", "自选")}
          </button>
          {create && (
            <button type="button" className="primary" onClick={create}>
              <Icon name="rocket" />
              {l("Create token", "创建代币")}
            </button>
          )}
        </div>
      </div>

      <div className="tablebox">
        {offline ? (
          <div className="empty">
            <Icon name="triangle-alert" size={28} />
            <h3>{l("Indexer temporarily unreachable", "链上索引服务暂时不可达")}</h3>
            <p>{l("Could not load real BSC Testnet markets. Retry once the service is online.", "未能拉取 BSC Testnet 实时市场数据，请稍后重试。")}</p>
            <button type="button" className="primary" onClick={retry}>
              {l("Retry", "重新加载")}
            </button>
          </div>
        ) : loading && !tokens.length ? (
          <div className="empty">
            <p>{l("Indexing BSC Testnet launches...", "正在同步 BSC Testnet 链上发射...")}</p>
          </div>
        ) : !list.length ? (
          <div className="empty">
            <Icon name="search" size={28} />
            <h3>{l("No matching tokens", "暂无匹配代币")}</h3>
            <p>
              {tokens.length
                ? l("Try clearing filters or search keywords.", "试试清除筛选条件或搜索词。")
                : l("Be the first to launch a privacy fair launch token on BSC Testnet.", "成为第一个在 BSC Testnet 发起隐私公平发射的创建者。")}
            </p>
            <div className="row" style={{ justifyContent: "center" }}>
              {tokens.length > 0 && (
                <button type="button" className="gray" onClick={reset}>
                  {l("Reset filters", "重置筛选")}
                </button>
              )}
              {create && (
                <button type="button" className="primary" onClick={create}>
                  {l("Create token", "创建代币")}
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="scroll">
            <table className="list">
              <thead>
                <tr>
                  <th>{l("Token", "代币")}</th>
                  <th>{l("Status", "阶段")}</th>
                  <th>
                    <button type="button" onClick={() => setSort("price")}>
                      {l("Price / Ticket", "价格 / 单票")}
                    </button>
                  </th>
                  <th>{l("24h", "24h 涨跌")}</th>
                  <th>
                    <button type="button" onClick={() => setSort("volume")}>
                      {l("24h Vol", "24h 成交量")}
                    </button>
                  </th>
                  <th>
                    <button type="button" onClick={() => setSort("progress")}>
                      {l("Progress", "进度")}
                    </button>
                  </th>
                  <th>{l("Creator", "创建者")}</th>
                </tr>
              </thead>
              <tbody>
                {list.map((a) => {
                  const g = group(a);
                  const px = price(a);
                  const prog = progress(a);
                  return (
                    <tr key={a.address} data-id={a.address} onClick={() => open(a.address)}>
                      <td>
                        <div className="row">
                          {favorite(a)}
                          <Coin token={a} />
                        </div>
                      </td>
                      <td>
                        <Badge token={a} zh={zh} />
                      </td>
                      <td>
                        {g === 0 ? (
                          <div>
                            <b>{a.launch.denominationBnb} BNB</b>
                            <div>
                              <small>{zh ? "均价结算" : "Uniform at close"}</small>
                            </div>
                          </div>
                        ) : g === 3 ? (
                          <span>—</span>
                        ) : px ? (
                          <div>
                            <b>{fmtPrice(px)} BNB</b>
                            <div>
                              <small>
                                {l("FDV", "市值")} {fmtCompactNum(px * Number(a.maxSupply), 3)} BNB
                              </small>
                            </div>
                          </div>
                        ) : (
                          <span>—</span>
                        )}
                      </td>
                      <td>
                        <Change value={a.change24h} />
                      </td>
                      <td>{a.volume24h != null ? <Bnb>{fmtCompactNum(a.volume24h, 4)}</Bnb> : "—"}</td>
                      <td>
                        <div>
                          {g === 0 ? (
                            <>
                              <b>
                                {a.launch.participantCount} / {a.launch.maxParticipants}
                              </b>
                              <div>
                                <small>
                                  {a.launch.participantCount >= a.launch.minParticipants
                                    ? zh
                                      ? "已满 3 票成团"
                                      : "Min 3 met"
                                    : zh
                                      ? `还差 ${a.launch.minParticipants - a.launch.participantCount} 票`
                                      : `${a.launch.minParticipants - a.launch.participantCount} more needed`}
                                </small>
                              </div>
                            </>
                          ) : (
                            <>
                              <b>{pct(prog)}</b>
                              <Bar value={prog} />
                            </>
                          )}
                        </div>
                      </td>
                      <td>
                        <small>{shortAddr(a.creator)}</small>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
