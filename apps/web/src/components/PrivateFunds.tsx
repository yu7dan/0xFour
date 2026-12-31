import { useEffect, useRef, useState } from "react";
import { formatEther, getAddress, type EIP1193Provider } from "viem";
import { OrderError, checkAccount, reader, type Session } from "../lib/orders.ts";
import {
  authorize,
  broadcast,
  destination,
  pool,
  preview,
  quote,
  status,
  type Access,
  type Quote,
} from "../lib/hinkal.ts";
import {
  historyKey,
  readPayments,
  paymentGuidance,
  savePayment,
  stages,
  type Payment,
  type Direction,
} from "../lib/privateHistory.ts";
import { useTradingAccount } from "./TradingAccount.js";
import { Icon } from "./UI.js";
import { FundingDialog } from "./Assets.js";

type Review = { order: Quote; gas: bigint; source: Session };
const accessByWallet = new WeakMap<Session, Map<Direction, Access>>();
// Do not send another payer's order IDs with a new session in the background.
const knownOrders = new WeakMap<Access, Set<string>>();
function remember(access: Access, id: string) {
  const ids = knownOrders.get(access) ?? new Set<string>();
  ids.add(id);
  knownOrders.set(access, ids);
}
function validAccess(s: Session, d: Direction, id?: string) {
  const value = accessByWallet.get(s)?.get(d);
  return value && (!id || knownOrders.get(value)?.has(id)) && value.expires > Date.now() + 10000
    ? value
    : undefined;
}
async function payer(s: Session, d: Direction, signal: AbortSignal) {
  if (d === "out") {
    await checkAccount(s);
    return s;
  }
  const provider = (window as Window & { ethereum?: EIP1193Provider }).ethereum;
  if (!provider) throw new OrderError("请在装有 BSC 钱包的浏览器中打开，使用外部钱包付款。");
  const [addr] = await provider.request({ method: "eth_requestAccounts" });
  if (!addr) throw new OrderError("未连接付款钱包。");
  signal.throwIfAborted();
  const external: Session = { provider, kind: "browser", account: getAddress(addr) };
  const chain = await provider.request({ method: "eth_chainId" });
  signal.throwIfAborted();
  if (Number(chain) !== 56)
    await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x38" }] });
  await checkAccount(external);
  return external;
}
async function openAccess(s: Session, source: Session, d: Direction, signal: AbortSignal) {
  const existing = validAccess(s, d);
  if (existing?.account === source.account) return existing;
  const access = await authorize(source, signal);
  signal.throwIfAborted();
  const all = accessByWallet.get(s) ?? new Map<Direction, Access>();
  all.set(d, access);
  accessByWallet.set(s, all);
  return access;
}
const amountText = (v: bigint) => formatEther(v) + " BNB";
const historyChanged = "cat-payments-updated";
function storeRow(key: string, row: Payment | null, id?: string) {
  savePayment(localStorage, key, row, id);
  window.dispatchEvent(new Event(historyChanged));
}
const unavailable = "暂时无法连接或核验 Hinkal。请检查网络，稍后重试。";
function describe(e: unknown) {
  if (e instanceof OrderError) return e.message;
  if ((e as { code?: number })?.code === 4001) return "已取消钱包请求。";
  return unavailable;
}

export default function PrivateFunds({
  s,
  active,
  preset,
  show,
  updated,
  issuance = false,
  disabled = false,
}: {
  s: Session;
  active: boolean;
  preset?: { direction: Direction; recipient?: string; seq: number };
  show: (next: boolean) => void;
  updated: () => void;
  issuance?: boolean;
  disabled?: boolean;
}) {
  const { signing, withWallet } = useTradingAccount();
  const key = historyKey(s.account);
  const [direction, setDirection] = useState<Direction>(s.kind === "embedded" ? "in" : "out");
  const [input, setAmount] = useState("0.01");
  const [to, setTo] = useState("");
  const [review, setReview] = useState<Review>();
  const [rows, setRows] = useState<Payment[]>(() => {
    try {
      return readPayments(localStorage, key);
    } catch {
      return [];
    }
  });
  const [error, warn] = useState("");
  const [working, busy] = useState("");
  const [confirm, ack] = useState(false);
  const [refresh, tick] = useState(0);
  const [paused, pause] = useState(false);
  const ref = useRef<AbortController | null>(null);

  const [now, clock] = useState(Date.now);
  const [saved, setSaved] = useState("");
  const [payouts, setPayouts] = useState<Record<string, string>>({});
  function showPayout(id: string, hash: string) {
    setPayouts((old) => (old[id] === hash ? old : { ...old, [id]: hash }));
  }
  const section = useRef<HTMLDivElement>(null);
  const incoming = direction === "in";
  const eta = review ? Math.max(0, Math.ceil((review.order.created + 90000 - now) / 1000)) : 0;
  const updateRef = useRef(updated);
  updateRef.current = updated;
  useEffect(() => {
    if (!review) return;
    const id = setInterval(() => clock(Date.now()), 1000);
    return () => clearInterval(id);
  }, [review]);
  useEffect(() => {
    if (!preset) return;
    setDirection(preset.direction);
    setReview(undefined);
    ack(false);
    warn("");
    if (preset.direction === "out" && preset.recipient) setTo(preset.recipient);
  }, [preset]);
  useEffect(() => {
    if (!active) {
      setReview(undefined);
      setTo("");
      ack(false);
      warn("");
      busy("");
    }
    return () => {
      ref.current?.abort();
      ref.current = null;
    };
  }, [s, active]);
  useEffect(() => {
    function refreshRows() {
      try {
        setRows(readPayments(localStorage, key));
      } catch {
        warn("无法读取本机订单记录，请检查存储设置。");
      }
    }
    refreshRows();
    window.addEventListener("storage", refreshRows);
    window.addEventListener(historyChanged, refreshRows);
    return () => {
      window.removeEventListener("storage", refreshRows);
      window.removeEventListener(historyChanged, refreshRows);
    };
  }, [key]);
  const visible = issuance ? rows.filter((r) => r.direction === "in") : rows;
  const waiting = visible.filter((r) => r.stage !== "completed" && r.stage !== "failed");
  const pending = waiting.map((r) => r.id + ":" + r.stage).join(",");
  useEffect(() => {
    if (review) section.current?.closest("dialog")?.scrollTo({ top: 0 });
  }, [review]);
  useEffect(() => {
    if (!pending) return;
    const c = new AbortController();
    let timer: number;
    const until = Date.now() + 600000;
    pause(false);
    async function poll() {
      let again = false,
        failed = false;
      for (const row of waiting) {
        const access = validAccess(s, row.direction, row.id);
        if (!access || c.signal.aborted) continue;
        again = true;
        try {
          const result = await status(access, row.id, c.signal);
          if (c.signal.aborted) return;
          if (result.hash) showPayout(row.id, result.hash);
          // "processing" also means Hinkal is still waiting for an unsigned order.
          if (row.stage === "unknown" && result.stage === "processing") continue;
          if (result.stage !== row.stage) {
            storeRow(key, { ...row, stage: result.stage });
            if (result.stage === "completed") updateRef.current();
          }
        } catch {
          failed = true;
        }
      }
      if (c.signal.aborted) return;
      pause(failed || !again || Date.now() >= until);
      if (again && Date.now() < until) timer = window.setTimeout(poll, failed ? 20000 : 7500);
    }
    void poll();
    return () => {
      c.abort();
      clearTimeout(timer);
    };
  }, [s, key, pending, refresh]);
  function reset() {
    setReview(undefined);
    warn("");
    ack(false);
  }
  function save(p: Payment) {
    try {
      storeRow(key, p);
    } catch {
      throw new OrderError("无法保存订单，请允许本机存储后再提交。");
    }
  }
  async function run(recheck?: Payment) {
    if (disabled || signing || ref.current) return;
    warn("");
    let submitted = false;
    const c = new AbortController();
    ref.current = c;
    const signal = c.signal;
    const d = recheck?.direction ?? direction;
    busy(recheck ? "正在查询订单…" : review ? "等待钱包确认…" : "正在核对付款钱包…");
    try {
      await withWallet(s, async () => {
        if (recheck) {
          const source = await payer(s, d, signal);
          signal.throwIfAborted();
          const session = await openAccess(s, source, d, signal);
          const result = await status(session, recheck.id, signal);
          signal.throwIfAborted();
          remember(session, recheck.id);
          if (result.hash) showPayout(recheck.id, result.hash);
          if (recheck.stage !== "unknown" || result.stage !== "processing")
            save({ ...recheck, stage: result.stage });
          if (result.stage === "completed") updated();
          tick((v) => v + 1);
          return;
        }
        if (!review) {
          const source = await payer(s, d, signal);
          signal.throwIfAborted();
          const { recipient, amount } = destination(source, incoming ? s.account : to.trim(), input);
          const balance = await reader(source).getBalance({ address: source.account });
          signal.throwIfAborted();
          if (balance <= amount) throw new OrderError("付款钱包 BNB 不足，请为协议费和网络费预留余额。");
          busy("正在验证 Hinkal，请签署会话消息…");
          const session = await openAccess(s, source, d, signal);
          signal.throwIfAborted();
          busy("请签署本次收款地址和金额…");
          const order = await quote(source, session, recipient, amount, signal);
          signal.throwIfAborted();
          busy("正在模拟 BNB 入池…");
          const gas = await preview(source, order);
          signal.throwIfAborted();
          clock(Date.now());
          setReview({ order, gas, source });
          return;
        }
        if (!confirm || !eta) return;
        setSaved("");
        const { source, order, gas } = review;
        const row: Payment = { id: order.orderId, time: Date.now(), direction: d, stage: "unknown" };
        const hash = await broadcast(source, order, gas, signal, () => {
          save(row);
          submitted = true;
        });
        // A wallet can broadcast after navigation. Keep the reference even then.
        const access = validAccess(s, d);
        if (access?.account === source.account) remember(access, row.id);
        save({ ...row, stage: "processing" });
        if (signal.aborted) return;
        setSaved(hash);
        tick((v) => v + 1);
        updated();
        reset();
        show(false);
      });
    } catch (e) {
      if (submitted && review && (e as { code?: number })?.code === 4001) {
        try {
          storeRow(key, null, review.order.orderId);
        } catch {
          /* leave unknown */
        }
        submitted = false;
      }
      if (!signal.aborted) {
        if (recheck || !submitted) accessByWallet.get(s)?.delete(d);
        if (!recheck) {
          setReview(undefined);
          ack(false);
        }
        warn(submitted ? "钱包可能已经提交。请先核对付款记录和订单进度，不要重复操作。" : describe(e));
      }
    } finally {
      if (ref.current === c) {
        ref.current = null;
        busy("");
      }
    }
  }
  return (
    <>
      {!issuance && <div className="cat-fund-route cat-private-route">
          <b><Icon name="shield-check" /> Hinkal 隐私转账</b>
          <small>仅支持原生 BNB。Hinkal 可见双方地址，另收协议费，出款需等待。</small>
          <div className="cat-private-options">
            {s.kind === "embedded" && (
              <button
                disabled={signing}
                onClick={() => {
                  setDirection("in");
                  show(true);
                }}
              >
                <Icon name="arrow-down" />
                隐私充值
              </button>
            )}
            <button
              disabled={signing}
              onClick={() => {
                setDirection("out");
                show(true);
              }}
            >
              <Icon name="send" />
              {s.kind === "embedded" ? "隐私提现" : "隐私转出"}
            </button>
          </div>
      </div>}
      {active && (
        <FundingDialog title={incoming ? "Hinkal 隐私充值" : "Hinkal 隐私提现"} busy={signing || !!working} close={() => show(false)}>
        <div className="cat-private cat-out" ref={section}>
          <div className="cat-line">
            <b>{incoming ? "从外部钱包充入" : "从当前钱包转出"}</b>
            <button disabled={signing} onClick={() => show(false)}>
              {issuance ? "返回发行" : "取消"}
            </button>
          </div>
          {review ? (
            <div className="cat-check">
              <span>付款</span>
              <code>{review.source.account}</code>
              <span>收款</span>
              <code>{review.order.recipient}</code>
              <span>目标到账</span>
              <b>{amountText(review.order.amount)}</b>
              <span>协议费</span>
              <b>{amountText(review.order.fee)}</b>
              <span>入池总额</span>
              <b>{amountText(review.order.value)}</b>
              <span>预估网络费</span>
              <b>{amountText(review.gas)}</b>
              <span>预计总支出</span>
              <b>{amountText(review.order.value + review.gas)}</b>
              <span>网络</span>
              <b>BSC 主网</b>
              <span>入池合约</span>
              <code>{pool}</code>
            </div>
          ) : (
            <>
              {incoming ? (
                <div>
                  <small>{issuance ? "发行钱包收款地址" : "当前钱包收款地址"}</small>
                  <code>{s.account}</code>
                </div>
              ) : (
                <label>
                  收款地址
                  <input
                    value={to}
                    autoComplete="off"
                    spellCheck={false}
                    disabled={signing}
                    onChange={(e) => setTo(e.target.value)}
                    placeholder="0x… · BSC 个人钱包"
                  />
                </label>
              )}
              <label>
                希望到账的 BNB 数量
                <input
                  value={input}
                  disabled={signing}
                  inputMode="decimal"
                  onChange={(e) => setAmount(e.target.value)}
                  placeholder="0.00"
                />
              </label>
              <div className="cat-private-options">
                {["0.01", "0.05", "0.1", "0.5"].map((v) => (
                  <button disabled={signing} key={v} aria-pressed={input === v} onClick={() => setAmount(v)}>
                    {v}
                  </button>
                ))}
              </div>
              <small>
                仅限 BSC 主网原生 BNB。{incoming ? "请用另一个地址的浏览器钱包付款。" : ""}
                会话与订单签名只用于获取报价。核对费用后，确认付款才会发送入池交易。
              </small>
            </>
          )}
          <small>Hinkal 会处理双方地址，金额、时间和网络信息仍可能暴露关联。订单号和进度保存在本机。</small>
          {issuance && <small>充值后需等待实际到账。返回时保留当前草稿，不会自动发行或改走公开转账。</small>}
          {review && (
            <label className="cat-private-confirm">
              <input
                type="checkbox"
                disabled={signing}
                checked={confirm}
                onChange={(e) => ack(e.target.checked)}
              />
              我已核对地址与费用，理解付款后由 Hinkal 处理出款。
            </label>
          )}
          {review && (
            <button disabled={signing} onClick={reset}>
              {eta ? "返回修改" : "报价已过期，重新核对"}
            </button>
          )}
          {(!review || eta > 0) && (
            <button
              className="cat-cta"
              disabled={signing || (review ? !confirm : !input || (!incoming && !to))}
              onClick={() => run()}
            >
              {working || (review ? "确认付款 · " + eta + "s" : "签名并获取报价")}
            </button>
          )}
          {error && <p role="alert">{error}</p>}
          {waiting.length > 0 && <small>还有 {waiting.length} 笔未完成订单，请先返回核对本机订单，避免重复付款。</small>}
        </div>
        </FundingDialog>
      )}
      {(saved || visible.length > 0 || (!active && error)) && <div className="cat-private cat-private-history">
      {!active && error && <p role="alert">{error}</p>}
      {saved && (
        <a href={"https://bscscan.com/tx/" + saved} target="_blank" rel="noreferrer">
          查看刚提交的入池交易 <Icon name="external-link" />
        </a>
      )}
      {visible.length > 0 && (
        <details open={!!waiting.length}>
          <summary className={waiting.length ? "cat-warn-text" : ""}>
            {issuance ? "发行钱包充值订单" : "本机订单"} · {visible.length}{waiting.length > 0 && ` · ${waiting.length} 笔待核对`}
          </summary>
          {working && !active && <p role="status">{working}</p>}
          <small>提交后可以离开页面。重新打开时可能需要原付款钱包签署查询会话。请勿公开分享订单编号。</small>
          {visible.map((row) => (
            <div key={row.id} className="cat-private-row">
              <div className="cat-line">
                <b>
                  {row.direction === "in" ? "充值" : "转出"} · {stages[row.stage]}
                </b>
                {payouts[row.id] && (
                  <a href={"https://bscscan.com/tx/" + payouts[row.id]} target="_blank" rel="noreferrer">
                    查看出款 <Icon name="external-link" />
                  </a>
                )}
                {row.stage !== "failed" && !(row.stage === "completed" && payouts[row.id]) && (
                  <button disabled={disabled || signing} onClick={() => void run(row)}>
                    {row.stage === "completed"
                      ? "查询出款"
                      : validAccess(s, row.direction, row.id)
                        ? "刷新"
                        : "验证并查询"}
                  </button>
                )}
              </div>
              <small>{new Date(row.time).toLocaleString("zh-CN")}</small>
              <small>{paymentGuidance(row)}</small>
              {row.stage !== "failed" && !validAccess(s, row.direction, row.id) && !payouts[row.id] && (
                <small>
                  用{row.direction === "in" ? "原外部付款钱包" : "当前内置钱包"}签署查询会话，查询不会扣款。
                </small>
              )}
              <details>
                <summary>查看订单号</summary>
                <code>{row.id}</code>
              </details>
            </div>
          ))}
          {paused && waiting.length > 0 && <small>自动查询暂停。请手动更新进度。</small>}
        </details>
      )}
      </div>}
    </>
  );
}
