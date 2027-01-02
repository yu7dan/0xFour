import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { formatEther, type Address } from "viem";
import { reviewMode } from "../lib/review.js";
import { tradingRules, validAmount, type Detail, type Estimate } from "../lib/spot.js";
import { visitToken } from "../lib/recent.js";
import { balances } from "../lib/orders.js";
import { costMessage, displayBNB, position, valueAsset } from "../lib/portfolio.ts";
import { computeTradeFlow } from "../lib/tokenAnalytics.js";
import { OrderPanel } from "./OrderPanel.js";
import { TerminalHistory } from "./TerminalHistory.js";
import { ProjectLinks } from "./ProjectLinks.js";
import { useTradingAccount } from "./TradingAccount.js";
import { Copy, Icon } from "./UI.js";
import {
  fmt,
  Notice,
  Price,
  Progress,
  short,
  Star,
  Sync,
  Token,
  tokenUrl,
  useRead,
  Waiting,
  type TradeReturn,
  type Watch,
} from "./SpotShared.js";
import "./TokenTerminal.css";

function MechanicsStrip({ detail }: { detail: Detail }) {
  const { listing: row, venue, mechanics } = detail;
  const flow = computeTradeFlow(detail.history);

  return (
    <section className="cat-panel cat-mechanics" aria-label="合约与盘口体检">
      <div className="cat-mech-grid">
        <div>
          <small>当前交易场所</small>
          <strong>
            {venue === "Unavailable" ? "暂不可交易" : venue}
            {mechanics?.venueContract && (
              <a
                href={"https://bscscan.com/address/" + mechanics.venueContract}
                target="_blank"
                rel="noopener noreferrer"
                title={mechanics.venueContract}
              >
                {short(mechanics.venueContract)} <Icon name="external-link" size={11} />
              </a>
            )}
          </strong>
        </div>
        <div>
          <small>{row.source === "OpenFour" ? "链上发行模板" : "链上税率规则"}</small>
          <strong className={mechanics?.buyTax || mechanics?.sellTax ? "cat-warn-text" : ""}>
            {tradingRules(detail)}
          </strong>
        </div>
        <div>
          <small>{row.graduated ? "迁移状态" : "距毕业还差"}</small>
          <strong>
            {row.graduated
              ? detail.pair ? "已毕业 · PCS V2" : "已毕业 · 暂无可用池"
              : mechanics
                ? `${fmt(mechanics.remainingToGraduate, 4)} BNB`
                : `${fmt(row.raised, 4)} / ${fmt(row.target, 4)} BNB`}
          </strong>
        </div>
        <div>
          <small>窗口净流入（近 {fmt(detail.to - detail.from + 1)} 块）</small>
          <strong className={flow.netFlowBnb > 0 ? "cat-good" : flow.netFlowBnb < 0 ? "cat-bad" : ""}>
            {flow.totalTrades
              ? `${flow.netFlowBnb > 0 ? "+" : ""}${fmt(flow.netFlowBnb, 4)} BNB`
              : "暂无成交"}
          </strong>
        </div>
      </div>
      {flow.totalTrades > 0 && (
        <div className="cat-pressure">
          <div className="cat-line">
            <small className="cat-good">
              买盘 {flow.buyRatioPct}% · {flow.buyCount} 笔 ({fmt(flow.buyVolumeBnb, 4)} BNB)
            </small>
            <small className="cat-bad">
              卖盘 {100 - flow.buyRatioPct}% · {flow.sellCount} 笔 ({fmt(flow.sellVolumeBnb, 4)} BNB)
            </small>
          </div>
          <div className="cat-pressure-bar" aria-hidden>
            <i style={{ width: `${flow.buyRatioPct}%` }} />
          </div>
        </div>
      )}
    </section>
  );
}

function EmbeddedPosition({ detail }: { detail: Detail }) {
  const { session, activities, signing } = useTradingAccount();
  const token = detail.listing.address;
  const [tokenBal, setTokenBal] = useState<bigint>();
  const [estBnb, setEstBnb] = useState<bigint | null | undefined>();
  const rows = activities.filter((a) => a.token.toLowerCase() === token.toLowerCase());
  const hasConfirmedTrade = rows.some(
    (a) => a.status === "confirmed" && (a.action === "buy" || a.action === "sell" || a.action === "create"),
  );
  const lastHash = rows[0]?.hash;
  const lastStatus = rows[0]?.status;

  useEffect(() => {
    if (!session || signing) return;
    let alive = true;
    const timer = window.setTimeout(() => {
      balances(session, token)
        .then(async (res) => {
          if (!alive) return;
          setTokenBal(res.tokens);
          if (res.tokens > 0n) {
            const val = await valueAsset(
              session,
              { token, symbol: detail.listing.symbol, decimals: 18, balance: res.tokens },
              detail.listing.source,
            ).catch(() => null);
            if (alive) setEstBnb(val);
          } else {
            setEstBnb(0n);
          }
        })
        .catch(() => {
          if (alive) setTokenBal(undefined);
        });
    }, 600);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [session, token, detail.listing.symbol, detail.listing.source, lastHash, lastStatus, signing]);

  if (!session || tokenBal === undefined || (tokenBal === 0n && !hasConfirmedTrade)) return null;
  const pos = position(rows, tokenBal);

  return (
    <section className="cat-panel cat-terminal-pos" aria-label="当前钱包持仓">
      <div className="cat-line">
        <small>
          <Icon name="wallet" size={14} /> 当前钱包持仓 · {short(session.account)}
        </small>
        <a href="#/wallet">
          资产与授权核对 <Icon name="arrow-right" size={13} />
        </a>
      </div>
      <div className="cat-tpos-grid">
        <div>
          <small>持有数量</small>
          <b>
            {fmt(formatEther(tokenBal), 6)} {detail.listing.symbol}
          </b>
        </div>
        {tokenBal > 0n && (
          <div>
            <small>卖出估值</small>
            <b>{estBnb == null ? "—" : displayBNB(estBnb) + " BNB"}</b>
          </div>
        )}
        {pos && tokenBal > 0n && (
          <div>
            <small>持仓成本</small>
            <b>{displayBNB(pos.cost)} BNB</b>
          </div>
        )}
        {pos && tokenBal > 0n && (
          <div>
            <small>浮动盈亏</small>
            <b
              className={
                estBnb == null || estBnb === pos.cost
                  ? ""
                  : estBnb > pos.cost
                    ? "cat-good"
                    : "cat-bad"
              }
            >
              {estBnb == null ? "—" : displayBNB(estBnb - pos.cost, true) + " BNB"}
            </b>
          </div>
        )}
        {pos && (
          <div>
            <small>已实现盈亏（不含 Gas）</small>
            <b className={pos.realized === 0n ? "" : pos.realized > 0n ? "cat-good" : "cat-bad"}>
              {displayBNB(pos.realized, true)} BNB
            </b>
          </div>
        )}
      </div>
      {!pos && <small className="cat-tpos-note">{costMessage(rows)}</small>}
    </section>
  );
}

type TradeOptions = TradeReturn & { openTrade?: boolean; openLogin?: () => void };

function TradeSheet({ children, close, symbol }: { children: ReactNode; close: () => void; symbol: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    // Software keyboards can resize and pan the visual viewport independently of 100dvh.
    const viewport = window.visualViewport;
    function fit() {
      if (!viewport) return;
      node.style.setProperty("--trade-height", `${viewport.height}px`);
      node.style.setProperty("--trade-top", `${viewport.offsetTop}px`);
      const focus = document.activeElement;
      if (focus instanceof HTMLInputElement && node.contains(focus)) {
        focus.scrollIntoView({ block: "nearest" });
      }
    }
    fit();
    viewport?.addEventListener("resize", fit);
    viewport?.addEventListener("scroll", fit);
    return () => {
      viewport?.removeEventListener("resize", fit);
      viewport?.removeEventListener("scroll", fit);
      node.close();
    };
  }, []);
  return (
    <dialog
      className="terminal-sheet"
      ref={dialog}
      aria-label={`${symbol} 交易`}
      onCancel={(event) => { event.preventDefault(); close(); }}
      onClick={(event) => { if (event.target === event.currentTarget) close(); }}
    >
      {children}
    </dialog>
  );
}

function Quote({ detail, draft, remember, startSell, openTrade, openLogin }: { detail: Detail } & TradeOptions) {
  const { listing: row, venue } = detail;
  const { session, member } = useTradingAccount();
  const [wallet] = useState(session?.account);
  const prior =
    draft?.token === row.address && draft.venue === venue && draft.wallet === wallet
      ? draft
      : undefined;
  const [media] = useState(() => matchMedia("(max-width: 960px)"));
  const [mobile, setMobile] = useState(media.matches);
  useEffect(() => {
    const update = () => setMobile(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [media]);
  const [opened, setOpened] = useState(openTrade || !!prior);
  const active = !mobile || opened;
  const [buy, side] = useState(openTrade ? !startSell : prior?.buy ?? !startSell);
  const [bps, slip] = useState(prior?.bps ?? 100);
  const [presets, setPresets] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("0xcat.buy-presets") ?? "null");
      if (
        Array.isArray(saved) &&
        saved.length === 4 &&
        saved.every((x) => typeof x === "string" && validAmount(x))
      )
        return saved as string[];
    } catch {
      /* no storage */
    }
    return ["0.01", "0.05", "0.1", "0.5"];
  });
  const [editing, edit] = useState<string[] | null>(null);
  const [input, change] = useState(prior?.buy === buy ? prior.input : buy ? "0.01" : "");
  function selectSide(next: boolean) {
    if (next !== buy) {
      side(next);
      change(next ? "0.01" : "10000");
      edit(null);
    }
    setOpened(true);
  }
  function close() {
    edit(null);
    setOpened(false);
  }
  useEffect(() => {
    if (!active || wallet !== session?.account) return;
    remember({ token: row.address, symbol: row.symbol, venue, wallet, input, buy, bps });
  }, [active, remember, row.address, row.symbol, venue, wallet, session?.account, input, buy, bps]);
  const valid = validAmount(input);
  const enabled = venue !== "Unavailable";
  const { data, error, retry } = useRead<Estimate>(
    active && (reviewMode || !session) && valid && enabled
      ? "quote/" + row.address + "?side=" + (buy ? "buy" : "sell") + "&amount=" + input
      : "",
    12000,
    350,
  );
  const expired = data && Date.now() - data.timestamp * 1000 > 45000;
  const result = data?.venue === venue && !expired ? data : undefined;
  const unitIn = buy ? "BNB" : row.symbol;
  const unitOut = buy ? row.symbol : "BNB";
  const url =
    venue === "PCS V2"
      ? "https://pancakeswap.finance/swap?chain=bsc&" +
        (buy ? "outputCurrency" : "inputCurrency") +
        "=" +
        row.address
      : "https://four.meme/token/" + row.address;
  if (!active) return (
    <div className="terminal-actions" role="group" aria-label="交易操作">
      {enabled ? <>
        <button aria-haspopup="dialog" onClick={() => selectSide(true)}>买入</button>
        <button aria-haspopup="dialog" onClick={() => selectSide(false)}>卖出</button>
      </> : <button aria-haspopup="dialog" onClick={() => setOpened(true)}>暂停交易 · 查看原因</button>}
    </div>
  );
  const ticket = (
    <div className="cat-panel cat-quote" data-side={buy ? "buy" : "sell"}>
      <div className="cat-line terminal-ticket-head">
        <h2>交易 <bdi>{row.symbol}</bdi></h2>
        <small>{enabled ? venue : "暂停报价"}</small>
        {mobile && <button aria-label="关闭交易" onClick={close}><Icon name="x" size={18} /></button>}
      </div>
      {enabled ? (
        <>
          <div className="cat-sides">
            {[true, false].map((b) => (
              <button
                key={String(b)}
                aria-pressed={buy === b}
                onClick={() => selectSide(b)}
              >
                {b ? "买入" : "卖出"}
              </button>
            ))}
          </div>
          <label>
            支付数量
            <div className="cat-value">
              <input
                aria-label="支付数量"
                value={input}
                maxLength={39}
                placeholder="0.00"
                autoComplete="off"
                inputMode="decimal"
                onChange={(e) => change(e.target.value.trim())}
              />
              <strong>{unitIn}</strong>
            </div>
          </label>
          {editing ? (
            <div className="cat-preset-editor">
              {editing.map((x, i) => (
                <input
                  aria-label={"快捷金额 " + (i + 1)}
                  inputMode="decimal"
                  key={i}
                  value={x}
                  maxLength={39}
                  onChange={(e) => edit(editing.map((v, n) => (i === n ? e.target.value.trim() : v)))}
                />
              ))}
              <button onClick={() => edit(null)}>取消</button>
              <button
                disabled={!editing.every(validAmount) || new Set(editing).size !== 4}
                onClick={() => {
                  setPresets(editing);
                  edit(null);
                  try {
                    localStorage.setItem("0xcat.buy-presets", JSON.stringify(editing));
                  } catch {
                    /* this visit only */
                  }
                }}
              >
                保存快捷金额
              </button>
            </div>
          ) : (
            <div className="cat-presets">
              {(buy ? presets : ["1000", "10000", "100000", "1000000"]).map((v) => (
                <button key={v} title={v} aria-pressed={input === v} onClick={() => change(v)}>
                  {buy ? v : Number(v).toLocaleString("en-US")}
                </button>
              ))}
              {buy && (
                <button title="编辑快捷金额" aria-label="编辑快捷金额" onClick={() => edit([...presets])}>
                  <Icon name="sliders-horizontal" size={14} />
                </button>
              )}
            </div>
          )}
          {(reviewMode || !session) && (
            <>
              <div className="cat-output" aria-live="polite">
                预计收到
                <strong>
                  {result ? fmt(result.output, 9) : "—"} <small>{unitOut}</small>
                </strong>
              </div>
              {!valid ? (
                <small>输入大于 0 的数量，最多 18 位小数。</small>
              ) : error || expired || (data && !result) ? (
                <Notice message={error ?? (expired ? "报价已过期" : "交易场所已变更，请刷新报价。")} retry={retry} />
              ) : result ? (
                <>
                  <div className="cat-line">
                    <small>预计支付</small>
                    <span>
                      {fmt(result.input, 7)} {unitIn}
                    </span>
                  </div>
                  {result.tax !== undefined && (
                    <div className="cat-line">
                      <small>{buy ? "买入" : "卖出"}税 · 已计入估算</small>
                      <span>{result.tax}%</span>
                    </div>
                  )}
                  {result.fee !== undefined && (
                    <div className="cat-line">
                      <small>协议费 · 已计入</small>
                      {fmt(result.fee)} BNB
                    </div>
                  )}
                  <Sync data={{ timestamp: result.timestamp, from: result.block, to: result.block }} />
                </>
              ) : (
                <small>读取最新报价…</small>
              )}
            </>
          )}
          {reviewMode ? (
            <small>仅供试算，预览期间不会提交订单。</small>
          ) : (
            <>
              {!session && !member && openLogin ? (
                <button className="cat-cta" onClick={() => { if (mobile) close(); openLogin(); }}>
                  登录后交易 <Icon name="arrow-right" />
                </button>
              ) : <OrderPanel
                token={row.address}
                source={row.source}
                venue={venue}
                symbol={row.symbol}
                input={input}
                valid={valid}
                bps={bps}
                slip={slip}
                buy={buy}
                change={change}
              />}
              <a className="cat-external" href={url} rel="noopener noreferrer" target="_blank">
                在 {venue === "PCS V2" ? "PancakeSwap" : "Four.meme"} 打开{" "}
                <Icon name="arrow-up-right" size={14} />
              </a>
            </>
          )}
        </>
      ) : (
        <p>当前内盘不可交易或未找到有流动性的 BNB / PCS V2 池。</p>
      )}
    </div>
  );
  return mobile ? <TradeSheet symbol={row.symbol} close={close}>{ticket}</TradeSheet> : ticket;
}

export function TokenTerminal({ address, watch, dark = true, ...trade }: {
  address: Address; watch: Watch; dark?: boolean;
} & TradeOptions) {
  const { data, error, retry } = useRead<Detail>("token/" + address, 6000, 0, true);
  const { activities, pushToast, session } = useTradingAccount();
  const wallet = session?.account;
  const positionKey = `${address}:${wallet ?? "guest"}`;
  const last = activities.find((a) => a.token === address);
  useEffect(() => {
    if (last?.status === "confirmed") retry();
  }, [last?.status, last?.hash]);
  const row = data?.listing;
  useEffect(() => { if (row) visitToken(row); }, [row?.address]);
  const name = row?.symbol || row?.name;
  useEffect(() => {
    if (!name) return;
    const previous = document.title;
    const title = `${name} / BNB · 0xcat`;
    document.title = title;
    return () => { if (document.title === title) document.title = previous; };
  }, [name]);

  async function share() {
    const url = new URL(tokenUrl(address), location.origin + location.pathname).href;
    if (navigator.share) {
      try {
        await navigator.share({ title: document.title, url });
        return;
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      pushToast("已复制代币分享链接", "good");
    } catch {
      window.prompt("请手动复制分享链接", url);
    }
  }
  return (
    <>
      <div className="cat-heading">
        <a href="#/">
          <Icon name="arrow-left" /> 返回市场
        </a>
        {data && <Sync data={data} />}
      </div>
      {error && <Notice message={error} retry={retry} />}
      {!error && !data && <Waiting />}
      {data && row && (
        <>
          <div className="cat-panel cat-summary">
            <div className="terminal-identity">
              <Token row={row} showSource />
              <ProjectLinks profile={row} />
            </div>
            <div className="terminal-tools">
              <Star watch={watch} address={address} />
              <Copy value={address} iconOnly label="复制合约地址" onCopied={() => pushToast("已复制完整合约地址", "good")} />
              <a aria-label="查看合约" title="在 BscScan 查看合约" href={"https://bscscan.com/token/" + address} target="_blank" rel="noopener noreferrer">
                <Icon name="external-link" />
              </a>
              <button aria-label="分享代币" title="分享代币" onClick={share}><Icon name="share-2" /></button>
            </div>
            <div className="cat-mainprice">
              <small>当前价格</small>
              <strong><Price value={row.price} /> <small>BNB</small></strong>
            </div>
            <div className="terminal-graduation">
              <small>毕业进度</small>
              <Progress row={row} />
            </div>
          </div>
          <div className="cat-origin">
            {row.launchTx ? (
              <a href={`https://bscscan.com/tx/${row.launchTx}`} target="_blank" rel="noopener noreferrer">
                0xcat 登记发行 <Icon name="external-link" size={12} />
              </a>
            ) : <span>按地址查询 · 未收录到 0xcat 发行市场</span>}
            {row.creator && <span>创建者 {short(row.creator)}</span>}
          </div>
          <div className="cat-trade">
            <div className="terminal-market">
              <TerminalHistory key={`${address}:${data.pair ?? row.source}`} detail={data} dark={dark}>
                <MechanicsStrip detail={data} />
                <EmbeddedPosition key={positionKey} detail={data} />
              </TerminalHistory>
            </div>
            <Quote key={`${positionKey}:${data.venue}:${trade.openTrade}:${trade.startSell}`} detail={data} {...trade} />
          </div>
        </>
      )}
    </>
  );
}
