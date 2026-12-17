"use client";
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
  upsertReceipt,
} from "@/lib/api";

import { Coin, Bnb, Copy, KV, Icon, Badge } from "./UI";
import { ERC20_ABI } from "@/lib/api";
import { getOrderTasks, StatusMap, orderStatus } from "@/lib/lifecycle";
import { OrderInfo, orderLabel } from "./OrderInfo";
interface Props {
  commitStatuses: StatusMap;
  penaltyBps?: bigint;
  liveNowTs: number;
  wallOffset: number;
  showOrders: boolean;
  onOrders: (open: boolean) => void;
  onVaultUpdated: () => void;
  walletAddr: string;
  lang: Lang;
  health: HealthInfo | null;
  blockTs: number;
  tokens: TokenItem[];
  zkPass: ZkIdentityPass | null;
  receipts: LocalReceipt[];
  stealthPositions: StealthPosition[];
  getSigner: () => Promise<ethers.Signer>;
  onZkPassChange: (p: ZkIdentityPass) => void;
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
  onOrders,
  onVaultUpdated,
  walletAddr,
  lang,
  health,
  blockTs,
  tokens,
  zkPass,
  receipts,
  stealthPositions,
  getSigner,
  onZkPassChange,
  onSelectToken,
  onRefresh,
  notify,
}: Props) {
  const t = DICT[lang];
  const [busy, setBusy] = useState(false);
  const [balances, setBalances] = useState<Record<string, bigint>>({});
  const [tab, setTab] = useState(0);
  const section = showOrders ? 1 : tab;
  function setSection(value: number) {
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
      onZkPassChange(pass);
      notify(t.toastZkDerived, "ok");
    } catch (err: any) {
      notify(friendlyError(err), "err");
    } finally {
      setBusy(false);
    }
  }

  async function handleRandomPass() {
    setBusy(true);
    try {
      const pass = await createRandomZkPass();
      onZkPassChange(pass);
      notify(t.toastZkGenerated, "ok");
    } catch (err: any) {
      notify(friendlyError(err), "err");
    } finally {
      setBusy(false);
    }
  }

  function handleExportBackup() {
    const payload = {
      protocol: "0xFour Local Privacy Vault Backup",
      warning:
        "KEEP PRIVATE — contains ZK identity secret and one-time stealth private keys.",
      zkPass,
      receipts,
      stealthPositions,
      exportedAt: new Date().toISOString(),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `0xFour-privacy-vault-backup.json`;
    a.click();
    URL.revokeObjectURL(url);
    notify(t.toastVaultExported, "ok");
  }

  async function handleClaimRefund(rec: LocalReceipt) {
    if (!health) return;
    setBusy(true);
    try {
      const signer = await getSigner();
      const router = new ethers.Contract(
        health.addresses.router,
        ZEROXFOUR_ROUTER_ABI,
        signer,
      );
      const tx = await router.refundExpiredCommitment(rec.commitId);
      await tx.wait();
      upsertReceipt({ ...rec, refunded: true });
      onVaultUpdated();
      notify(t.toastRefunded, "ok");
      await onRefresh();
    } catch (err: any) {
      notify(friendlyError(err), "err");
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

  const list = tokens.filter((a) =>
    section === 2
      ? a.creator.toLowerCase() === walletAddr.toLowerCase()
      : balances[a.address] > 0n,
  );
  const positions = stealthPositions.filter((p) => balances[p.id] > 0n);
  return (
    <div className="create">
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
          {section === 0 || section === 2 ? (
            <>
              {list.map((a) => (
                <div key={a.address} className="between section">
                  <Coin token={a} />
                  <button
                    className="gray"
                    onClick={() => onSelectToken(a.address)}
                  >
                    {section === 2 ? (
                      <Badge token={a} zh={zh} />
                    ) : (
                      fmtCompactNum(ethers.formatEther(balances[a.address]), 6)
                    )}{" "}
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
              {!list.length && (!positions.length || section === 2) && (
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
                      <Bnb>{r.bucketBnb}</Bnb>
                    </div>
                    <KV label={l("Order", "订单")}>
                      <Copy value={r.commitId} />
                    </KV>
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
                      {a && (
                        <button onClick={() => onSelectToken(a.address)}>
                          {state === "reveal"
                            ? l("Reveal", "揭晓")
                            : l("View", "查看")}{" "}
                          ↗
                        </button>
                      )}
                    </div>
                    {state === "refund" && (
                      <button
                        className="wide primary"
                        disabled={busy || penaltyBps == null}
                        onClick={() => handleClaimRefund(r)}
                      >
                        {l("Request refund", "申请退款")}
                      </button>
                    )}
                  </div>
                );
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
              {!failed &&
                !checking &&
                !(section === 1 ? orders : receipts).length && (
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
                {bnb == null ? "—" : fmtCompactNum(ethers.formatEther(bnb), 6)}
              </Bnb>
            </h2>
            <button className="wide gray" onClick={() => setSection(1)}>
              {l("Review orders", "查看订单")}
            </button>
          </div>
          <section className="panel">
            <h3>{l("Browser identity", "浏览器身份")}</h3>
            <p>
              {l(
                "Only share your public commitment. Identity and one-time keys are stored locally without encryption.",
                "只分享公开承诺值。身份与一次性密钥以明文存储在本机。",
              )}
            </p>
            {zkPass && <Copy value={zkPass.commitmentDec} />}
            <button
              className="wide gray"
              onClick={() => {
                if (
                  confirm(
                    l(
                      "Backup contains private keys. Keep it offline. Continue?",
                      "备份包含私钥，请离线保管。继续？",
                    ),
                  )
                )
                  handleExportBackup();
              }}
            >
              <Icon name="shield-check" />
              {l("Export backup", "导出备份")}
            </button>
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
