// Static, read-only replay of the four seeded fork markets. No wallet provider,
// signing, vault, relay, API or client-side clock is used on this page.
import React, { useState, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { formatEther } from "ethers/utils";
import { Exercise } from "./Exercise";
import { Market } from "@/components/Market";
import { PriceChart } from "@/components/PriceChart";
import {
  Allocation,
  Avatar,
  Badge,
  Bar,
  Bnb,
  Copy,
  Icon,
  KV,
  group,
  pct,
  price,
  progress,
} from "@/components/UI";
import {
  STANDARD_BUCKETS,
  fmtCompactNum,
  fmtCountdown,
  fmtPrice,
  type TokenDetailResponse,
  type TokenItem,
} from "@/lib/api";
import { sealedTerms } from "@/lib/terms";

type Sample = Pick<
  TokenDetailResponse,
  "token" | "candles" | "trades" | "reveals"
>;
type Snapshot = { markets: Sample[]; ts: number; height: number };
const translate = (zh: boolean) => (en: string, cn: string) => (zh ? cn : en);
const amount = (s: string) =>
  Number(s).toLocaleString("en-US", { maximumFractionDigits: 8 });
const readSymbol = () => location.hash.slice(1).toUpperCase();
const local = "https://github.com/yu7dan/0xFour#run-locally";

function Budget({ token, zh }: { token: TokenItem; zh: boolean }) {
  const [spend, set] = useState("0.037");
  const l = translate(zh);
  const estimate = sealedTerms(spend, "", STANDARD_BUCKETS, token);
  const usable = !!estimate.bucket && !estimate.tooSmall;
  const [publicView, view] = useState(false);
  return (
    <section className="panel stack">
      <h2>{l("Try a sealed order", "密封认购试算")}</h2>
      <div className="tabs">
        <button
          aria-pressed={!publicView}
          className={!publicView ? "primary" : ""}
          onClick={() => view(false)}
        >
          {l("Your view", "本人视角")}
        </button>
        <button
          aria-pressed={publicView}
          className={publicView ? "primary" : ""}
          disabled={!usable}
          onClick={() => view(true)}
        >
          {l("Public view", "公开视角")}
        </button>
      </div>
      {!publicView && (
        <>
          {" "}
          <label>
            {l("Budget in test BNB", "预算 · 测试 BNB")}
            <input
              className="budget"
              autoComplete="off"
              inputMode="decimal"
              maxLength={22}
              value={spend}
              onChange={(e) => set(e.target.value)}
            />
          </label>
          <div className="between">
            {["0.009", "0.037", "0.075", "0.12"].map((n) => (
              <button
                className={spend === n ? "selected" : "gray"}
                key={n}
                onClick={() => set(n)}
              >
                {n}
              </button>
            ))}
          </div>
        </>
      )}{" "}
      {usable ? (
        <>
          <KV label={l("Public deposit", "公开押金")}>
            <Bnb>{estimate.bucket}</Bnb>
          </KV>
          <KV label={l("Exact budget", "精确预算")}>
            {publicView ? <Icon name="lock-keyhole" /> : <Bnb>{spend}</Bnb>}
          </KV>
          <KV label={l("Before-fee upper bound", "费前数量上限")}>
            {publicView
              ? "—"
              : amount(formatEther(estimate.ceiling)) + " " + token.symbol}
          </KV>
          <p className="notice">
            {publicView
              ? l(
                  "The payer, deposit tier and time are public. The exact budget and recipient become public at reveal.",
                  "付款人、押金档位和时间公开，揭晓后预算和接收地址也会公开。",
                )
              : l(
                  "A local calculation at the floor price. Fees and earlier fills may reduce the amount. No order will be sent.",
                  "按固定价在浏览器试算。手续费和更早成交的订单可能降低实际数量。不会发送订单。",
                )}
          </p>
        </>
      ) : (
        <p role="status" className="notice">
          {l(
            "Choose a positive budget up to 2 BNB that meets the minimum purchase.",
            "请输入满足最低购买量的正数预算，最多 2 BNB。",
          )}
        </p>
      )}
    </section>
  );
}

function Detail({
  data,
  ts,
  zh,
  theme,
}: {
  data: Sample;
  ts: number;
  zh: boolean;
  theme: string;
}) {
  const { token: t, candles, trades, reveals } = data;
  const l = translate(zh),
    phase = group(t),
    pool = phase === 2,
    info = t.privacy!;
  const [more, show] = useState(false);
  const reveal = reveals[0];
  return (
    <div className="grid preview-grid">
      <div className="stack">
        <section className="panel between identity">
          <div className="id">
            <Avatar token={t} size={50} chain />
            <div>
              <h2>{t.name}</h2>
              <div className="tags">
                {t.symbol}
                <Copy value={t.address} />
              </div>
            </div>
          </div>
          <div>
            <small>
              {pool
                ? l("Pool price", "池内价格")
                : phase
                  ? l("Curve price", "曲线价格")
                  : l("Fixed price", "固定价格")}
            </small>
            <h3>
              <Bnb>{fmtPrice(price(t)!)}</Bnb>
            </h3>
          </div>
        </section>
        {!phase ? (
          <section className="panel salehero">
            <img className="visual" src="./seal.svg" alt="" />
            <Badge token={t} zh={zh} />
            <div className="section muted">
              {l("Time left at capture", "记录时距认购截止")}
            </div>
            <div className="big">{fmtCountdown(info.commitEnd, ts)}</div>
            <b>
              {l("Public launch", "公开发行")} · {t.commitCount}{" "}
              {l("sealed orders", "笔密封订单")}
            </b>
            <div className="timeline">
              {[
                l("Seal", "密封认购"),
                l("Reveal", "揭晓"),
                l("Trade", "曲线交易"),
              ].map((x, i) => (
                <div key={x} className={!i ? "on" : ""}>
                  {x}
                  <small>
                    {i === 0
                      ? l("At capture", "快照时刻")
                      : "+" +
                        fmtCountdown(
                          i === 1 ? info.commitEnd : info.revealEnd,
                          ts,
                        )}
                  </small>
                </div>
              ))}
            </div>
          </section>
        ) : (
          <section className="panel noPad chartbox">
            <div className="between pad">
              <b className="inline">
                <Icon name={pool ? "pcs" : "activity"} size={22} />
                {pool ? "PancakeSwap V2" : "OpenFour"}
              </b>
              <Badge token={t} zh={zh} />
            </div>
            <PriceChart
              pool={pool}
              candles={candles || []}
              zh={zh}
              theme={theme}
            />
          </section>
        )}
        {phase !== 0 && (
          <section className="panel stack fills">
            <h3>
              {pool
                ? l("Curve fills before migration", "迁移前的曲线成交")
                : l("Curve fills", "曲线成交")}
            </h3>
            {trades.slice(0, more ? trades.length : 5).map((x) => (
              <div className="fill" key={x.txHash}>
                <b className={x.isBuy ? "up" : "down"}>
                  {x.isBuy ? l("Buy", "买入") : l("Sell", "卖出")}
                </b>
                <span>
                  {amount(x.tokenAmount)} {t.symbol}
                </span>
                <Bnb>{amount(x.quoteAmount)}</Bnb>
                <Copy value={x.txHash} />
              </div>
            ))}
            {trades.length > 5 && (
              <button className="gray" onClick={() => show(!more)}>
                {more
                  ? l("Show less", "收起")
                  : l("All fills", "全部成交") + " · " + trades.length}
              </button>
            )}
          </section>
        )}
      </div>
      <div className="stack">
        {!phase ? (
          <Budget token={t} zh={zh} />
        ) : pool ? (
          <section className="panel stack">
            <h2>{l("Migration receipt", "毕业迁移凭证")}</h2>
            <KV label={l("Migration transaction", "迁移交易")}>
              <Copy value={t.migrationTxHash!} />
            </KV>
            <KV label={l("Pair", "交易对")}>
              <Copy value={t.pcsPair!} />
            </KV>
            <KV label={l("Token reserve", "代币储备")}>
              {amount(t.poolTokens!)} {t.symbol}
            </KV>
            <KV label={l("Quote reserve", "BNB 储备")}>
              <Bnb>{amount(t.poolQuote!)}</Bnb>
            </KV>
          </section>
        ) : (
          <section className="panel stack">
            <div className="between">
              <h2>{l("Graduation progress", "毕业进度")}</h2>
              <b>{pct(progress(t))}</b>
            </div>
            <Bar value={progress(t)} />
            <KV label={l("Raised", "已募集")}>
              <Bnb>
                {amount(t.totalRaised)} / {+t.raiseAmount}
              </Bnb>
            </KV>
            <KV label={l("Remaining", "剩余可售")}>
              {amount(t.remainingForSale)} {t.symbol}
            </KV>
            <KV label={l("24h volume", "24 小时成交量")}>
              <Bnb>{t.volume24h}</Bnb>
            </KV>
            <p className="notice">
              {l(
                "After the curve sells out, liquidity migrates to PancakeSwap V2. Inspect OBSD to see a completed migration.",
                "曲线售罄后，流动性迁移至 PancakeSwap V2。可在 OBSD 查看已完成的迁移。",
              )}
            </p>
            <a className="btn gray" href="#OBSD">
              {l("View OBSD", "查看 OBSD")} <Icon name="arrow-right" />
            </a>
          </section>
        )}
        {reveal && (
          <section className="panel stack">
            <h3>{l("Allowlisted reveal", "白名单揭晓")}</h3>
            <KV label={l("Transaction", "揭晓交易")}>
              <Copy value={reveal.txHash} />
            </KV>
            <KV label={l("Spent", "成交支出")}>
              <Bnb>{reveal.quoteSpent}</Bnb>
            </KV>
            <KV label={l("Tokens received", "获得代币")}>
              {amount(reveal.tokensBought)} {t.symbol}
            </KV>
            <KV label={l("Change returned", "找零")}>
              <Bnb>{reveal.quoteRefunded}</Bnb>
            </KV>
            <a
              className="primary btn wide"
              href={"../proof/?reveal=" + reveal.txHash}
            >
              {l("Verify this proof", "验证这笔揭晓的证明")}{" "}
              <Icon name="shield-check" />
            </a>
          </section>
        )}
        <section className="panel stack">
          <h3>{l("Launch rules", "发行规则")}</h3>
          <Allocation
            supply={+t.maxSupply}
            sale={+t.saleAmount}
            fixed={+t.sealedSupplyCap}
            zh={zh}
          />
          <KV
            label={
              info.zkEnabled
                ? l("Identity cap", "身份上限")
                : l("Wallet cap", "钱包上限")
            }
          >
            {fmtCompactNum(info.maxPerParticipant)} {t.symbol}
          </KV>
          <KV label={l("Creator", "发币人")}>
            <Copy value={t.creator} />
          </KV>
        </section>
      </div>
    </div>
  );
}

function Explorer({
  snapshot: { ts, markets, height },
}: {
  snapshot: Snapshot;
}) {
  const [zh, language] = useState(navigator.language.startsWith("zh")),
    [dark, toggle] = useState(false);
  const [symbol, route] = useState(readSymbol),
    [query, search] = useState(""),
    [filter, setFilter] = useState(0),
    [sort, setSort] = useState("new");
  const [watch, watchOnly] = useState(false),
    [stars, star] = useState<string[]>([]);
  const l = translate(zh),
    theme = dark ? "dark" : "light";
  const practice = symbol === "LAUNCH";
  const current = markets.find((m) => m.token.symbol === symbol);
  const open = (address: string) => {
    location.hash =
      markets.find((m) => m.token.address === address)?.token.symbol || "";
  };
  useEffect(() => {
    document.documentElement.lang = zh ? "zh-CN" : "en";
    document.documentElement.dataset.theme = theme;
  }, [theme, zh]);
  useEffect(() => {
    function change() {
      route(readSymbol());
      scrollTo(0, 0);
    }
    window.addEventListener("hashchange", change);
    return () => window.removeEventListener("hashchange", change);
  }, []);
  function favorite(t: TokenItem) {
    const is = stars.includes(t.address);
    return (
      <button
        className={"ico " + (is ? "favor" : "")}
        aria-pressed={is}
        aria-label={l("Watch ", "自选 ") + t.symbol}
        onClick={(e) => {
          e.stopPropagation();
          star(
            is ? stars.filter((a) => a !== t.address) : [...stars, t.address],
          );
        }}
      >
        <Icon name="star" />
      </button>
    );
  }
  return (
    <>
      <header>
        <nav>
          <button
            className="logo"
            onClick={() => {
              search("");
              open("");
            }}
          >
            <img className="mark" src="../cat.png" alt="" />
            0xFour
          </button>
          <div className="search">
            <Icon name="search" size={18} />
            <input
              aria-label={l("Search markets", "搜索市场")}
              value={query}
              placeholder={l(
                "Search token, creator, address",
                "搜索代币、创建者、地址",
              )}
              onChange={(e) => {
                if (current || practice) open("");
                search(e.target.value);
              }}
            />
          </div>
          <div className="expand desk" />
          <a className="btn desk" href="../proof/">
            {l("Verify proof", "验证实验")}
          </a>
          {practice ? (
            <a className="btn primary desk" href={local}>
              {l("Run locally", "本机运行")}
              <Icon name="arrow-up-right" />
            </a>
          ) : (
            <a className="btn primary desk" href="#launch">
              <Icon name="rocket" />
              {l("Try a launch", "发币演练")}
            </a>
          )}
          <button
            className="ico"
            aria-label={l("Theme", "主题")}
            onClick={() => toggle(!dark)}
          >
            <Icon name={dark ? "sun" : "moon"} />
          </button>
          <button onClick={() => language(!zh)}>{zh ? "EN" : "中文"}</button>
        </nav>
      </header>
      <main>
        <div hidden={!practice}>
          <Exercise zh={zh} />
        </div>
        {!practice && (
          <>
            <div className="between snapshot">
              <span className="inline">
                <Icon name="history" />
                {l("Read-only fork snapshot", "只读分叉快照")} · #{height}
              </span>
              <a className="desk" href="../">
                {l("Watch demo", "观看演示")} ↗
              </a>
              <a className="btn primary mobile-practice" href="#launch">
                {l("Try a launch", "发币演练")} <Icon name="rocket" />
              </a>
            </div>
            {current ? (
              <>
                <div className="between crumb">
                  <button className="gray" onClick={() => open("")}>
                    <Icon name="arrow-left" />
                    {l("Markets", "市场")}
                  </button>
                  <div className="row switcher">
                    {markets.map(({ token: t }) => (
                      <button
                        key={t.symbol}
                        className={current.token === t ? "selected" : ""}
                        onClick={() => open(t.address)}
                      >
                        {t.symbol}
                      </button>
                    ))}
                    {favorite(current.token)}
                  </div>
                </div>
                <Detail
                  key={symbol}
                  data={current}
                  ts={ts}
                  theme={theme}
                  zh={zh}
                />
              </>
            ) : (
              <Market
                readOnly
                {...{
                  filter,
                  setFilter,
                  sort,
                  setSort,
                  zh,
                  ts,
                  query,
                  open,
                  favorite,
                  stars,
                  watch,
                }}
                tokens={markets.map((m) => m.token)}
                toggle={() => watchOnly(!watch)}
                loading={false}
                offline={false}
                reset={() => {
                  search("");
                  watchOnly(false);
                  setFilter(0);
                  setSort("new");
                }}
                retry={() => location.reload()}
              />
            )}
          </>
        )}
      </main>
      <footer>
        <div className="between foot">
          <span>
            {practice
              ? l("Practice only · No real assets", "仅供演练 · 未使用真实资产")
              : l(
                  "BSC testnet local fork · Frozen prices and clock · No transactions",
                  "BSC 测试网本地分叉 · 行情与时间已冻结 · 不发送交易",
                )}
          </span>
          <a href={local}>{l("Run the full app", "运行完整应用")} ↗</a>
          <a href="credits.txt">{l("Credits", "致谢")}</a>
        </div>
      </footer>
    </>
  );
}
const root = createRoot(document.getElementById("root")!);
fetch("./fork.json")
  .then((r) => {
    if (!r.ok) throw Error();
    return r.json();
  })
  .then((snapshot) => root.render(<Explorer snapshot={snapshot} />))
  .catch(() =>
    root.render(
      <main>
        <a href="./">Retry · 重新加载</a>
      </main>,
    ),
  );
