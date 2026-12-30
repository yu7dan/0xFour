import { useEffect, useRef, useState } from "react";
import { formatEther, parseEther } from "viem";
import {
  balances,
  InsufficientOrderBnb,
  needsImpactConsent,
  OrderError,
  prepareOrder,
  type Intent,
  type Review,
  type Session,
} from "../lib/orders.js";
import { actionLabel, stateLabel, useTradingAccount } from "./TradingAccount.js";
import { quoteCountdown } from "../lib/tokenAnalytics.js";
import { Icon } from "./UI.js";

const short = (a: string) => a.slice(0, 6) + "…" + a.slice(-4);
function describe(err: unknown, sending: boolean) {
  if (err instanceof OrderError) return err.message;
  if ((err as { code?: number })?.code === 4001) return "已取消钱包请求。";
  return sending
    ? "未确认提交结果。请先检查钱包活动，避免重复提交。"
    : "订单预检未通过。请检查余额、Gas、可交易数量或稍后重试。";
}
type Props = Omit<Intent, "bps"> & {
  bps?: number;
  slip?: (next: number) => void;
  symbol: string;
  valid: boolean;
  change: (value: string) => void;
};
export function OrderPanel(props: Props) {
  const { session, member } = useTradingAccount();
  if (!session)
    return member ? (
      <a href="#/wallet">
        选择交易钱包 <Icon name="arrow-right" />
      </a>
    ) : (
      <small className="cat-login-hint">点击右上角「登录」后即可交易。</small>
    );
  return <Connected key={session.kind + session.account} {...props} session={session} />;
}
function Connected({
  token,
  source,
  venue,
  buy,
  input,
  symbol,
  valid,
  change,
  bps = 100,
  slip,
  session,
}: Props & { session: Session }) {
  const { activities, sign, signing, history } = useTradingAccount();

  const [funds, setFunds] = useState<Awaited<ReturnType<typeof balances>>>();
  const [review, setReview] = useState<Review>();
  const [error, warn] = useState("");
  const [quoteError, failed] = useState<{ message: string; needsBnb: boolean }>();
  const [revision, retry] = useState(0);
  const [slow, setSlow] = useState(false);
  const [ackImpact, setAckImpact] = useState<Review>();
  const op = useRef(false);
  const address = token.toLowerCase();
  const relevant = (a: (typeof activities)[number]) => a.action !== "transfer" && a.token.toLowerCase() === address;
  const last = activities.find(relevant);
  const shortBnb = !!funds && (funds.bnb === 0n || (buy && valid && parseEther(input) >= funds.bnb));
  const shortToken = !!funds && !buy && valid && parseEther(input) > funds.tokens;
  const waiting = activities.some((a) => a.status === "pending" && relevant(a));
  const [now, tick] = useState(Date.now());
  useEffect(() => {
    if (signing) return;
    let active = true;
    function refresh() {
      balances(session, token)
        .then((v) => {
          if (active) setFunds(v);
        })
        .catch(() => {
          if (active) setFunds(undefined);
        });
    }
    refresh();
    const id = setInterval(refresh, 18000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, [session, token, last?.status, signing]);
  // Prepare on input, never on click. The inline quote is the exact order
  // used for execution, so price limits cannot drift while waiting for approval.
  useEffect(() => {
    setReview(undefined);
    failed(undefined);
    setSlow(false);
    if (!valid || waiting || signing || shortToken || shortBnb) return;
    let alive = true;
    let timer: number, watchdog: number;
    async function refresh() {
      const started = Date.now();
      // Wallet reads can stall without rejecting. Allow an explicit new quote,
      // and ignore the old result once this effect is disposed. Never retry a send.
      watchdog = window.setTimeout(() => {
        if (!alive) return;
        setReview(undefined);
        setSlow(true);
      }, 16000);
      try {
        const next = await prepareOrder(session, { token, source, venue, buy, input, bps });
        if (alive) {
          setReview(next);
          tick(Date.now());
          failed(undefined);
        }
      } catch (e) {
        if (alive) {
          setReview(undefined);
          failed({ message: describe(e, false), needsBnb: e instanceof InsufficientOrderBnb });
        }
      } finally {
        clearTimeout(watchdog);
        if (alive) {
          setSlow(false);
          timer = window.setTimeout(refresh, Math.max(0, 12000 - (Date.now() - started)));
        }
      }
    }
    timer = window.setTimeout(refresh, 300);
    const clock = window.setInterval(() => tick(Date.now()), 1000);
    return () => {
      alive = false;
      clearTimeout(timer);
      clearTimeout(watchdog);
      clearInterval(clock);
    };
  }, [
    session,
    token,
    source,
    venue,
    buy,
    input,
    bps,
    valid,
    waiting,
    signing,
    shortToken,
    shortBnb,
    revision,
  ]);
  useEffect(() => {
    warn("");
  }, [session, token, source, venue, buy, input, bps]);
  const ttl = review ? quoteCountdown(review.created, now) : null;
  const ready =
    review &&
    review.account === session.account &&
    review.token.toLowerCase() === address &&
    review.buy === buy &&
    review.input === input &&
    review.bps === bps &&
    review.source === source &&
    review.venue === venue &&
    ttl && !ttl.expired
      ? review
      : undefined;
  const approval = ready?.action === "approve";
  const tooSmall = ready && !buy && ready.gasEstimate + (ready.saleGasReserve ?? 0n) >= ready.output;
  const impact = ready?.impact;
  const needsImpactAck = ready && needsImpactConsent(ready);
  const disabled = !ready || signing || !valid || waiting || shortToken || shortBnb || tooSmall ||
    needsImpactConsent(ready, ackImpact);
  const unitOut = buy ? symbol : "BNB";
  async function act() {
    if (op.current || disabled || !ready || quoteCountdown(ready.created, Date.now()).expired) return;
    op.current = true;
    warn("");
    try {
      await sign(session, ready, new AbortController().signal);
    } catch (e) {
      warn(describe(e, true));
    } finally {
      op.current = false;
    }
  }
  return (
    <div className="cat-order">
      <div className="cat-line">
        <a href="#/wallet">
          {short(session.account)} <Icon name="chevron-right" size={14} />
        </a>
        <small>
          {funds
            ? buy
              ? `可用 ${formatEther(funds.bnb)} BNB（须预留网络费）`
              : `可用 ${formatEther(funds.tokens)} ${symbol} · Gas ${formatEther(funds.bnb)} BNB`
            : "余额 —"}
        </small>
      </div>
      {!buy && funds && funds.tokens > 0n && (
        <div className="cat-presets">
          {[25, 50, 75, 100].map((pct) => (
            <button
              key={pct}
              disabled={signing}
              onClick={() => {
                const amount = (funds.tokens * BigInt(pct)) / 100n;
                change(formatEther(venue === "Classic" ? (amount / 1000000000n) * 1000000000n : amount));
              }}
            >
              {pct}%
            </button>
          ))}
        </div>
      )}
      <div className="cat-line">
        <small>滑点</small>
        <div className="cat-presets">
          {[50, 100, 200, 500].map((n) => (
            <button key={n} disabled={signing} onClick={() => slip?.(n)} aria-pressed={bps === n}>
              {n / 100}%
            </button>
          ))}
        </div>
      </div>
      {shortToken && !waiting && <small className="cat-bad">代币余额不足，请调整卖出数量。</small>}
      {ready && (
        <>
          <div className="cat-output" aria-live="polite">
            预计收到
            <strong>
              {Number(formatEther(ready.output)).toLocaleString("en-US", { maximumSignificantDigits: 9 })}{" "}
              <small>{unitOut}</small>
            </strong>
          </div>
          <div className="cat-line">
            <small>{buy ? "最多支付" : "卖出数量"}</small>
            <b>
              {buy ? formatEther(ready.value) : input} {buy ? "BNB" : symbol}
            </b>
          </div>
          <div className="cat-line">
            <small>{!buy && venue === "Classic" ? "手续费前下限" : "合约下限"}</small>
            <span>
              {formatEther(ready.minOut)} {unitOut}
            </span>
          </div>
          {ready.tax !== undefined && <small>项目税 {ready.tax}% 已计入估算</small>}
          {ready.fee !== undefined && <small>协议费 {formatEther(ready.fee)} BNB 已计入估算</small>}
          <div className="cat-line" title="与同区块、同方向的小额报价比较">
            <small>预计价格影响</small>
            <span className={
              !impact || impact.level === "high" ? "cat-bad" : impact.level === "caution" ? "cat-warn-text" : ""
            }>
              {impact?.label ?? "无法估算"}
            </span>
          </div>
          <small>
            {approval ? "预计授权费" : "预计网络费"} {formatEther(ready.gasEstimate)} BNB
          </small>
          {ttl && (
            <div className="cat-ttl-wrap" title="自请求开始 30 秒内有效并自动刷新">
              <div className="cat-line">
                <small>链上报价有效</small>
                <small>{ttl.remainingSec}s</small>
              </div>
              <div className="cat-ttl" aria-hidden>
                <i style={{ width: `${Math.round(ttl.progress * 100)}%` }} />
              </div>
            </div>
          )}
          {needsImpactAck && (
            <label className="cat-impact-ack">
              <input
                type="checkbox"
                checked={ready === ackImpact}
                disabled={signing}
                onChange={(e) => setAckImpact(e.target.checked ? ready : undefined)}
              />
              <span>
                {impact ? `价格影响较高（${impact.label}）` : "无法取得可靠的同区块小额报价，价格影响未知"}，
                我已核对滑点和合约下限，接受本次报价风险。
              </span>
            </label>
          )}
          {approval && (
            <small>
              另预留约 {formatEther(ready.saleGasReserve ?? 0n)} BNB 卖出网络费，按 25 万 Gas 估算。先精确授权{" "}
              {input} {symbol} 给 {venue}，再自动卖出。未成交时授权可能保留。
            </small>
          )}
          {venue === "PCS V2" && ready.tax === undefined && <small>报价不含未知转账税。</small>}
          {tooSmall && (
            <small role="alert" className="cat-bad">
              预计费用已达到卖出所得，请调整数量。
            </small>
          )}
          <small className="cat-live-order">
            BSC 主网 · 点击即提交，直接使用内置钱包 {short(session.account)}
          </small>
        </>
      )}
      {quoteError && (
        <small role="alert" className="cat-bad">
          {quoteError.message}
        </small>
      )}
      {error && (
        <small role="alert" className="cat-bad">
          {error}
        </small>
      )}
      {(slow || (quoteError && !quoteError.needsBnb)) && !waiting && !signing && (
        <div className="cat-quote-retry">
          <small role="status">
            {slow ? "钱包节点响应较慢，仍在等待报价。" : "报价未完成。"}重新报价不会提交交易。
          </small>
          <button type="button" onClick={() => retry((v) => v + 1)}>
            重新报价
          </button>
        </div>
      )}
      {(shortBnb || quoteError?.needsBnb) && !waiting && !shortToken ? (
        <>
          {shortBnb && !quoteError?.needsBnb && (
            <small>
              {funds ? `当前可用 ${formatEther(funds.bnb)} BNB，` : ""}
              {buy ? "不足以支付买入金额并预留网络费。" : "授权与卖出需要额外预留 BNB 支付网络费。"}
            </small>
          )}
          <small>公开充值会留下地址关联，也可在我的资产选择隐私充值。</small>
          <a className="cat-cta" href="#/wallet">
            去充值 BNB <Icon name="arrow-right" />
          </a>
        </>
      ) : (
        <button
          className="cat-cta"
          disabled={disabled}
          onClick={act}
        >
          {signing && last?.action === "approve"
            ? "正在授权并卖出…"
            : signing
              ? "正在提交…"
              : waiting
                ? "确认中…"
                : !valid
                  ? "请输入数量"
                  : !ready
                    ? quoteError || shortToken
                      ? "暂不可交易"
                      : "正在报价…"
                    : buy
                      ? "买入 " + symbol
                      : "卖出 " + symbol}
        </button>
      )}
      {last?.action === "approve" && !signing && !buy && (
        <small>当前仅有授权记录。请核对交易状态，刷新不会自动重发卖单。</small>
      )}
      {last?.status === "confirmed" && last.action === "sell" && (
        <a className="cat-resume" href="#/wallet">
          查看余额与提现 <Icon name="arrow-right" />
        </a>
      )}

      {last && (
        <a
          className="cat-receipt"
          href={"https://bscscan.com/tx/" + last.hash}
          rel="noreferrer"
          target="_blank"
        >
          {actionLabel[last.action]} · {stateLabel[last.status]} · {short(last.hash)}{" "}
          <Icon name="external-link" size={14} />
        </a>
      )}
      {last?.status === "review" && (
        <small role="alert" className="cat-warn-text">
          上一笔交易结果待核对，请先查看原交易，避免重复下单。
        </small>
      )}
      {waiting && (
        <small>
          可离开此页，<a href="#/wallet">在我的资产查看确认进度</a>。请勿重复下单。
        </small>
      )}
      {last && !waiting && !history.saved && (
        <a className="cat-resume" href="#/wallet">
          在我的资产开启本机记录 <Icon name="arrow-right" size={14} />
        </a>
      )}
      {history.warning && <small role="alert">{history.warning}</small>}
    </div>
  );
}
