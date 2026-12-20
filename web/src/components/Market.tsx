import { TokenItem, fmtCompactNum, fmtPrice, shortAddr } from "@/lib/api";
import {
  Badge,
  Bar,
  Coin,
  Bnb,
  Change,
  Countdown,
  Icon,
  Spark,
  stage,
  progress,
  price,
  pct,
  deadline,
  group,
} from "./UI";
interface Props {
  readOnly?: boolean;
  filter: number;
  setFilter: (n: number) => void;
  sort: string;
  setSort: (s: string) => void;
  tokens: TokenItem[];
  zh: boolean;
  ts: number;
  query: string;
  open: (s: string) => void;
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
  readOnly = false,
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
  const sealed = filter === 1,
    trading = filter === 2,
    graduated = filter === 3;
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
          .includes(query.trim().toLowerCase()),
    )
    .sort((a, b) => sorters[sort](b) - sorters[sort](a));
  const hot = [...tokens]
    .sort((a, b) => sorters.volume(b) - sorters.volume(a))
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
                : l("Latest launches", "最新发射")}
            </h2>
            <span className="pill">
              <Icon name="bnb" />
              BNB Chain
            </span>
          </div>
          <div
            className="cards"
            style={{ "--num": hot.length } as React.CSSProperties}
          >
            {hot.map((a, i) => (
              <button
                className="tile"
                key={a.address}
                onClick={() => open(a.address)}
                style={
                  {
                    "--glow": ["#946aff", "#f976ac", "#23bdf6", "#9868fa"][i],
                  } as React.CSSProperties
                }
              >
                <div className="between">
                  <Coin token={a} />
                  {a.change24h != null ? (
                    <Change value={a.change24h} />
                  ) : (
                    <Badge token={a} zh={zh} />
                  )}
                </div>
                <div className="between">
                  <div>
                    <small>
                      {group(a)
                        ? l("Fully diluted value", "全稀释估值")
                        : l("Sealed launch", "密封发行")}
                    </small>
                    <div className="value">
                      {group(a) ? (
                        price(a) ? (
                          <Bnb>
                            {fmtCompactNum(price(a)! * +a.maxSupply, 4)}
                          </Bnb>
                        ) : (
                          "—"
                        )
                      ) : (
                        <Countdown token={a} ts={ts} zh={zh} />
                      )}
                    </div>
                  </div>
                  <div>
                    <Spark prices={a.priceHistory} />
                  </div>
                </div>
              </button>
            ))}
          </div>
        </>
      )}
      <div className="between toolbar">
        <div className="tabs">
          {[l("All", "全部"), stage(0, zh), stage(1, zh), stage(2, zh)].map(
            (s, i) => (
              <button
                className={filter === i ? "selected" : ""}
                key={s}
                onClick={() => {
                  setFilter(i);
                  setSort(["new", "time", "progress", "volume"][i]);
                }}
              >
                {s}
              </button>
            ),
          )}
        </div>
        <div className="row">
          <button
            className={watch ? "selected" : "gray"}
            title={l("Watchlist", "自选")}
            onClick={toggle}
          >
            <Icon name="star" />
            <span className="desk">{l("Watchlist", "自选")}</span>
          </button>
          <select
            aria-label="Sort"
            className="desk"
            value={sort}
            onChange={(e) => setSort(e.target.value)}
          >
            <option value="new">{l("Newest", "最新")}</option>
            <option value="price">{l("Price", "价格")}</option>
            {sealed ? (
              <option value="time">{l("Ending soon", "即将截止")}</option>
            ) : (
              <option value="volume">{l("24h volume", "24h 成交量")}</option>
            )}
            {trading && (
              <option value="progress">{l("Progress", "毕业进度")}</option>
            )}
          </select>
        </div>
      </div>
      {offline && (
        <div className="notice" role="status">
          {tokens.length
            ? l("Market updates paused. Showing the last known prices.", "行情更新中断，当前显示上次获取的价格。")
            : l("Could not load markets. Check your connection.", "无法加载行情，请检查网络连接。")}{" "}
          <button onClick={retry}>{l("Retry", "重试")}</button>
        </div>
      )}
      <div className="tablebox list">
        <table>
          <thead>
            <tr>
              {[
                l("Token", "代币"),
                filter ? l("Creator", "发币人") : l("Market", "市场"),
                sealed
                  ? l("Time left", "剩余时间")
                  : l("Price · BNB", "价格 · BNB"),
                sealed ? l("Orders", "认购笔数") : "24h",
                sealed ? l("Fixed price", "固定单价") : "FDV · BNB",
                sealed
                  ? l("Supply", "认购额度")
                  : l("24h vol · BNB", "24h 成交量 · BNB"),
                sealed
                  ? l("Access", "资格")
                  : trading
                    ? l("Progress", "毕业进度")
                    : graduated
                      ? l("Pool", "池子")
                      : l("Launch", "发射状态"),
                "",
              ].map((s) => (
                <th key={s}>{s}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {list.map((a) => {
              const n = group(a),
                px = price(a);
              return (
                <tr
                  data-id={a.address}
                  key={a.address}
                  onClick={() => open(a.address)}
                >
                  <td>
                    <div className="row">
                      {favorite(a)}
                      <div>
                        <Coin token={a} />
                        <span className="mob muted">{stage(n, zh)}</span>
                      </div>
                      <button
                        className="ico"
                        aria-label="Copy contract"
                        onClick={(e) => {
                          e.stopPropagation();
                          navigator.clipboard.writeText(a.address);
                        }}
                      >
                        <Icon name="copy" size={14} />
                      </button>
                    </div>
                  </td>
                  <td>
                    {filter ? (
                      shortAddr(a.creator)
                    ) : (
                      <Badge token={a} zh={zh} />
                    )}
                  </td>
                  <td>
                    {sealed ? (
                      <Countdown token={a} ts={ts} zh={zh} />
                    ) : px ? (
                      fmtPrice(px)
                    ) : (
                      "—"
                    )}
                  </td>
                  <td>
                    {sealed ? a.commitCount : <Change value={a.change24h} />}
                  </td>
                  <td>
                    {sealed ? (
                      <Bnb>{fmtPrice(a.initialPrice)}</Bnb>
                    ) : n && px ? (
                      fmtCompactNum(px * +a.maxSupply, 4)
                    ) : (
                      "—"
                    )}
                  </td>
                  <td>
                    {sealed
                      ? fmtCompactNum(a.sealedSupplyCap)
                      : a.volume24h != null
                        ? fmtCompactNum(a.volume24h, 5)
                        : "—"}
                  </td>
                  <td>
                    {sealed ? (
                      a.privacy?.zkEnabled ? (
                        "ZK"
                      ) : (
                        l("Public", "公开")
                      )
                    ) : n === 0 ? (
                      <Countdown token={a} ts={ts} zh={zh} />
                    ) : n === 1 ? (
                      <>
                        {pct(progress(a))}
                        <Bar value={progress(a)} />
                      </>
                    ) : (
                      <span className="inline">
                        <Icon name="pcs" />
                        PancakeSwap
                      </span>
                    )}
                  </td>
                  <td>
                    <button className={"mini " + (n ? "gray" : "selected")}>
                      {readOnly
                        ? l("Inspect", "详情")
                        : [
                            l("Join", "参与"),
                            l("View", "查看"),
                            l("Trade", "交易"),
                            l("Swap", "兑换"),
                          ][a.privacy?.lifecyclePhase ?? 2]}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!list.length && !offline && (
          <div className="empty" role="status">
            {loading ? (
              l("Loading markets…", "正在加载市场…")
            ) : !tokens.length ? (
              <>
                <p>{l("No projects have launched yet.", "当前还没有发行项目。")}</p>
                {!readOnly && create && (
                  <button className="gray" onClick={create}>
                    {l("Create a project", "创建项目")}
                  </button>
                )}
              </>
            ) : (
              <>
                <p>
                  {watch && !stars.length
                    ? l("Star a project to add it to your watchlist.", "点击项目旁的星标即可加入自选。")
                    : l("No matching launches", "暂无匹配的项目")}
                </p>
                <button className="gray" onClick={reset}>
                  {l("Show all projects", "查看全部项目")}
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </>
  );
}
