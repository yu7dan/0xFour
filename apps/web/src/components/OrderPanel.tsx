import { useEffect, useRef, useState } from "react";
import { formatEther, parseEther } from "viem";
import { balances, OrderError, prepareOrder, type Intent, type Review, type Session } from "../lib/orders.js";
import { actionLabel, stateLabel, useTradingAccount } from "./TradingAccount.js";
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
  const { activities, sign, signing } = useTradingAccount();

  const [funds, setFunds] = useState<Awaited<ReturnType<typeof balances>>>();
  const [review, setReview] = useState<Review>();
  const [busy, setBusy] = useState<"read" | "send" | null>(null);
  const [error, warn] = useState("");
  const dialog = useRef<HTMLDialogElement | null>(null);
  const op = useRef<AbortController | null>(null);
  const last = activities.find(
    (a) => a.token.toLowerCase() === token.toLowerCase() && a.action !== "transfer",
  );
  const shortBnb = !!funds && (funds.bnb === 0n || (buy && valid && parseEther(input) >= funds.bnb));
  const shortToken = !!funds && !buy && valid && parseEther(input) > funds.tokens;
  const waiting = last?.status === "pending";
  const [now, tick] = useState(Date.now());
  useEffect(() => {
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
  }, [session, token, last?.status]);
  useEffect(() => {
    setReview(undefined);
    warn("");
    setBusy(null);
    return () => {
      op.current?.abort();
      op.current = null;
    };
  }, [session, token, buy, input, bps, venue, source]);
  useEffect(() => {
    if (!review) return;
    if (!dialog.current?.open) dialog.current?.showModal();
    const id = setInterval(() => tick(Date.now()), 500);
    return () => clearInterval(id);
  }, [review]);
  const ttl = review ? Math.max(0, Math.ceil((review.created + 30000 - now) / 1000)) : 0;
  const approval = review?.action === "approve";
  const unitOut = buy ? symbol : "BNB";
  async function act() {
    if (op.current || waiting) return;
    const ctrl = new AbortController();
    op.current = ctrl;
    warn("");
    const sending = !!review && ttl > 0;
    setBusy(sending ? "send" : "read");
    try {
      if (review && sending) {
        await sign(session, review, ctrl.signal);
        // The wallet can broadcast after navigation. Keep tracking even if this panel has gone.

        if (!ctrl.signal.aborted) setReview(undefined);
      } else {
        const next = await prepareOrder(session, { token, source, venue, buy, input, bps });
        if (!ctrl.signal.aborted) {
          setReview(next);
          tick(Date.now());
        }
      }
    } catch (e) {
      if (!ctrl.signal.aborted) {
        setReview(undefined);
        warn(describe(e, sending));
      }
    } finally {
      if (op.current === ctrl) {
        op.current = null;
        setBusy(null);
      }
    }
  }
  return (
    <div className="cat-order">
      <div className="cat-line">
        <a href="#/wallet">
          {short(session.account)} <Icon name="chevron-right" size={14} />
        </a>
        <small>
          余额 {funds ? formatEther(buy ? funds.bnb : funds.tokens) : "—"} {buy ? "BNB" : symbol}
        </small>
      </div>
      {!buy && funds && funds.tokens > 0n && (
        <div className="cat-presets">
          {[25, 50, 75, 100].map((pct) => (
            <button
              key={pct}
              disabled={!!busy}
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
            <button key={n} disabled={!!busy} onClick={() => slip?.(n)} aria-pressed={bps === n}>
              {n / 100}%
            </button>
          ))}
        </div>
      </div>
      {shortToken && !waiting && <small className="cat-bad">代币余额不足，请调整卖出数量。</small>}
      {review && (
        <dialog
          ref={dialog}
          className="cat-review"
          aria-label="订单核对"
          onCancel={(event) => {
            event.preventDefault();
            if (!busy) setReview(undefined);
          }}
        >
          <div className="cat-line">
            <small>订单核对</small>
            <small>滑点 {bps / 100}%</small>
          </div>
          <div className="cat-line">
            <strong>{approval ? "仅授权代币" : buy ? "确认买入" : "确认卖出"}</strong>
            <small>{ttl > 0 ? ttl + " 秒" : "已过期"}</small>
          </div>
          <small>
            BSC 主网 · {venue} · {symbol}
          </small>
          <code>{token}</code>
          <div className="cat-line">
            <small>{approval ? "授权额度" : buy ? "最多支付" : "卖出"}</small>
            <b>
              {buy ? formatEther(review.value) : input} {buy ? "BNB" : symbol}
            </b>
          </div>
          {review.tax !== undefined && (
            <div className="cat-line">
              <small>{buy ? "买入" : "卖出"}税 · 已计入估算</small>
              <b>{review.tax}%</b>
            </div>
          )}
          {approval ? (
            <>
              <small>授权给 {venue} 合约</small>
              <code>{review.spender}</code>
              <small>本次只授权，不会自动卖出。确认后请重新核对卖单。</small>
            </>
          ) : (
            <>
              <div className="cat-line">
                <small>预计收到</small>
                <b>
                  {formatEther(review.output)} {unitOut}
                </b>
              </div>
              <div className="cat-line">
                <small>{!buy && venue === "Classic" ? "手续费前下限" : "合约下限"}</small>
                <b>
                  {formatEther(review.minOut)} {unitOut}
                </b>
              </div>
              {!buy && venue === "Classic" && (
                <small>Classic 的合约下限按扣费前金额计算，实际到账会扣除协议费及适用税费。</small>
              )}
              {venue === "PCS V2" && review.tax === undefined && (
                <small>路由估算不含转账税，实际到账受代币规则影响。</small>
              )}
            </>
          )}
          <div className="cat-line">
            <small>预估网络费</small>
            {formatEther(review.gasEstimate)} BNB
          </div>
          {!buy && review.gasEstimate >= review.output && (
            <div role="alert" className="cat-cost-warning">
              {approval ? "仅授权的网络费" : "预估网络费"}已达到或超过预计卖出所得。按当前估算，
              {approval ? "仅授权就会多花" : "卖出将净支出"} {formatEther(review.gasEstimate - review.output)}{" "}
              BNB{approval ? "，另有卖出网络费" : ""}。
            </div>
          )}
          <small>当前账户 {short(review.account)} · 链上交易公开</small>
          <button disabled={!!busy} onClick={() => setReview(undefined)}>
            取消核对
          </button>
          <button className="cat-cta" disabled={signing || !!busy || waiting} onClick={act}>
            {busy === "read"
              ? "正在更新…"
              : signing
                ? "等待钱包确认…"
                : ttl
                  ? approval
                    ? "确认授权"
                    : "确认并在钱包签名"
                  : "重新报价"}
          </button>
        </dialog>
      )}
      {error && (
        <small role="alert" className="cat-bad">
          {error}
        </small>
      )}
      {shortBnb && !waiting && !review && !shortToken ? (
        <>
          <small>
            {buy ? "余额不足以支付买入金额并预留网络费。" : "授权与卖出需要 BNB 支付网络费。"}{" "}
            公开充值可能关联地址。
          </small>
          <a className="cat-cta" href="#/wallet">
            去充值 BNB <Icon name="arrow-right" />
          </a>
        </>
      ) : (
        <button
          className="cat-cta"
          disabled={!!review || signing || !!busy || !valid || waiting || shortToken}
          onClick={act}
        >
          {busy === "read"
            ? "核对链上订单…"
            : signing || busy === "send"
              ? "等待钱包确认…"
              : waiting
                ? "链上确认中…"
                : buy
                  ? "核对买单"
                  : "核对卖单"}
        </button>
      )}
      {last?.status === "confirmed" && last.action === "approve" && !buy && (
        <small>授权已确认。核对卖单后再签名，才会卖出代币。</small>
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
      {waiting && <small>可离开此页，钱包页会继续跟踪。请勿重复下单。</small>}
    </div>
  );
}
