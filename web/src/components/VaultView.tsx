"use client";
import { OrderResult } from "./OrderResult";
import { BackupPanel, type BackupMode } from "./BackupPanel";
import React, { useEffect, useState } from "react";
import { ethers } from "ethers";
import { DICT, Lang } from "@/lib/i18n";
import {
  HealthInfo,
  LocalReceipt,
  StealthPosition,
  TokenItem,
  ZEROXFOUR_ROUTER_ABI,
  ZkIdentityPass,
  createRandomZkPass,
  deriveZkPassFromSignature,
  fmtCompactNum,
  friendlyError,
  shortAddr,
} from "@/lib/api";

import { Coin, Bnb, Copy, KV, Icon } from "./UI";
import { ERC20_ABI } from "@/lib/api";
import { getOrderTasks, StatusMap, orderStatus } from "@/lib/lifecycle";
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
  onLookup: () => void;
  onOrder: (receipt: LocalReceipt) => void;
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
  onLookup,
  onOrder,
  onSelectToken,
  onRefresh,
  notify,
}: Props) {
  const t = DICT[lang];
  const [resultId, showResult] = useState("");
  const settled = receipts.find((r) => r.commitId === resultId);
  const [refundReview, reviewRefund] = useState<RefundReview>();
  const [busy, setBusy] = useState(false);
  const [balances, setBalances] = useState<Record<string, bigint>>({});
  const [tab, setTab] = useState(0);
  const section = showOrders ? 1 : tab;
  function setSection(value: number) {
    if (value === 2) return showCreated();
    if (value !== 1) setTab(value);
    if ((value === 1) !== showOrders) onOrders(value === 1);
  }
  const [bnb, setBnb] = useState<bigint | null>(null);

  useEffect(() => {
    if (!health) return;
    let cancelled = false;
    async function loadOnChain() {
      const provider = new ethers.JsonRpcProvider(health!.rpcUrl, undefined, {
        cacheTimeout: -1,
      });
      const router = new ethers.Contract(
        health!.addresses.router,
        ZEROXFOUR_ROUTER_ABI,
        provider,
      );

      const balMap: Record<string, bigint> = {};
      await Promise.all(
        stealthPositions.map(async (p) => {
          try {
            const b = await router.stealthBalances(
              p.tokenAddress,
              p.stealthAddress,
            );
            balMap[p.id] = BigInt(b);
          } catch {
            balMap[p.id] = 0n;
          }
        }),
      );

      await Promise.all(
        tokens.map(async (tk) => {
          try {
            balMap[tk.address] = await new ethers.Contract(
              tk.address,
              ERC20_ABI,
              provider,
            ).balanceOf(walletAddr);
          } catch {}
        }),
      );
      const funds = await provider.getBalance(walletAddr).catch(() => null);
      if (!cancelled) setBnb(funds);
      if (!cancelled) setBalances(balMap);
    }
    loadOnChain().catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [health, stealthPositions, tokens, walletAddr]);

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
  const orders = getOrderTasks(receipts, tokens, commitStatuses, blockTs).map(
    (task) => task.receipt,
  );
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

  const list = tokens.filter((a) => balances[a.address] > 0n);
  const positions = stealthPositions.filter((p) => balances[p.id] > 0n);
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
              l("Orders", "订单") + " · " + orders.length,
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
            <>
              {list.map((a) => (
                <div key={a.address} className="between section">
                  <Coin token={a} />
                  <button
                    className="gray"
                    onClick={() => onSelectToken(a.address)}
                  >
                    {fmtCompactNum(ethers.formatEther(balances[a.address]), 6)}{" "}
                    ↗
                  </button>
                </div>
              ))}
              {section === 0 &&
                positions.map((pos) => (
                  <div key={pos.id} className="between section">
                    <div>
                      {pos.tokenSymbol} · {l("One-time", "一次性")}
                      <br />
                      <small>{shortAddr(pos.stealthAddress)}</small>
                    </div>
                    <button
                      className="gray"
                      onClick={() => onSelectToken(pos.tokenAddress)}
                    >
                      {fmtCompactNum(ethers.formatEther(balances[pos.id]), 6)} ↗
                    </button>
                  </div>
                ))}
              {!list.length && !positions.length && (
                <p>{l("No tokens here yet", "暂无代币")}</p>
              )}
            </>
          ) : (
            <>
              {(section === 1 ? orders : receipts).map((r) => {
                const a = tokens.find(
                  (tk) =>
                    tk.address.toLowerCase() === r.tokenAddress.toLowerCase(),
                );
                const status = commitStatuses[r.commitId];
                const state = orderStatus(status, a?.privacy, blockTs);
                return (
                  <div className="note section" key={r.commitId}>
                    <div className="between">
                      {a ? <Coin token={a} /> : r.tokenSymbol}
                      {state === "declined" || state === "reverted" ? (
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
                        <button
                          className="gray"
                          onClick={() => showResult(r.commitId)}
                        >
                          {l("Verify result", "核对明细")}{" "}
                          <Icon name="shield-check" />
                        </button>
                      ) : (
                        a && (
                          <button
                            className={state === "reveal" ? "primary" : "gray"}
                            onClick={() =>
                              status === 1
                                ? onOrder(r)
                                : onSelectToken(a.address)
                            }
                          >
                            {state === "reveal"
                              ? l("Reveal", "揭晓")
                              : l("View", "查看")}{" "}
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
                          penaltyBps != null &&
                          reviewRefund({ receipt: r, fee: penaltyBps })
                        }
                      >
                        {l("Request refund", "申请退款")}
                      </button>
                    )}
                  </div>
                );
              })}
              {section === 1 &&
                receipts.some((r) => commitStatuses[r.commitId] === 0) && (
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
              {checking && <p>{l("Checking orders…", "正在核对订单…")}</p>}
              {!failed &&
                !checking &&
                !(section === 1 ? orders : receipts).length && (
                  <div className="note section">
                    <strong>
                      {section === 1 && receipts.length
                        ? l("No pending orders saved here", "本浏览器没有待处理的订单")
                        : l("No orders saved in this browser", "本浏览器暂无已保存的订单")}
                    </strong>
                    <p>
                      {l(
                        "Missing an order from another device? Restore your latest encrypted backup to reveal it, or use the original deposit hash to check its status and request a refund after expiry.",
                        "另一台设备的订单没显示？恢复最新加密备份才能揭晓；也可用原押金交易哈希核对状态，逾期后申请退款。",
                      )}
                    </p>
                    <div className="stack">
                      {health && zkPass && (
                        <button
                          className="wide primary"
                          onClick={() => onBackup("load")}
                        >
                          {l("Restore an encrypted backup", "恢复加密备份")}
                        </button>
                      )}
                      <button className="wide gray" onClick={onLookup}>
                        {l("Look up a deposit by hash", "用交易哈希查询押金")}
                      </button>
                    </div>
                  </div>
                )}
            </>
          )}
        </div>
        <div className="stack">
          <div className="panel">
            <small>{l("Available balance", "可用余额")}</small>
            <h2>
              <Bnb>
                {bnb == null ? "—" : fmtCompactNum(ethers.formatEther(bnb), 6)}
              </Bnb>
            </h2>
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
