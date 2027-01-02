import { reviewMode } from "../lib/review.js";
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { formatEther, formatUnits, getAddress, isAddress, zeroAddress, type Address } from "viem";
import { defaults, prepareTransfer, readAsset, type Asset, type TransferReview } from "../lib/funds.ts";
import { HISTORY_LIMIT, TOKEN_LIMIT } from "../lib/history.ts";
import { costMessage, displayBNB, position, valueAsset } from "../lib/portfolio.ts";
import { approvalSnapshot, OrderError, type Session } from "../lib/orders.ts";
import { usePublicDestination } from "./PublicDestination.js";
import { prepareRevoke, type RevokeReview } from "../lib/revoke.ts";
import { formatActivityCsv } from "../lib/exportHistory.ts";
import { actionLabel, stateLabel, useTradingAccount, type Activity } from "./TradingAccount.js";
import { PrivacyGuard } from "./PrivacyGuard.js";
import { Icon } from "./UI.js";
import { ReceiptRecovery } from "./ReceiptRecovery.js";
import { MyLaunches } from "./LaunchResults.js";
import "../assets.css";

const short = (a: string) => a.slice(0, 7) + "…" + a.slice(-5);
const balance = (asset: Asset) => formatUnits(asset.balance, asset.decimals);

export function FundingDialog({ title, busy, close, children }: {
  title: string;
  busy: boolean;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog ref={ref} className="cat-fund-form" aria-label={title} onCancel={(e) => {
      e.preventDefault();
      if (!busy) close();
    }}>
      <div className="cat-line cat-fund-head">
        <b>{title}</b>
        <button aria-label="关闭" disabled={busy} onClick={close}><Icon name="x" /></button>
      </div>
      {children}
    </dialog>
  );
}

function CopyAddress({ address }: { address: Address }) {
  const [status, set] = useState("");
  return (
    <button
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(address);
          set("已复制");
        } catch {
          set("请手动复制");
        }
        setTimeout(() => set(""), 2000);
      }}
    >
      <Icon name={status === "已复制" ? "check" : "copy"} />
      {status || "复制地址"}
    </button>
  );
}
function Receive({ address, issuance }: { address: Address; issuance?: boolean }) {
  const [qr, set] = useState("");
  useEffect(() => {
    let active = true;
    void import("qrcode")
      .then((q) => q.toDataURL(address, { width: 212, margin: 3 }))
      .then((v) => {
        if (active) set(v);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [address]);
  return (
    <div className="cat-receive">
      {qr && <img src={qr} width={182} height={182} alt="本钱包的 BSC 收款地址二维码" />}
      <div>
        <h2>{issuance ? "公开充值至发行钱包" : "收款至当前钱包"}</h2>
        <p className="cat-public-warn">
          <strong>公开路径提示</strong>　直接转入会公开来源与{issuance ? "发行" : "交易"}钱包的链上关联。如需减少关联，请返回选择「隐私充值」。
        </p>
        <p>
          请在转出平台选择 BNB Smart Chain（BEP-20），核对完整地址，并为后续买卖、授权或发币预留 BNB 网络费。二维码仅包含地址。
        </p>
        <code>{address}</code>
        <CopyAddress address={address} />
      </div>
    </div>
  );
}

function Send({
  s,
  asset,
  close,
  openPrivate,
}: {
  s: Session;
  asset: Asset;
  close: () => void;
  openPrivate: (recipient: string) => void;
}) {
  const { sign, signing, accountWallets = [] } = useTradingAccount();
  const [review, setReview] = useState<TransferReview>();
  const [to, setTo] = useState("");
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const op = useRef<AbortController | null>(null);
  useEffect(() => () => op.current?.abort(), []);
  const destination = usePublicDestination(s.account, asset.token, to, accountWallets);
  const { linkage } = destination;
  async function proceed() {
    if (op.current || signing || !destination.allowed) return;
    const c = new AbortController();
    op.current = c;
    setBusy(true);
    setMessage("");
    try {
      if (review) {
        await sign(s, review, c.signal, destination.recheck);
        if (!c.signal.aborted) close();
      } else {
        await destination.recheck();
        c.signal.throwIfAborted();
        const result = await prepareTransfer(s, asset, to, input);
        if (!c.signal.aborted) setReview(result);
      }
    } catch (e) {
      if (!c.signal.aborted) {
        setReview(undefined);
        setMessage(
          e instanceof OrderError
            ? e.message
            : review
              ? "未确认提交结果，请先在钱包里核对交易，再决定是否重试。"
              : "无法模拟转账，请核对收款地址、代币限制和网络。",
        );
      }
    } finally {
      op.current = null;
      if (!c.signal.aborted) setBusy(false);
    }
  }
  return (
    <div className="cat-out">
      <h2>{review ? "核对转账" : "转出 " + asset.symbol} · BSC 主网</h2>
      {asset.token !== zeroAddress && <small>代币合约 · {asset.token}</small>}
      {review ? (
        <div className="cat-check">
          <span>从</span>
          <code>{s.account}</code>
          <span>转至</span>
          <code>{review.recipient}</code>
          <span>转出金额</span>
          <b>
            {review.input} {review.symbol}
          </b>
          <span>预估网络费</span>
          <b>{formatEther(review.fee)} BNB</b>
        </div>
      ) : (
        <>
          <label>
            收款地址
            <input
              value={to}
              disabled={busy}
              autoComplete="off"
              spellCheck={false}
              placeholder="0x…"
              onChange={(e) => setTo(e.target.value)}
            />
          </label>
          <label>
            转出数量
            <input
              value={input}
              disabled={busy}
              inputMode="decimal"
              placeholder="0.00"
              onChange={(e) => setInput(e.target.value)}
            />
          </label>
          <div className="cat-line">
            <small>
              可用 {balance(asset)} {asset.symbol}
            </small>
            {asset.token !== zeroAddress && (
              <button disabled={busy} onClick={() => setInput(balance(asset))}>
                全部
              </button>
            )}
          </div>
        </>
      )}
      <small>
        普通转账会公开双方地址，链上成交后无法撤销。
        {asset.token !== zeroAddress ? "代币税可能影响到账金额。" : ""}网络费以钱包为准。
      </small>
      {linkage && (
        <div
          className={"cat-linkage-warn cat-linkage-" + linkage.severity}
          role={linkage.severity === "critical" ? "alert" : "status"}
        >
          <b>
            <Icon name="triangle-alert" size={15} /> {linkage.title}
          </b>
          <small>{linkage.detail}</small>
          {linkage.suggestPrivateSend && asset.token === zeroAddress && (
            <button type="button" disabled={busy || signing} className="cat-hygiene-link" onClick={() => openPrivate(to.trim())}>
              改用 Hinkal 隐私提现 <Icon name="arrow-right" size={13} />
            </button>
          )}
        </div>
      )}
      {destination.notice}
      {message && <span role="alert">{message}</span>}
      <div className="cat-line">
        <button disabled={busy} onClick={() => (review ? setReview(undefined) : close())}>
          {review ? "修改" : "取消"}
        </button>
        <button disabled={busy || signing || !input || !to || !destination.allowed} onClick={proceed} className="cat-cta">
          {busy ? "处理中…" : review ? "确认并在钱包签名" : "核对转账"}
        </button>
      </div>
    </div>
  );
}

function HistoryControl({ s }: { s: Session }) {
  const { history, editHistory, signing } = useTradingAccount();
  const [confirm, ask] = useState<"clear" | "remember">();
  const [busy, wait] = useState(false);
  const { saved, warning, rows, tokens } = history;
  async function apply() {
    if (!confirm || busy || signing) return;
    wait(true);
    try {
      await editHistory(s, { type: confirm });
      ask(undefined);
    } finally {
      wait(false);
    }
  }
  return (
    <div className="cat-history-control">
      <div className="cat-line">
        <small>
          <Icon name="history" size={14} /> {saved ? "交易记录已在本机保存" : "交易记录仅在本标签页保存"}
        </small>
        {!confirm && (
          <div>
            {!saved && (
              <button disabled={signing} onClick={() => ask("remember")}>
                记住记录
              </button>
            )}
            {(saved || rows.length > 0 || tokens.length > 0) && (
              <button disabled={signing} onClick={() => ask("clear")}>
                清除记录
              </button>
            )}
          </div>
        )}
      </div>
      {confirm && (
        <div className="cat-history-note">
          <b>{confirm === "remember" ? "在此浏览器记住当前钱包？" : "清除当前钱包的记录？"}</b>
          <p>
            {confirm === "remember"
              ? "在此站点保存交易哈希、成交明细和手动添加的代币，退出后仍保留。下次登录同一钱包可恢复持仓成本。记录在本机未加密，共用设备请勿开启。"
              : "将清除当前钱包的交易记录和手动添加的代币，关闭本机保存。持仓成本可能无法恢复。链上资产、钱包和隐私转账订单不受影响。"}
          </p>
          {confirm === "clear" && rows.some(needsReview) && (
            <p role="alert">仍有未核对的交易。清除会停止跟踪，请先保留交易哈希。</p>
          )}
          <div className="cat-line">
            <button disabled={busy} onClick={() => ask(undefined)}>
              取消
            </button>
            <button
              className={confirm === "clear" ? "cat-bad" : "cat-cta"}
              disabled={busy || signing}
              onClick={apply}
            >
              {confirm === "clear" ? "确认清除" : "开启本机保存"}
            </button>
          </div>
        </div>
      )}
      {warning && <p role="alert">{warning}</p>}
    </div>
  );
}

function ApprovalDetails({ s, row, latest }: { s: Session; row: Activity; latest: boolean }) {
  const [state, set] = useState<Awaited<ReturnType<typeof approvalSnapshot>> | "loading" | "failed">();
  const [revoke, setRevoke] = useState<RevokeReview>();
  const [revokeBusy, setRevokeBusy] = useState(false);
  const [revokeError, setRevokeError] = useState("");
  const { signing, sign, pushToast } = useTradingAccount();
  if (row.status !== "confirmed" || !isAddress(row.token)) return null;
  const token = row.token;
  async function check() {
    set("loading");
    setRevoke(undefined);
    setRevokeError("");
    try {
      set(await approvalSnapshot(s, token, row.hash));
    } catch {
      set("failed");
    }
  }
  async function startRevoke() {
    if (!state || typeof state === "string" || state.remaining === 0n || signing || revokeBusy) return;
    setRevokeBusy(true);
    setRevokeError("");
    try {
      const prepared = await prepareRevoke(s, { token, spender: state.spender, venue: state.venue });
      setRevoke(prepared);
    } catch (e) {
      setRevokeError(e instanceof OrderError ? e.message : "无法模拟撤销授权，请检查网络或 BNB 余额。");
    } finally {
      setRevokeBusy(false);
    }
  }
  async function confirmRevoke() {
    if (!revoke || signing || revokeBusy) return;
    setRevokeBusy(true);
    setRevokeError("");
    try {
      await sign(s, revoke, new AbortController().signal);
      setRevoke(undefined);
      pushToast?.("撤销授权交易已提交，等待链上确认", "good");
    } catch (e) {
      setRevoke(undefined);
      setRevokeError(e instanceof OrderError ? e.message : "撤销授权未完成，请核对钱包活动。");
    } finally {
      setRevokeBusy(false);
    }
  }
  return (
    <div className="cat-allowance">
      {latest && !signing && <small>目前只查到授权。请先核对是否已有卖单，刷新不会自动卖出。</small>}
      <button type="button" disabled={state === "loading" || signing || revokeBusy} onClick={check}>
        {state === "loading" ? "正在读取额度…" : "核对剩余额度"}
      </button>
      {state === "failed" && <small role="alert">授权读取失败，请查看 BscScan 或稍后重试。</small>}
      {state && typeof state !== "string" && (
        <div role="status">
          <b>
            {state.venue} · 剩余授权 {formatEther(state.remaining)} 枚
          </b>
          <small>
            原授权 {formatEther(state.approved)} 枚 · 查询区块 #{String(state.blockNumber)}
          </small>
          <code>{state.spender}</code>
          <small>额度可能被后续交易改变，成交请以卖出回执为准。</small>
          {!reviewMode && state.remaining > 0n && !revoke && (
            <button type="button" disabled={signing || revokeBusy} onClick={startRevoke}>
              {revokeBusy ? "正在估算撤销费用…" : "撤销授权（归零）"}
            </button>
          )}
          {!reviewMode && revoke && (
            <div className="cat-revoke-box">
              <small>
                将 {revoke.venue} 授权额度设为 0 · 预估网络费 ≈ {formatEther(revoke.gasEstimate)} BNB
              </small>
              <div className="cat-line">
                <button type="button" disabled={revokeBusy} onClick={() => setRevoke(undefined)}>
                  取消
                </button>
                <button
                  type="button"
                  className="cat-cta"
                  disabled={signing || revokeBusy}
                  onClick={confirmRevoke}
                >
                  {revokeBusy ? "提交中…" : "确认撤销授权"}
                </button>
              </div>
            </div>
          )}
          {revokeError && <small role="alert">{revokeError}</small>}
        </div>
      )}
      {latest && !signing && <a href={"#/bsc/" + token + "/sell"}>查看卖出报价</a>}
    </div>
  );
}

const needsReview = (a: Activity) => a.status === "pending" || a.status === "review" || a.status === "unverified";
const walletTabs = ["持仓", "活动", "发行", "授权"] as const;
type WalletTab = typeof walletTabs[number];
type ActivityFilter = "all" | "unresolved" | "trade" | "transfer" | "approve";
function ActivityList({ rows, s, filter, setFilter, unresolved }: {
  rows: Activity[];
  s: Session;
  filter: ActivityFilter;
  setFilter: (value: ActivityFilter) => void;
  unresolved: Activity[];
}) {
  const { pushToast } = useTradingAccount();
  const [limit, more] = useState(10);
  const approvals = filter === "approve";
  const visible = filter === "all" ? rows : filter === "unresolved" ? unresolved : rows.filter((a) => {
    if (filter === "trade") return a.action === "buy" || a.action === "sell";
    if (approvals) return a.action === "approve" || a.action === "revoke";
    return a.action === filter;
  });
  function exportCsv() {
    if (!rows.length) return;
    const csv = formatActivityCsv(s.account, rows);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `0xcat-${s.account.slice(0, 8)}-activity.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    pushToast?.("已导出公开交易对账单（不含隐私订单）", "good");
  }
  return (
    <div>
      <div className="cat-line">
        <h2>
          <Icon name={approvals ? "shield-check" : "history"} /> {approvals ? "授权与撤销" : "交易活动"}
        </h2>
        {!approvals && rows.length > 0 && (
          <button type="button" className="cat-export-btn" onClick={exportCsv}>
            导出对账 CSV
          </button>
        )}
      </div>
      {approvals ? <p>仅列出当前钱包在此提交的授权与撤销。请核对链上剩余额度，授权成功不代表卖出成交。</p> : <p>
        显示当前钱包在此提交的最近 {HISTORY_LIMIT}{" "}
        条已结束记录及确认中和待核对的交易。CSV 含完整钱包地址、交易哈希及浏览器链接，请谨慎分享。隐私订单不会导出。
      </p>}
      {!approvals && rows.length > 0 && (
        <div className="cat-act-filters" role="group" aria-label="活动筛选">
          {(
            [
              ["all", "全部"],
              ["unresolved", `需关注 · ${unresolved.length}`],
              ["trade", "交易"],
              ["transfer", "转账"],
            ] as const
          ).map(([val, label]) => (
            <button
              key={val}
              type="button"
              aria-pressed={filter === val}
              onClick={() => {
                setFilter(val);
                more(10);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {!visible.length && <small>{approvals ? "暂无授权记录" : rows.length ? "该分类下暂无记录" : "暂无记录"}</small>}
      {visible.slice(0, limit).map((a) => {
        const origIdx = rows.indexOf(a);
        return (
          <div key={a.hash} className={"cat-activity-item" + (needsReview(a) ? " cat-attention" : "")}>
            <div className="cat-line cat-asset-row">
              <div>
                {!a.token || a.token === zeroAddress ? (
                  <b>{a.token ? "转出 BNB" : "发行代币"}</b>
                ) : (
                  <a href={"#/bsc/" + a.token}>
                    {actionLabel[a.action]} · {short(a.token)}
                  </a>
                )}
                <small>{new Date(a.time).toLocaleString("zh-CN")}</small>
                {a.networkFee && <small title={formatEther(BigInt(a.networkFee)) + " BNB"}>
                  网络费 {displayBNB(BigInt(a.networkFee))} BNB
                </small>}
              </div>
              <div>
                <b className={a.status === "confirmed" ? "cat-good" : ""}>{stateLabel[a.status]}</b>
                <a href={"https://bscscan.com/tx/" + a.hash} target="_blank" rel="noreferrer">
                  <small>BscScan</small>
                  <Icon name="external-link" size={13} />
                </a>
              </div>
            </div>
            <ReceiptRecovery s={s} row={a} />
            {a.action === "approve" && (
              <ApprovalDetails
                s={s}
                row={a}
                latest={
                  !rows.slice(0, origIdx).some((next) => next.token.toLowerCase() === a.token.toLowerCase())
                }
              />
            )}
          </div>
        );
      })}
      {limit < visible.length && (
        <button className="cat-more-activity" onClick={() => more((n) => n + 10)}>
          查看更多 · 还剩 {visible.length - limit} 条
        </button>
      )}
    </div>
  );
}
const PrivateFunds = lazy(() => import("./PrivateFunds.js"));

export function IssueFunding({ s, disabled, updated }: { s: Session; disabled: boolean; updated: () => void }) {
  const [panel, show] = useState<"private" | "receive">();
  function close() {
    show(undefined);
    updated();
  }
  return (
    <div className="cat-assets launch-funds">
      <button className="launch-fund-private" disabled={disabled} onClick={() => show("private")}>
        <Icon name="shield-check" /> Hinkal 隐私充值
      </button>
      <button disabled={disabled} onClick={() => show("receive")}><Icon name="globe" /> 公开充值</button>
      {panel === "receive" && (
        <FundingDialog title="公开充值 · BSC" busy={false} close={close}>
          <Receive address={s.account} issuance />
          <button className="cat-cta" onClick={close}>返回发行并刷新余额</button>
        </FundingDialog>
      )}
      <Suspense fallback={<small>正在加载 Hinkal…</small>}>
        <PrivateFunds key={s.account} s={s} issuance disabled={disabled} active={panel === "private"}
          show={(next) => next ? show("private") : close()} updated={updated} />
      </Suspense>
    </div>
  );
}

function Profit({ label, value }: { label: string; value: bigint | null }) {
  return (
    <div>
      <small>{label}</small>
      <b className={value === null || !value ? "" : value > 0n ? "cat-good" : "cat-bad"}>
        {value === null ? "暂无报价" : displayBNB(value, true)}
      </b>
    </div>
  );
}

export function useWalletAssets(s: Session) {
  const { activities, signing, history } = useTradingAccount();
  const extra = history.tokens;
  const [assets, set] = useState<Record<string, (Asset & { value?: bigint | null }) | null>>({});
  const [version, refresh] = useState(0);
  const [loading, wait] = useState(false);
  const tokens = [
    ...new Set([
      ...defaults,
      ...extra,
      ...activities
        .filter((a) => a.status === "confirmed" && a.token && a.token !== zeroAddress && isAddress(a.token))
        .map((a) => getAddress(a.token)),
    ]),
  ];
  const ids = tokens.join(",");
  useEffect(() => {
    // Keep wallet RPC capacity for the time-limited approval → sale sequence.
    if (signing) return;
    let alive = true,
      timer: number;
    async function load() {
      wait(true);
      const items = ids.split(",") as Address[];
      const byToken = new Map(
        activities.flatMap((a) =>
          a.source === "Classic" || a.source === "OpenFour"
            ? [[a.token.toLowerCase(), a.source] as const]
            : [],
        ),
      );
      // Limit requests to the selected wallet RPC. One failing asset cannot hide the others.
      async function next() {
        while (alive && items.length) {
          const token = items.shift()!;
          const result = await readAsset(s, token).catch(() => null);
          if (!alive) return;
          if (!result) {
            set((prev) => ({ ...prev, [token]: null }));
            continue;
          }
          set((prev) => (prev[token]?.balance === result.balance ? prev : { ...prev, [token]: result }));
          const value = await valueAsset(s, result, byToken.get(token.toLowerCase())).catch(() => null);
          if (alive) set((prev) => ({ ...prev, [token]: { ...result, value } }));
        }
      }
      await Promise.all(Array.from({ length: 4 }, next));
      if (alive) {
        wait(false);
        timer = window.setTimeout(load, 30000);
      }
    }
    void load();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [s, ids, activities, version, signing]);
  return {
    assets, tokens, loading,
    refresh: () => refresh((v) => v + 1),
    rememberAsset: (asset: Asset) => set((old) => ({ ...old, [asset.token]: asset })),
  };
}

function Holdings({ s }: { s: Session }) {
  const { activities, signing, history, editHistory, accountWallets } = useTradingAccount();
  const { assets, tokens, loading, refresh, rememberAsset } = useWalletAssets(s);
  const [tab, selectTab] = useState<WalletTab>("持仓");
  const [filter, setFilter] = useState<ActivityFilter>("all");
  const unresolved = activities.filter(needsReview);
  const alias = accountWallets.find((w) => w.address === s.account && !w.hidden)?.alias;
  const tabs = useRef<HTMLDivElement>(null);
  function select(next: WalletTab, focusPending = false) {
    selectTab(next);
    setFilter(next === "授权" ? "approve" : focusPending ? "unresolved" : "all");
    if (focusPending) {
      tabs.current?.querySelector<HTMLButtonElement>("#wallet-tab-1")?.focus({ preventScroll: true });
      tabs.current?.scrollIntoView({ block: "start" });
    }
  }
  const [panel, show] = useState<"receive" | "import" | "private" | Asset>();
  const [privatePreset, setPrivatePreset] = useState<{
    direction: "in" | "out";
    recipient?: string;
    seq: number;
  }>();
  const openPrivate = (direction: "in" | "out", recipient?: string) => {
    setPrivatePreset((prev) => ({ direction, recipient, seq: (prev?.seq ?? 0) + 1 }));
    show("private");
  };
  const [query, change] = useState("");
  const [error, warn] = useState("");
  const [adding, add] = useState(false);
  async function importToken() {
    if (!isAddress(query.trim())) return warn("请填写有效的 BSC 代币合约地址。");
    const token = getAddress(query.trim());
    if (tokens.includes(token)) return warn("该资产已在列表中。");
    if (history.tokens.length >= TOKEN_LIMIT) return warn("当前钱包最多手动添加 " + TOKEN_LIMIT + " 种代币。");
    add(true);
    try {
      const asset = await readAsset(s, token);
      await editHistory(s, { type: "import", token });
      rememberAsset(asset);
      show(undefined);
      change("");
    } catch {
      warn("无法读取此合约的代币资料，请核对地址或重试。");
    } finally {
      add(false);
    }
  }
  const native = assets[zeroAddress];
  const holdings = tokens
    .slice(1)
    .sort((a, b) => Number(!!assets[b]?.balance) - Number(!!assets[a]?.balance));
  const priced = holdings.map((t) => assets[t]);
  const total = priced.reduce((sum, a) => sum + (a?.value ?? 0n), 0n);
  const missing = priced.filter((a) => a === null || a?.value === null).length;
  const pricing = priced.some((a) => a !== null && a?.value === undefined);
  return (
    <>
      <section className="cat-panel cat-vault">
        <div className="cat-line">
          <small><bdi>{alias || "交易钱包"}</bdi> · BSC 主网 · 可用余额</small>
          <button disabled={loading} aria-label="刷新资产" onClick={refresh}>
            <Icon name="refresh-cw" />
          </button>
        </div>
        <strong title={native ? balance(native) + " BNB" : undefined}>
          {native ? displayBNB(native.balance) : native === null ? "暂不可用" : "…"} <small>BNB</small>
        </strong>
        <div className="cat-valuation">
          <div>
            <small>代币估值 · BNB</small>
            <b>{pricing ? "估值中…" : missing === priced.length ? "—" : displayBNB(total)}</b>
          </div>
          <div>
            <small>已估值合计 · BNB</small>
            <b>{pricing || !native ? "—" : displayBNB(native.balance + total)}</b>
          </div>
        </div>
        {missing > 0 && <small>{missing} 项资产暂时无法估值，未计入合计</small>}
        {!reviewMode && native?.balance === 0n && (
          <p className="cat-first-funds" role="status">
            这个内置钱包还没有 BNB。登录钱包不会自动转入资产，请在 BSC 充值原生 BNB 并预留网络费。
          </p>
        )}
        <div className="cat-line cat-address">
          <code>{s.account}</code>
          <CopyAddress address={s.account} />
        </div>
        {!reviewMode && (
          <div className="cat-funding">
            <header className="cat-funding-heading"><div><h2>资金操作</h2><small>为当前交易钱包准备 BNB，或从这里转出资金</small></div><span>隐私充值是可选路径</span></header>
            <div className="cat-fund-route">
              <b><Icon name="globe" /> 公开转账</b>
              <small>双方地址与金额在链上公开可见。请预留 BNB 网络费。</small>
              <div className="cat-private-options">
                <button disabled={signing || adding} onClick={() => show("receive")}>
                  <Icon name="arrow-down" /> 普通收款
                </button>
                <button disabled={signing || adding || !native?.balance} onClick={() => show(native ?? undefined)}>
                  <Icon name="arrow-up-right" /> 转出 BNB
                </button>
              </div>
            </div>
            <Suspense fallback={<small>正在加载隐私转账…</small>}>
              <PrivateFunds
                s={s}
                active={panel === "private"}
                preset={privatePreset}
                show={(next) => show(next ? "private" : undefined)}
                updated={refresh}
              />
            </Suspense>
          </div>
        )}
        <HistoryControl s={s} />
      </section>
      {panel && panel !== "private" && (panel === "import" || !reviewMode) && (
        <FundingDialog
          title={panel === "receive" ? "普通收款" : panel === "import" ? "代币管理" : "公开转账"}
          busy={signing || adding}
          close={() => show(undefined)}
        >
          {panel === "receive" ? (
            <Receive address={s.account} />
          ) : panel === "import" ? (
            <div className="cat-out">
              <h2>添加 BEP-20 代币</h2>
              <label>
                合约地址
                <input
                  disabled={adding}
                  placeholder="0x…"
                  value={query}
                  onChange={(e) => {
                    change(e.target.value);
                    warn("");
                  }}
                />
              </label>
              <small>名称可以重复，请核对合约地址。添加代币无须签名。</small>
              {error && <span role="alert">{error}</span>}
              <button className="cat-cta" disabled={!query || adding} onClick={importToken}>
                {adding ? "读取中…" : "添加代币"}
              </button>
            </div>
          ) : (
            <Send
              key={panel.token}
              s={s}
              asset={panel}
              close={() => show(undefined)}
              openPrivate={(recipient) => openPrivate("out", recipient)}
            />
          )}
        </FundingDialog>
      )}
      {unresolved.length > 0 && (
        <button className="cat-pending" onClick={() => select("活动", true)}>
          <Icon name="triangle-alert" /> {unresolved.length} 笔交易需关注
          <span>核对进度 <Icon name="arrow-right" size={14} /></span>
        </button>
      )}
      <PrivacyGuard
        s={s}
        balanceWei={native?.balance}
        openPrivate={!reviewMode ? () => openPrivate(s.kind === "embedded" ? "in" : "out") : undefined}
      />
      <section className="cat-panel cat-ledger">
        <div role="tablist" aria-label="钱包记录" className="cat-wallet-tabs" ref={tabs}>
          {walletTabs.map((label, index) => (
            <button
              key={label}
              role="tab"
              id={`wallet-tab-${index}`}
              aria-controls="wallet-panel"
              aria-selected={tab === label}
              tabIndex={tab === label ? 0 : -1}
              onClick={() => select(label)}
              onKeyDown={(event) => {
                const count = walletTabs.length;
                const next = event.key === "ArrowRight" ? (index + 1) % count
                  : event.key === "ArrowLeft" ? (index + count - 1) % count
                  : event.key === "Home" ? 0 : event.key === "End" ? count - 1 : -1;
                if (next < 0) return;
                event.preventDefault();
                select(walletTabs[next]!);
                tabs.current?.querySelector<HTMLButtonElement>(`#wallet-tab-${next}`)?.focus();
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <div role="tabpanel" id="wallet-panel" aria-labelledby={`wallet-tab-${walletTabs.indexOf(tab)}`} key={tab}>
      {tab === "发行" && <>
        <a className="cat-resume" href="#/issue">去发币 <Icon name="arrow-right" size={14} /></a>
        <MyLaunches account={s.account} activities={activities} />
      </>}
      {tab === "持仓" && <div>
        <div className="cat-line">
          <h2>代币余额</h2>
          {!reviewMode && <a className="cat-trade-asset" href="#/">去交易 <Icon name="arrow-right" size={14} /></a>}
          <button
            disabled={signing || adding}
            onClick={() => {
              warn("");
              show("import");
            }}
          >
            <Icon name="plus" />
            添加代币
          </button>
        </div>
        <p>按当前持仓的卖出报价估值。盈亏仅统计当前钱包已保留记录中可核对的成交，不含网络费。</p>
        {holdings.map((t) => {
          const asset = assets[t];
          const rows = activities.filter((a) => a.token.toLowerCase() === t.toLowerCase());
          const traded = rows.some((a) => a.status === "confirmed" && a.action !== "transfer");
          const tradeable =
            traded || (!!asset && asset.balance > 0n && asset.value != null && !defaults.includes(t));
          const history = asset && position(rows, asset.balance);
          const hasTrade = rows.some(
            (a) => a.status === "confirmed" && (a.action === "buy" || a.action === "sell"),
          );
          return (
            <div key={t} className="cat-holding">
              <div
                className={
                  "cat-line cat-asset-row" + (tradeable || asset?.balance ? " cat-position-row" : "")
                }
              >
                <div>
                  <b dir="auto">{asset?.symbol || "BEP-20"}</b>
                  <a href={"https://bscscan.com/token/" + t} target="_blank" rel="noreferrer" title={t}>
                    <small>{short(t)}</small>
                    <Icon name="external-link" size={12} />
                  </a>
                </div>
                <span>
                  {asset ? balance(asset) : asset === null ? "读取失败" : "…"}
                  {asset && asset.balance > 0n && (
                    <small>
                      {asset.value === undefined
                        ? "估值中…"
                        : asset.value === null
                          ? "暂无报价"
                          : "≈ " + displayBNB(asset.value) + " BNB"}
                    </small>
                  )}
                </span>
                {tradeable && (
                  <a className="cat-trade-asset" href={"#/bsc/" + t + (asset?.balance ? "/sell" : "")}>
                    {reviewMode ? "报价" : asset?.balance ? "卖出" : "交易"}
                  </a>
                )}
                <button
                  disabled={reviewMode || adding || signing || !asset?.balance}
                  onClick={() => show(asset!)}
                >
                  转出
                </button>
              </div>
              {asset && history ? (
                <div className="cat-position" aria-label="持仓盈亏（BNB）">
                  {asset.balance > 0n && (
                    <>
                      <div>
                        <small>持仓成本</small>
                        <b>{displayBNB(history.cost)}</b>
                      </div>
                      <Profit
                        label="浮动盈亏"
                        value={asset.value == null ? null : asset.value - history.cost}
                      />
                    </>
                  )}
                  <Profit label="已实现盈亏" value={history.realized} />
                  <small>BNB</small>
                </div>
              ) : (
                asset &&
                (asset.balance > 0n || hasTrade) &&
                t !== defaults[1] && <small className="cat-unknown">{costMessage(rows)}</small>
              )}
            </div>
          );
        })}
      </div>}
      {(tab === "活动" || tab === "授权") && (
        <ActivityList key={filter} rows={activities} s={s} filter={filter} setFilter={setFilter} unresolved={unresolved} />
      )}
        </div>
      </section>
    </>
  );
}

export function WalletSummary({
  active,
  children,
  back,
}: {
  active: boolean;
  children: ReactNode;
  back?: { href: string; label: string };
}) {
  const { session, member, message } = useTradingAccount();
  const members = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = members.current;
    if (!dialog || !active || !member) return;
    const mobile = window.matchMedia("(max-width: 820px)");
    function layout() {
      dialog!.close();
      if (!mobile.matches) dialog!.show();
    }
    layout();
    mobile.addEventListener("change", layout);
    return () => {
      mobile.removeEventListener("change", layout);
      dialog.close();
    };
  }, [active, member]);
  return (
    <div hidden={!active} className="cat-wallets cat-assets">
      {back && (
        <a className="cat-resume" href={back.href}>
          <Icon name="arrow-left" />
          <bdi>{back.label}</bdi>
        </a>
      )}
      <div className="cat-line">
        <h1>我的资产</h1>
        {member && (
          <button className="cat-manage-wallets" aria-haspopup="dialog" onClick={() => members.current?.showModal()}>
            <Icon name="wallet" /> 管理钱包
          </button>
        )}
      </div>
      <div className={member ? "cat-asset-grid" : "cat-single-wallet"}>
        <div>
          {active && session ? (
            <Holdings key={session.account + session.kind} s={session} />
          ) : (
            !session && (
              <section className="cat-panel cat-vault cat-welcome">
                <img className="cat-vault-mark" src="/brand/cat-logo.png" alt="" width="84" height="84" />
                <h2>{member ? "选择交易钱包" : "管理你的 BSC 资产"}</h2>
                <p>
                  {member
                    ? "从账户中选择一个钱包，或创建新钱包。"
                    : reviewMode
                      ? "点击右上角「登录」，即可查看余额、管理钱包。"
                      : "点击右上角「登录」，即可查看余额、收款和转账。"}
                </p>
              </section>
            )
          )}
          {message && <p role="alert">{message}</p>}
        </div>
        {children && (
          <dialog ref={members} className="cat-panel cat-members" aria-label="管理钱包" onClick={(event) => {
            if (event.target !== event.currentTarget || !event.currentTarget.matches(":modal")) return;
            const bounds = event.currentTarget.getBoundingClientRect();
            if (event.clientX < bounds.left || event.clientY < bounds.top) event.currentTarget.close();
          }}>
            <button aria-label="关闭钱包管理" className="cat-manage-wallets" onClick={() => members.current?.close()}>
              <Icon name="x" />
            </button>
            {children}
          </dialog>
        )}
      </div>
    </div>
  );
}
