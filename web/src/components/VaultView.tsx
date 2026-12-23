"use client";
import { OrderResult } from "./OrderResult";
import { BackupPanel, type BackupMode } from "./BackupPanel";
import React, { useState } from "react";
import { ethers } from "ethers";
import { DICT, Lang } from "@/lib/i18n";
import {
  HealthInfo,
  LocalReceipt,
  StealthPosition,
  TokenItem,
  ZkIdentityPass,
  createRandomZkPass,
  deriveZkPassFromSignature,
  fmtCompactNum,
  friendlyError,
  shortAddr,
} from "@/lib/api";

import { Coin, Bnb, Copy, KV, Icon } from "./UI";
import {
  fundsReading,
  positionReading,
  tokenReading,
  type BalanceReading,
} from "@/lib/portfolio";
import { usePortfolio } from "@/lib/usePortfolio";
import { orderStatus, type OrderStatus, type StatusMap } from "@/lib/lifecycle";
import {
  buildOrderQueue,
  filterOrderQueue,
  QUEUE_PHASES,
  type QueueFilter,
} from "@/lib/orderQueue";
import { OrderInfo, orderLabel } from "./OrderInfo";
import type { DeviceVault } from "@/lib/deviceVault";
import { RefundDialog, type RefundReview } from "./RefundDialog";
interface Props {
  commitStatuses: StatusMap;
  penaltyBps?: bigint;
  liveNowTs: number;
  wallOffset: number;
  showOrders: boolean;
  showCreated: () => void;
  onOrders: (open: boolean) => void;
  vault: DeviceVault;
  lock: () => void;
  walletAddr: string;
  lang: Lang;
  health: HealthInfo | null;
  blockTs: number;
  tokens: TokenItem[];
  zkPass: ZkIdentityPass | null;
  receipts: LocalReceipt[];
  stealthPositions: StealthPosition[];
  getSigner: () => Promise<ethers.Signer>;

  onBackup: (mode: BackupMode) => void;
  onOrder: (receipt: LocalReceipt) => void;
  onLookup: () => void;
  onSelectToken: (addr: string) => void;
  onRefresh: () => Promise<void>;
  notify: (msg: string, tone?: "ok" | "err") => void;
}

export function VaultView({
  commitStatuses,
  penaltyBps,
  liveNowTs,
  wallOffset,
  showOrders,
  showCreated,
  onOrders,
  vault,
  lock,
  walletAddr,
  lang,
  health,
  blockTs,
  tokens,
  zkPass,
  receipts,
  stealthPositions,
  getSigner,

  onBackup,
  onOrder,
  onLookup,
  onSelectToken,
  onRefresh,
  notify,
}: Props) {
  const t = DICT[lang];
  const [resultId, showResult] = useState("");
  const settled = receipts.find((r) => r.commitId === resultId);
  const [refundReview, reviewRefund] = useState<RefundReview>();
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState(0);
  const [queueFilter, setQueueFilter] = useState<QueueFilter>("all");
  const section = showOrders ? 1 : tab;
  function setSection(value: number) {
    if (value === 2) return showCreated();
    if (value !== 1) setTab(value);
    if ((value === 1) !== showOrders) onOrders(value === 1);
  }
  // Reads every balance in one scope-pinned pass. Failures stay unknown
  // instead of becoming zero, and a stale account/chain reply is dropped.
  const holdings = usePortfolio(health, walletAddr, tokens, stealthPositions);
  const funds = fundsReading(holdings);
  const loadingBalances =
    holdings.status === "loading" || holdings.status === "idle";
  const balanceProblem =
    holdings.status === "partial" || holdings.status === "unavailable";

  async function handleDerivePass() {
    setBusy(true);
    try {
      const signer = await getSigner();
      const pass = await deriveZkPassFromSignature(signer);
      await vault.setIdentity(pass);
      notify(t.toastZkDerived, "ok");
    } catch (err: any) {
      notify(friendlyError(err, lang === "zh"), "err");
    } finally {
      setBusy(false);
    }
  }

  async function handleRandomPass() {
    setBusy(true);
    try {
      const pass = await createRandomZkPass();
      await vault.setIdentity(pass);
      notify(t.toastZkGenerated, "ok");
    } catch (err: any) {
      notify(friendlyError(err, lang === "zh"), "err");
    } finally {
      setBusy(false);
    }
  }

  const copyText = (val: string) => {
    navigator.clipboard?.writeText(val);
    notify(t.copied, "ok");
  };

  const zh = lang === "zh",
    l = (a: string, b: string) => (zh ? b : a);
  const queue = buildOrderQueue(receipts, tokens, commitStatuses, blockTs);
  const filteredQueue = filterOrderQueue(queue, queueFilter);
  const checking = receipts.some(
    (r) => commitStatuses[r.commitId] === undefined,
  );
  const failed = receipts.some(
    (r) =>
      commitStatuses[r.commitId] === -1 ||
      (commitStatuses[r.commitId] === 1 &&
        !tokens.some(
          (t) =>
            t.address.toLowerCase() === r.tokenAddress.toLowerCase() &&
            t.privacy,
        )),
  );

  // A confirmed zero stays hidden. Unknown balances are listed as unreadable
  // so a failed read can never look like an empty portfolio.
  const list = tokens.flatMap((a) => {
    const reading = tokenReading(holdings, a.address);
    if (reading.state === "known" && reading.value === 0n) return [];
    return [{ token: a, reading }];
  });
  const positions = stealthPositions.flatMap((p) => {
    const reading = positionReading(holdings, p.id);
    if (reading.state === "known" && reading.value === 0n) return [];
    return [{ position: p, reading }];
  });
  const balanceText = (reading: BalanceReading) =>
    reading.state === "known"
      ? fmtCompactNum(ethers.formatEther(reading.value), 6)
      : reading.state === "loading"
        ? "…"
        : "—";
  const renderReceipt = (
    r: LocalReceipt,
    state: OrderStatus,
    knownToken?: TokenItem,
    unverified = false,
  ) => {
    const a =
      knownToken ??
      tokens.find(
        (tk) => tk.address.toLowerCase() === r.tokenAddress.toLowerCase(),
      );
    const status = commitStatuses[r.commitId];
    return (
      <div className="note section" key={r.commitId}>
        <div className="between">
          {a ? <Coin token={a} /> : r.tokenSymbol}
          {unverified ? (
            <small>{l("Amount unverified", "金额待核对")}</small>
          ) : state === "declined" || state === "reverted" ? (
            <small>{l("No fill", "未成交")}</small>
          ) : (
            <Bnb>{r.bucketBnb}</Bnb>
          )}
        </div>
        <KV label={l("Private budget", "个人预算")}>
          <Bnb>{r.actualSpendBnb}</Bnb>
        </KV>
        {r.commitId !== r.commitHash && (
          <KV label={l("Order", "订单")}>
            <Copy value={r.commitId} />
          </KV>
        )}
        {r.depositTx && (
          <KV label={l("Deposit transaction", "押金交易")}>
            <Copy value={r.depositTx} />
          </KV>
        )}
        <OrderInfo
          state={state}
          receipt={r}
          privacy={a?.privacy ?? null}
          penaltyBps={penaltyBps}
          now={liveNowTs}
          wallOffset={wallOffset}
          zh={zh}
        />
        <div className="between">
          <small>{orderLabel(state, zh)}</small>
          {state === "revealed" || state === "refunded" ? (
            <button className="gray" onClick={() => showResult(r.commitId)}>
              {l("Verify result", "核对明细")}{" "}
              <Icon name="shield-check" />
            </button>
          ) : (
            a && (
              <button
                className={state === "reveal" ? "primary" : "gray"}
                onClick={() =>
                  status === 1 ? onOrder(r) : onSelectToken(a.address)
                }
              >
                {state === "reveal" ? l("Reveal", "揭晓") : l("View", "查看")}{" "}
                ↗
              </button>
            )
          )}
        </div>
        {state === "refund" && (
          <button
            className="wide primary"
            disabled={busy || penaltyBps == null}
            onClick={() =>
              penaltyBps != null && reviewRefund({ receipt: r, fee: penaltyBps })
            }
          >
            {l("Request refund", "申请退款")}
          </button>
        )}
      </div>
    );
  };
  return (
    <div className="create">
      {health && settled && vault && (
        <OrderResult
          key={settled.commitId}
          receipt={settled}
          health={health}
          zh={zh}
          close={() => showResult("")}
        />
      )}
      {refundReview && health && vault && (
        <RefundDialog
          review={refundReview}
          health={health}
          vault={vault}
          getSigner={getSigner}
          onRefresh={onRefresh}
          zh={zh}
          close={() => reviewRefund(undefined)}
        />
      )}
      <div className="between">
        <h1>{l("Portfolio", "资产")}</h1>
        <Copy value={walletAddr} />
      </div>
      <div className="grid section">
        <div className="panel">
          <div className="tabs">
            {[
              l("Positions", "持仓"),
              l("Orders", "订单") + " · " + queue.items.length,
              l("Created", "我发起的"),
              l("History", "历史"),
            ].map((v, i) => (
              <button
                key={i}
                className={section === i ? "selected" : ""}
                onClick={() => setSection(i)}
              >
                {v}
              </button>
            ))}
          </div>
          {section === 0 ? (
            loadingBalances ? (
              <p role="status">{l("Loading balances…", "正在读取余额…")}</p>
            ) : (
              <>
                {balanceProblem && (
                  <div className="notice section" role="alert">
                    <p>
                      {holdings.status === "unavailable"
                        ? l(
                            "Wallet and token balances could not be read from the network. Nothing here means the balance is zero.",
                            "暂时无法从网络读取钱包和代币余额。这里未显示并不代表余额为零。",
                          )
                        : l(
                            "Some balances could not be read. Amounts already read are shown below; retry before relying on the missing ones.",
                            "部分余额读取失败。已读取的金额仍显示在下方；在依赖未确认金额前请先重试。",
                          )}
                    </p>
                    <button className="mini gray" onClick={holdings.reload}>
                      <Icon name="refresh-cw" />{" "}
                      {l("Retry balances", "重试读取余额")}
                    </button>
                  </div>
                )}
                {list.map(({ token: a, reading }) => (
                  <div key={a.address} className="between section">
                    <div>
                      <Coin token={a} />
                      {reading.state === "unknown" && (
                        <small>
                          {" "}
                          · {l("balance unreadable", "余额未确认")}
                        </small>
                      )}
                    </div>
                    <button
                      className="gray"
                      onClick={() => onSelectToken(a.address)}
                      title={
                        reading.state === "unknown"
                          ? l("Balance unreadable", "余额未确认")
                          : undefined
                      }
                    >
                      {balanceText(reading)} ↗
                    </button>
                  </div>
                ))}
                {positions.map(({ position: pos, reading }) => (
                  <div key={pos.id} className="between section">
                    <div>
                      {pos.tokenSymbol} · {l("One-time", "一次性")}
                      <br />
                      <small>
                        {shortAddr(pos.stealthAddress)}
                        {reading.state === "unknown" &&
                          " · " + l("balance unreadable", "余额未确认")}
                      </small>
                    </div>
                    <button
                      className="gray"
                      onClick={() => onSelectToken(pos.tokenAddress)}
                      title={
                        reading.state === "unknown"
                          ? l("Balance unreadable", "余额未确认")
                          : undefined
                      }
                    >
                      {balanceText(reading)} ↗
                    </button>
                  </div>
                ))}
                {holdings.status === "ready" &&
                  !list.length &&
                  !positions.length && (
                    <p>{l("No tokens here yet", "暂无代币")}</p>
                  )}
              </>
            )
          ) : section === 1 ? (
            queue.items.length === 0 ? (
              <div className="empty queue-empty">
                <h3>
                  {l(
                    "No pending deposits in this vault",
                    "此保险库暂无待处理押金",
                  )}
                </h3>
                <p>
                  {l(
                    "This list only covers receipts saved in this encrypted browser vault for this wallet and deployment. Deposits made in another browser or wallet, or before clearing site data, are not shown here.",
                    "此列表仅涵盖保存在此加密浏览器保险库中、属于当前钱包和部署的凭证。在其他浏览器或钱包中、或清除站点数据前的认购不会显示在这里。",
                  )}
                </p>
                <div className="row queue-empty-actions">
                  <button className="gray" onClick={() => onBackup("load")}>
                    {l("Restore backup", "恢复备份")}
                  </button>
                  <button className="gray" onClick={onLookup}>
                    {l("Find an order", "查询订单")}
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className="order-queue">
                  <div className="between">
                    <h3>{l("Pending deposits", "待处理押金")}</h3>
                    <small>{l("Local vault only", "仅本机保险库")}</small>
                  </div>
                  <p className="notice queue-coverage">
                    {l(
                      "Only orders saved here for this wallet and deployment are shown. Confirmed deposits are locked. Refunds depend on execution and late fees.",
                      "仅统计本机保险库中当前钱包和部署的订单。已确认押金仍在锁定，实际退款取决于成交情况和逾期费。",
                    )}
                  </p>
                  <div className="queue-total">
                    <span>
                      {l("Confirmed pending", "已确认待处理")}{" "}
                      <b>{queue.totals.confirmedCount}</b>
                    </span>
                    <strong>
                      {queue.totals.amount === null
                        ? "—"
                        : `${queue.totals.amount} tBNB`}
                    </strong>
                    {queue.totals.unknownCount > 0 && (
                      <small>
                        {l(
                          `${queue.totals.unknownCount} needs on-chain check · not included`,
                          `${queue.totals.unknownCount} 笔待链上核对 · 未计入`,
                        )}
                      </small>
                    )}
                  </div>
                  <div
                    className="queue-filters"
                    role="group"
                    aria-label={l("Pending deposit filters", "待处理押金筛选")}
                  >
                    {(["all", ...QUEUE_PHASES] as QueueFilter[]).map(
                      (filter) => {
                        const phase = filter === "all" ? null : filter;
                        const count =
                          phase === null
                            ? queue.items.length
                            : queue.phases[phase].count;
                        const amount =
                          phase === null
                            ? queue.totals.amount
                            : queue.phases[phase].amount;
                        const label =
                          phase === null
                            ? l("All", "全部")
                            : phase === "reveal"
                              ? l("Reveal now", "立即揭晓")
                              : phase === "refund"
                                ? l("Refund now", "可退款")
                                : phase === "waiting"
                                  ? l("Waiting", "等待揭晓")
                                  : phase === "soldOut"
                                    ? l("Sold out", "已售罄")
                                    : l("Needs check", "待核对");
                        return (
                          <button
                            key={filter}
                            type="button"
                            aria-pressed={queueFilter === filter}
                            className={
                              "queue-filter" +
                              (queueFilter === filter ? " selected" : "")
                            }
                            onClick={() => setQueueFilter(filter)}
                          >
                            <span>
                              {label} <b>{count}</b>
                            </span>
                            <small>
                              {phase === "unknown"
                                ? l("Amount unavailable", "金额待核对")
                                : amount === null
                                  ? "—"
                                  : `${amount} tBNB`}
                            </small>
                          </button>
                        );
                      },
                    )}
                  </div>
                </div>
                {filteredQueue.length ? (
                  filteredQueue.map((item) =>
                    renderReceipt(
                      item.receipt,
                      item.state,
                      item.token,
                      item.phase === "unknown",
                    ),
                  )
                ) : (
                  <p>
                    {l(
                      "No deposits in this filter.",
                      "此筛选中没有押金。",
                    )}
                  </p>
                )}
                {receipts.some((r) => commitStatuses[r.commitId] === 0) && (
                  <p className="notice">
                    {l(
                      "Unconfirmed submissions are in History. Check your wallet before placing another order.",
                      "有未确认的认购记录，请在「历史」中查看并核对钱包，避免重复下单。",
                    )}
                  </p>
                )}
                {failed && (
                  <p className="notice">
                    {l(
                      "Some orders could not be verified. Retrying…",
                      "暂时无法核实部分订单，正在重试…",
                    )}
                  </p>
                )}
                {checking && (
                  <p>{l("Checking orders…", "正在核对订单…")}</p>
                )}
              </>
            )
          ) : (
            <>
              {receipts.map((r) => {
                const a = tokens.find(
                  (tk) =>
                    tk.address.toLowerCase() === r.tokenAddress.toLowerCase(),
                );
                const state = orderStatus(
                  commitStatuses[r.commitId],
                  a?.privacy,
                  blockTs,
                );
                return renderReceipt(r, state, a);
              })}
              {failed && (
                <p className="notice">
                  {l(
                    "Some orders could not be verified. Retrying…",
                    "暂时无法核实部分订单，正在重试…",
                  )}
                </p>
              )}
              {checking && <p>{l("Checking orders…", "正在核对订单…")}</p>}
              {!failed && !checking && !receipts.length && (
                <p>{l("No orders", "暂无订单")}</p>
              )}
            </>
          )}
        </div>
        <div className="stack">
          <div className="panel">
            <small>{l("Available balance", "可用余额")}</small>
            <h2>
              <Bnb>
                {funds.state === "known"
                  ? fmtCompactNum(ethers.formatEther(funds.value), 6)
                  : funds.state === "loading"
                    ? "…"
                    : "—"}
              </Bnb>
            </h2>
            {funds.state === "unknown" && (
              <small role="status">
                {l("Balance unreadable", "余额未确认")}
              </small>
            )}
            {balanceProblem && (
              <button
                className="wide mini gray"
                onClick={holdings.reload}
                aria-label={l("Retry balances", "重试读取余额")}
              >
                <Icon name="refresh-cw" /> {l("Retry balances", "重试读取余额")}
              </button>
            )}
            <button className="wide gray" onClick={() => setSection(1)}>
              {l("Review orders", "查看订单")}
            </button>
          </div>
          <section className="panel">
            <div className="between">
              <h3>{l("Browser identity", "浏览器身份")}</h3>
              <button className="mini gray" onClick={lock}>
                <Icon name="shield-check" />
                {l("Lock", "锁定")}
              </button>
            </div>
            <p>
              {l(
                "Share only your public commitment. Your vault locks on refresh or after 15 minutes idle.",
                "只分享公开承诺值。保险库在刷新或闲置 15 分钟后锁定。",
              )}
            </p>
            {zkPass && <Copy value={zkPass.commitmentDec} />}
            {health && zkPass && <BackupPanel l={l} open={onBackup} />}
            <details className="section">
              <summary>{l("Replace identity", "更换身份")}</summary>
              <p>
                {l(
                  "Back up first. Pending proofs may no longer work.",
                  "请先备份。更换可能影响待揭晓的证明。",
                )}
              </p>
              <button disabled={busy} onClick={handleDerivePass}>
                {l("Derive from signature", "签名派生")}
              </button>
              <button disabled={busy} onClick={handleRandomPass}>
                {l("Random identity", "随机身份")}
              </button>
            </details>
          </section>
        </div>
      </div>
    </div>
  );
}
