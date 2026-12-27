import React, { useEffect, useRef, useState } from "react";
import { formatEther, formatUnits, isAddress, type Address } from "viem";
import type { LocalHandle, RecoveryCode, SDK, TicketStatus } from "@0xfour/sdk";
import type { TradingClient } from "@0xfour/sdk/trading";
import {
  explorerAddr,
  explorerTx,
  fmtCompactNum,
  fmtPrice,
  shortAddr,
  type TokenDetailResponse,
} from "../lib/marketApi.js";
import { decryptVoucherFile, encryptVoucherFile, MAX_VOUCHER_FILE_BYTES } from "../lib/voucherCrypto.js";
import { PriceChart } from "./PriceChart.js";
import { ClaimPanel } from "./ClaimPanel.js";
import { TradePanel } from "./TradePanel.js";
import {
  Avatar,
  Badge,
  Bar,
  Bnb,
  Change,
  Copy,
  Countdown,
  Dialog,
  Icon,
  KV,
  Stat,
  group,
  pct,
  price,
  progress,
} from "./UI.js";

export function TokenRoom({
  detail,
  loading,
  sdk,
  trading,
  walletAddr,
  walletChainId,
  onConnect,
  notify,
  zh,
  theme,
  ts,
  chainId,
  onBack,
  onRefresh,
  favorite,
  onVerify,
}: {
  detail: TokenDetailResponse | null;
  loading: boolean;
  sdk: SDK;
  trading: TradingClient;
  walletAddr: Address | null;
  walletChainId?: number | null;
  onConnect: () => void;
  notify: (msg: string, tone?: "ok" | "err") => void;
  zh: boolean;
  theme: string;
  ts: number;
  chainId: number;
  onBack: () => void;
  onRefresh: () => void;
  favorite: React.ReactNode;
  onVerify?: () => void;
}) {
  const l = (en: string, cn: string) => (zh ? cn : en);

  // Connected wallet ticket status for this token
  const [myTicket, setMyTicket] = useState<TicketStatus | null>(null);

  // Interactive Join + Voucher Backup modal state + async cancellation epoch
  const pendingTicketRef = useRef<LocalHandle | null>(null);
  const opEpochRef = useRef(0);
  const opAbortRef = useRef<AbortController | null>(null);

  const [joinDialogOpen, setJoinDialogOpen] = useState(false);
  const [backupCode, setBackupCode] = useState("");
  const [backupMode, setBackupMode] = useState<"copy" | "file">("copy");
  const [copiedVoucher, setCopiedVoucher] = useState(false);
  const [pasteConfirm, setPasteConfirm] = useState("");
  const [encPass, setEncPass] = useState("");
  const [fileExported, setFileExported] = useState(false);
  const [fileVerifiedCode, setFileVerifiedCode] = useState("");
  const [joinBusy, setJoinBusy] = useState(false);
  const [joinStage, setJoinStage] = useState("");

  // Post-settlement / cancelled panel state (trade tab default once settled/graduated!)
  // Privacy claim is the product's core promise, so it is the default tab once settled.
  const [settledTab, setSettledTab] = useState<"trade" | "claim" | "refund">("claim");
  const [actionBusy, setActionBusy] = useState(false);
  const [refundAddrInput, setRefundAddrInput] = useState("");

  const tokenAddr = detail?.token.address;

  function cancelActiveJoinOp() {
    opEpochRef.current += 1;
    if (opAbortRef.current) {
      opAbortRef.current.abort();
      opAbortRef.current = null;
    }
  }

  function closeAndReleaseJoin() {
    cancelActiveJoinOp();
    if (pendingTicketRef.current) {
      sdk.release(pendingTicketRef.current);
      pendingTicketRef.current = null;
    }
    setJoinDialogOpen(false);
    setBackupCode("");
    setCopiedVoucher(false);
    setPasteConfirm("");
    setEncPass("");
    setFileExported(false);
    setFileVerifiedCode("");
    setJoinBusy(false);
    setJoinStage("");
  }

  // Strictly cancel in-flight ops & release opaque LocalHandle whenever wallet, chain, token, or sdk changes (or unmount)
  useEffect(() => {
    closeAndReleaseJoin();
    return () => {
      cancelActiveJoinOp();
      if (pendingTicketRef.current) {
        sdk.release(pendingTicketRef.current);
        pendingTicketRef.current = null;
      }
    };
  }, [walletAddr, walletChainId, tokenAddr, sdk]);

  // Query whether the connected wallet already holds a ticket in this launch
  useEffect(() => {
    let cancelled = false;
    if (!walletAddr || !tokenAddr) {
      setMyTicket(null);
      return;
    }
    sdk
      .tickets(walletAddr)
      .then((list) => {
        if (cancelled) return;
        const match = list.find((t) => t.token.toLowerCase() === tokenAddr.toLowerCase()) ?? null;
        setMyTicket(match);
      })
      .catch(() => {
        if (!cancelled) setMyTicket(null);
      });
    return () => {
      cancelled = true;
    };
  }, [sdk, walletAddr, tokenAddr, detail?.updatedAt]);

  if (loading && !detail) {
    return (
      <div className="panel" style={{ textAlign: "center", padding: 48 }}>
        <p>{l("Loading live on-chain token state...", "正在读取链上实时状态...")}</p>
      </div>
    );
  }

  if (!detail) {
    return (
      <div className="panel" style={{ textAlign: "center", padding: 48 }}>
        <h3>{l("Token not found", "未找到该代币")}</h3>
        <p>{l("Wait a few seconds for the 3-confirmation indexer or return to markets.", "若刚创建请等待约 3 个区块确认，或返回广场重试。")}</p>
        <div className="row" style={{ justifyContent: "center", marginTop: 12 }}>
          <button type="button" className="gray" onClick={onBack}>
            {l("Back to markets", "返回广场")}
          </button>
          <button type="button" className="primary" onClick={onRefresh}>
            {l("Refresh", "重新读取")}
          </button>
        </div>
      </div>
    );
  }

  const { token, candles, trades } = detail;
  const g = group(token);
  const px = price(token);
  const prog = progress(token);
  const links = token.metadata?.links;

  // Prefer chain-anchored block timestamp from indexer over potentially skewed browser clock
  const chainNow = detail.headTimestamp && detail.headTimestamp > 0 ? detail.headTimestamp : ts;

  const isWindowClosed =
    g === 0 &&
    (token.launch.status === "AwaitingSettlement" ||
      token.launch.status === "Settling" ||
      (token.launch.endTime > 0 && chainNow >= token.launch.endTime));

  // Exact contract timing (`ZeroXFourLaunchPool.sol:351-367, 496-502`):
  // - endTime <= t < deadline -> ALWAYS call finalize() (cancels cleanly when N < 3, settles when N >= 3)
  // - t >= deadline -> call cancelExpired()
  const isPastDeadline = token.launch.deadline > 0 && chainNow >= token.launch.deadline;
  const settlementFallbackAction: "finalize" | "cancelExpired" = isPastDeadline
    ? "cancelExpired"
    : "finalize";

  async function startPrepareJoin() {
    if (joinBusy) return;
    if (!walletAddr) {
      onConnect();
      return;
    }
    cancelActiveJoinOp();
    const epoch = opEpochRef.current;
    const ac = new AbortController();
    opAbortRef.current = ac;

    setJoinBusy(true);
    try {
      const prepared = await sdk.prepare(token.address, { signal: ac.signal });
      if (epoch !== opEpochRef.current || ac.signal.aborted) {
        sdk.release(prepared.ticket);
        return;
      }
      if (pendingTicketRef.current) {
        sdk.release(pendingTicketRef.current);
      }
      pendingTicketRef.current = prepared.ticket;
      setBackupCode(prepared.backup);
      setBackupMode("copy");
      setCopiedVoucher(false);
      setPasteConfirm("");
      setEncPass("");
      setFileExported(false);
      setFileVerifiedCode("");
      setJoinDialogOpen(true);
    } catch (err) {
      if (epoch !== opEpochRef.current || ac.signal.aborted) return;
      notify(err instanceof Error ? err.message : l("Could not prepare join ticket", "生成隐私认购券失败"), "err");
    } finally {
      if (epoch === opEpochRef.current) setJoinBusy(false);
    }
  }

  async function handleExportEncryptedVoucher() {
    if (joinBusy || !backupCode) return;
    if (encPass.length < 6) {
      notify(l("Passphrase must be at least 6 characters.", "请设置至少 6 位加密口令。"), "err");
      return;
    }
    try {
      const json = await encryptVoucherFile(backupCode, encPass, `${token.symbol}-${shortAddr(token.address)}`);
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `0xfour-${token.symbol.toLowerCase()}-voucher.0xfour.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setFileExported(true);
      notify(l("Encrypted file downloaded — now re-select it below to verify.", "加密文件已下载，请在下方重新选择该文件完成解密核验。"), "ok");
    } catch (err) {
      notify(err instanceof Error ? err.message : l("Encryption failed", "加密导出失败"), "err");
    }
  }

  async function handleVerifyEncryptedFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (joinBusy) {
      e.target.value = "";
      return;
    }
    if (file.size > MAX_VOUCHER_FILE_BYTES) {
      notify(l("Encrypted voucher file is too large (max 16 KB).", "加密领币券文件过大（最大 16 KB）。"), "err");
      e.target.value = "";
      return;
    }
    const verifyEpoch = opEpochRef.current;
    const passSnap = encPass;
    const codeSnap = backupCode;
    try {
      const text = await file.text();
      if (verifyEpoch !== opEpochRef.current) return;
      const decrypted = await decryptVoucherFile(text, passSnap);
      if (verifyEpoch !== opEpochRef.current) return;
      if (decrypted !== codeSnap) {
        throw new Error(l("Decrypted file does not match this launch voucher.", "文件解密内容与当前领币券不一致。"));
      }
      setFileVerifiedCode(decrypted);
      notify(l("Encrypted backup verified! You can now pay to join.", "加密凭证核验通过，现在可以确认支付认购。"), "ok");
    } catch (err) {
      if (verifyEpoch !== opEpochRef.current) return;
      setFileVerifiedCode("");
      notify(err instanceof Error ? err.message : l("Backup verification failed", "解密核验失败，请检查口令与文件"), "err");
    } finally {
      e.target.value = "";
    }
  }

  async function handleConfirmAndJoin() {
    if (joinBusy) return;
    const handle = pendingTicketRef.current;
    if (!handle) return;
    const saved = backupMode === "copy" ? pasteConfirm.trim() : fileVerifiedCode.trim();
    if (!saved || saved !== backupCode) {
      notify(l("Please complete backup verification before paying.", "请先完整核验已备份的领币券，再发起链上支付。"), "err");
      return;
    }
    cancelActiveJoinOp();
    const epoch = opEpochRef.current;
    const ac = new AbortController();
    opAbortRef.current = ac;

    setJoinBusy(true);
    try {
      setJoinStage(l("Verifying backup checksum...", "正在核对领币券备份..."));
      sdk.confirmBackup(handle, saved as RecoveryCode);
      setJoinStage(l("Please confirm the deposit transaction in your wallet...", "请在钱包中确认认购交易..."));
      const tx = await sdk.join(token.address, handle, {
        signal: ac.signal,
        onProgress: (st) => {
          if (epoch !== opEpochRef.current || ac.signal.aborted) return;
          if (st === "broadcast") setJoinStage(l("Deposit broadcast — waiting for confirmation...", "认购交易已广播，等待链上确认..."));
          if (st === "confirming") setJoinStage(l("Confirming on BSC Testnet...", "正在等待区块确认..."));
        },
      });
      if (epoch !== opEpochRef.current || ac.signal.aborted) {
        if (pendingTicketRef.current) {
          sdk.release(pendingTicketRef.current);
          pendingTicketRef.current = null;
        }
        return;
      }
      closeAndReleaseJoin();
      notify(
        l(
          `Joined $${token.symbol}! Tx ${shortAddr(tx.hash)}`,
          `🎉 隐私认购成功！交易 ${shortAddr(tx.hash)}`
        ),
        "ok"
      );
      onRefresh();
    } catch (err) {
      if (epoch !== opEpochRef.current || ac.signal.aborted) return;
      notify(err instanceof Error ? err.message : l("Join transaction failed", "认购交易失败"), "err");
    } finally {
      if (epoch === opEpochRef.current) {
        setJoinBusy(false);
        setJoinStage("");
      }
    }
  }

  async function handleKeeperFallback(action: "finalize" | "cancelExpired" | { refundFor: Address }) {
    if (actionBusy) return;
    if (!walletAddr) {
      onConnect();
      return;
    }
    const epoch = opEpochRef.current;
    setActionBusy(true);
    try {
      const tx = await sdk.act(token.address, action);
      if (epoch !== opEpochRef.current) return;
      notify(l(`Transaction confirmed: ${shortAddr(tx.hash)}`, `链上操作已确认：${shortAddr(tx.hash)}`), "ok");
      onRefresh();
    } catch (err) {
      if (epoch !== opEpochRef.current) return;
      notify(err instanceof Error ? err.message : l("Action failed", "操作失败"), "err");
    } finally {
      if (epoch === opEpochRef.current) setActionBusy(false);
    }
  }

  const backupVerified =
    backupMode === "copy"
      ? pasteConfirm.trim().length > 0 && pasteConfirm.trim() === backupCode
      : fileVerifiedCode.length > 0 && fileVerifiedCode === backupCode;

  const refundTarget =
    refundAddrInput.trim() && isAddress(refundAddrInput.trim())
      ? (refundAddrInput.trim() as Address)
      : walletAddr;

  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="between">
        <button type="button" className="gray" onClick={onBack}>
          <Icon name="arrow-left" />
          {l("Back to markets", "返回市场广场")}
        </button>
        <div className="row">
          <Copy value={token.address} />
          <a
            className="btn gray mini"
            href={explorerAddr(token.address, chainId)}
            target="_blank"
            rel="noreferrer"
          >
            BscScan <Icon name="external-link" size={12} />
          </a>
          <button type="button" className="gray mini" onClick={onRefresh}>
            {l("Refresh", "刷新")}
          </button>
        </div>
      </div>

      {/* Main 2-column Launchpad Terminal Grid */}
      <div className="room-grid">
        <div className="stack" style={{ gap: 16 }}>
          {/* Token Header + Metrics */}
          <div className="panel">
            <div className="between" style={{ flexWrap: "wrap", gap: 12 }}>
              <div className="row" style={{ gap: 14 }}>
                <Avatar token={token} size={56} chain />
                <div>
                  <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                    <h1 style={{ fontSize: 23 }}>${token.symbol}</h1>
                    <span className="muted" style={{ fontSize: 15 }}>{token.name}</span>
                    <Badge token={token} zh={zh} />
                    {favorite}
                  </div>
                  <div className="row" style={{ marginTop: 4, gap: 10, flexWrap: "wrap" }}>
                    <small>{l("Creator", "创建者")}: {shortAddr(token.creator)}</small>
                    {links?.website && (
                      <a className="small violet" href={links.website} target="_blank" rel="noreferrer">
                        Website
                      </a>
                    )}
                    {links?.twitter && (
                      <a className="small violet" href={links.twitter} target="_blank" rel="noreferrer">
                        X
                      </a>
                    )}
                    {links?.telegram && (
                      <a className="small violet" href={links.telegram} target="_blank" rel="noreferrer">
                        Telegram
                      </a>
                    )}
                  </div>
                </div>
              </div>

              <div style={{ textAlign: "right" }}>
                <small>{g === 0 ? l("Ticket price", "单票面额") : l("Last price", "最新成交价")}</small>
                <div className="value">
                  {g === 0 ? (
                    <Bnb>{token.launch.denominationBnb}</Bnb>
                  ) : px ? (
                    <span>
                      {fmtPrice(px)} BNB <Change value={token.change24h} />
                    </span>
                  ) : (
                    "—"
                  )}
                </div>
              </div>
            </div>

            {token.metadata?.description && (
              <p style={{ marginTop: 12 }}>{token.metadata.description}</p>
            )}

            <div className="room-stats">
              <Stat label={l("Participants", "参与票数")}>
                {token.launch.participantCount} / {token.launch.maxParticipants}
              </Stat>
              <Stat label={l("Budget cap", "结算上限")}>
                {token.launch.capBnb} BNB
              </Stat>
              <Stat label={l("Raised / Target", "已募 / 目标")}>
                {Number(token.totalRaised).toFixed(4)} / {token.raiseAmount} BNB
              </Stat>
              <Stat label={g === 0 ? l("Window close", "关窗倒计时") : l("Per-ticket tokens", "每票应得代币")}>
                {g === 0 ? (
                  <Countdown token={token} ts={chainNow} zh={zh} />
                ) : BigInt(token.launch.tokenPerTicketWei) > 0n ? (
                  fmtCompactNum(Number(formatUnits(BigInt(token.launch.tokenPerTicketWei), 18)), 2)
                ) : (
                  "—"
                )}
              </Stat>
            </div>

            <div style={{ marginTop: 12 }}>
              <div className="between">
                <small>
                  {g === 0
                    ? l("Fair launch quorum (min 3 tickets)", "成团进度（至少 3 票成团）")
                    : l("Bonding curve graduation progress", "内盘联合曲线毕业进度")}
                </small>
                <small>{pct(prog)}</small>
              </div>
              <Bar value={prog} />
            </div>
          </div>

          {/* Live PriceChart (TradingView Lightweight Charts) */}
          <div className="panel" style={{ padding: 0, overflow: "hidden" }}>
            <PriceChart pool={g === 2} candles={candles} zh={zh} theme={theme} />
          </div>

          {/* Recent On-Chain Trades */}
          <div className="tablebox">
            <div className="between" style={{ padding: "12px 15px", borderBottom: "1px solid var(--line)" }}>
              <b>{l("On-Chain Activity", "链上实时成交记录")}</b>
              <small>
                {l("Indexed block", "已索引区块")} #{detail.indexedBlock}
              </small>
            </div>
            {trades.length === 0 ? (
              <div className="empty" style={{ padding: 28 }}>
                <small>{l("No swaps executed yet.", "尚无公开买卖成交记录。")}</small>
              </div>
            ) : (
              <div className="scroll">
                <table>
                  <thead>
                    <tr>
                      <th>{l("Type", "方向")}</th>
                      <th>{l("Venue", "场所")}</th>
                      <th>{l("Amount", "数量")}</th>
                      <th>{l("BNB", "金额")}</th>
                      <th>{l("Trader", "地址")}</th>
                      <th>{l("Tx", "交易")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {trades.slice(0, 25).map((tr) => (
                      <tr key={`${tr.txHash}-${tr.logIndex}`}>
                        <td>
                          <span className={tr.isBuy ? "up" : "down"}>
                            {tr.isBuy ? l("Buy", "买入") : l("Sell", "卖出")}
                          </span>
                        </td>
                        <td>{tr.venue === "pcs" ? "PCS V2" : "OpenFour"}</td>
                        <td>{fmtCompactNum(Number(tr.tokenAmount), 2)}</td>
                        <td>{Number(tr.quoteAmount).toFixed(5)} BNB</td>
                        <td>{shortAddr(tr.trader)}</td>
                        <td>
                          <a
                            className="violet"
                            href={explorerTx(tr.txHash, chainId)}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {shortAddr(tr.txHash)}
                          </a>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        {/* Right Side Stage-Aware Action Panel & On-Chain Conservation Audit */}
        <aside className="stack" style={{ gap: 16 }}>
          {/* Stage 0: Private Fair Launch (Open / Full / AwaitingSettlement) */}
          {g === 0 && (
            <div className="panel stack" style={{ gap: 12 }}>
              <div className="between">
                <h3>
                  {isWindowClosed
                    ? l("Auto-Keeper Settlement", "窗口已关闭 · 自动清算中")
                    : l("Join Private Fair Launch", "参与隐私公平认购")}
                </h3>
                <Badge token={token} zh={zh} />
              </div>

              {isWindowClosed ? (
                <>
                  <div style={{ padding: 12, borderRadius: 10, background: "var(--tint)", color: "var(--accent)", fontSize: 13, lineHeight: 1.55 }}>
                    <b>
                      {isPastDeadline
                        ? l("Grace deadline passed — Auto-Keeper running cancelExpired()", "已过结算宽限期 · 后台正在自动调用过期取消并解锁全额退款")
                        : token.launch.participantCount >= 3
                          ? l("Settlement ready — Auto-Keeper is executing finalize()", "已达标成团 · 后台 Keeper 正在自动触发单笔统一结算")
                          : l("Under 3-ticket quorum — Auto-Keeper calling finalize() to cancel & unlock refunds", "未达 3 票成团门槛 · 后台正在自动调用 finalize 结束并解锁全额退款")}
                    </b>
                    <div style={{ marginTop: 4, fontSize: 12 }}>
                      {l(
                        "Normally completes within 6–15s. Anyone can also trigger it permissionlessly below if Keeper lags.",
                        "通常 6–15 秒内自动完成；如后台拥堵，你也可以随时手动一键触发（完全免许可）。"
                      )}
                    </div>
                  </div>
                  <KV label={l("Joined tickets", "已参与票数")}>
                    {token.launch.participantCount} / {token.launch.minParticipants} min
                  </KV>
                  <button
                    type="button"
                    className="primary wide"
                    style={{ marginTop: 2 }}
                    disabled={actionBusy}
                    onClick={() => void handleKeeperFallback(settlementFallbackAction)}
                  >
                    {actionBusy
                      ? l("Submitting...", "链上提交中...")
                      : isPastDeadline
                        ? l("Manual Fallback: Cancel Expired & Unlock Refunds", "手动兜底：过期取消并解锁退款")
                        : token.launch.participantCount >= 3
                          ? l("Manual Fallback: Trigger Settlement Now", "手动兜底：立即触发结算")
                          : l("Manual Fallback: Finalize Cancellation & Refunds", "手动兜底：立即结束并解锁退款")}
                  </button>
                </>
              ) : (
                <>
                  <KV label={l("Fixed ticket", "每钱包固定认购")}>
                    <Bnb>{token.launch.denominationBnb}</Bnb>
                  </KV>
                  <KV label={l("Settlement budget cap", "单笔买盘预算上限")}>
                    <Bnb>{token.launch.capBnb}</Bnb>
                  </KV>
                  <KV label={l("Window closes in", "距关窗统一清算")}>
                    <Countdown token={token} ts={chainNow} zh={zh} />
                  </KV>

                  {myTicket ? (
                    <div style={{ padding: 12, borderRadius: 10, background: "var(--gBg)", color: "var(--good)", fontSize: 13, lineHeight: 1.55 }}>
                      <b>{l(`Joined! Ticket #${myTicket.index + 1}`, `已成功参与隐私认购（第 #${myTicket.index + 1} 票）`)}</b>
                      <div style={{ marginTop: 4, fontSize: 12 }}>
                        {l(
                          "Keep your claim voucher safe. Once the window closes and settles, claim your tokens with 0 gas to a fresh address.",
                          "请妥善保存刚才备份的领币券。窗口关闭并自动结算后，即可直接免 Gas 领币到全新空白地址。"
                        )}
                      </div>
                    </div>
                  ) : token.launch.status === "Full" ? (
                    <div style={{ padding: 12, borderRadius: 10, background: "var(--soft)", fontSize: 13 }}>
                      {l("Ticket cap reached. Waiting for window close & uniform settlement.", "本期认购票数已满，等待关窗统一结算。")}
                    </div>
                  ) : (
                    <>
                      <small style={{ lineHeight: 1.55 }}>
                        {l(
                          "External curve buys are locked on-chain during this window. Every ticket gets the exact same entry price; excess BNB above cap is refunded to your deposit wallet.",
                          "认购期间链上锁定禁止任何外部抢跑。关窗后合约以单笔统一成交均分代币，超出预算上限的 BNB 将自动原路退回原钱包。"
                        )}
                      </small>
                      <button
                        type="button"
                        className="primary wide"
                        style={{ marginTop: 2 }}
                        disabled={joinBusy}
                        onClick={() => void startPrepareJoin()}
                      >
                        <Icon name="lock-keyhole" size={16} />
                        {!walletAddr
                          ? l("Connect Wallet to Join", "连接钱包参与隐私认购")
                          : joinBusy
                            ? l("Preparing voucher...", "正在生成本地领币券...")
                            : l(`Join Launch (${token.launch.denominationBnb} BNB)`, `参与隐私认购 (${token.launch.denominationBnb} BNB)`)}
                      </button>
                    </>
                  )}
                </>
              )}
            </div>
          )}

          {/* Stage 3: Cancelled — Pure 100% Refund Card */}
          {g === 3 && (
            <div className="panel stack" style={{ gap: 12 }}>
              <div className="between">
                <h3>{l("Cancelled · 100% Refund", "发射已取消 · 原路全额退款")}</h3>
                <Badge token={token} zh={zh} />
              </div>
              <p style={{ fontSize: 13 }}>
                {l(
                  "This launch did not reach the 3-ticket privacy quorum before expiry. All deposited BNB is 100% refundable to original deposit wallets.",
                  "本期未达到至少 3 票的隐私成团门槛或已过结算宽限期。所有已存入 BNB 均可 100% 原路退回出资钱包。"
                )}
              </p>
              <KV label={l("Paid / Remaining refunds", "已退 / 待退款")}>
                {formatEther(BigInt(token.launch.paidRefundsWei))} / {formatEther(BigInt(token.launch.dueRefundsWei))} BNB
              </KV>
              {myTicket && myTicket.refundDue > 0n ? (
                <button
                  type="button"
                  className="primary wide"
                  disabled={actionBusy}
                  onClick={() => void handleKeeperFallback({ refundFor: walletAddr! })}
                >
                  {actionBusy
                    ? l("Refunding...", "退款提交中...")
                    : l(`Claim ${formatEther(myTicket.refundDue)} BNB Refund`, `立即领回 ${formatEther(myTicket.refundDue)} BNB 退款`)}
                </button>
              ) : (
                <div className="stack" style={{ gap: 8 }}>
                  <input
                    disabled={actionBusy}
                    value={refundAddrInput}
                    onChange={(e) => setRefundAddrInput(e.target.value)}
                    placeholder={walletAddr ?? l("Participant 0x address to refund", "输入待退款的出资 0x 地址")}
                  />
                  <button
                    type="button"
                    className="gray wide"
                    style={{ marginTop: 0 }}
                    disabled={actionBusy || !refundTarget}
                    onClick={() => refundTarget && void handleKeeperFallback({ refundFor: refundTarget })}
                  >
                    {l("Trigger Permissionless Refund", "一键触发原路退款")}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Stage 1 & 2: Settled / Graduated — Live Buy/Sell Trading + 0-Gas ZK Claim + Excess Refund Tabs */}
          {(g === 1 || g === 2) && (
            <div className="panel stack" style={{ gap: 14 }}>
              <div className="between">
                <h3>
                  {g === 2
                    ? l("Graduated · Trade & Claim", "已毕业 PCS V2 · 交易与领币")
                    : l("Settled · Trade & Claim", "已结算 · 内盘交易与领币")}
                </h3>
                <Badge token={token} zh={zh} />
              </div>

              <div className="tabs">
                <button
                  type="button"
                  className={settledTab === "trade" ? "selected" : ""}
                  onClick={() => setSettledTab("trade")}
                >
                  {g === 2 ? l("PCS V2 Trade", "PCS 交易") : l("Curve Trade", "内盘交易")}
                </button>
                <button
                  type="button"
                  className={settledTab === "claim" ? "selected" : ""}
                  onClick={() => setSettledTab("claim")}
                >
                  {l("0-Gas Claim", "0 Gas 领币")}
                </button>
                <button
                  type="button"
                  className={settledTab === "refund" ? "selected" : ""}
                  onClick={() => setSettledTab("refund")}
                >
                  {l("Refund", "超额退款")}
                </button>
              </div>

              {settledTab === "trade" ? (
                <>
                  <small className="muted" style={{ display: "block", lineHeight: 1.55 }}>
                    {l(
                      "Trading after settlement happens on the public OpenFour curve / PancakeSwap V2 and carries no extra privacy protection. 0xFour only protects the launch window and the unlinked claim.",
                      "结算后的交易发生在公开的 OpenFour 内盘 / PancakeSwap V2 上，不提供额外隐私保护。0xFour 只保护发射期与隐身领币环节。"
                    )}
                  </small>
                  <TradePanel
                    trading={trading}
                    token={token.address}
                    symbol={token.symbol}
                    vaultPhase={token.vaultPhase}
                    graduated={token.graduated}
                    chainId={chainId}
                    walletAddr={walletAddr}
                    walletChainId={walletChainId}
                    onConnect={onConnect}
                    onTraded={onRefresh}
                    notify={notify}
                    zh={zh}
                  />
                </>
              ) : settledTab === "claim" ? (
                <ClaimPanel
                  sdk={sdk}
                  token={token.address}
                  symbol={token.symbol}
                  chainId={chainId}
                  walletAddr={walletAddr}
                  walletChainId={walletChainId}
                  zh={zh}
                  notify={notify}
                  onClaimed={onRefresh}
                />
              ) : (
                <div className="stack" style={{ gap: 10 }}>
                  <KV label={l("Refund per ticket (r)", "每票应退 BNB (r)")}>
                    <Bnb>{formatEther(BigInt(token.launch.refundPerTicketWei))}</Bnb>
                  </KV>
                  <KV label={l("Paid / Remaining", "全池已退 / 待退")}>
                    {formatEther(BigInt(token.launch.paidRefundsWei))} / {formatEther(BigInt(token.launch.dueRefundsWei))} BNB
                  </KV>
                  {BigInt(token.launch.refundPerTicketWei) === 0n ? (
                    <small>{l("All deposited BNB was deployed into the token purchase — 0 excess refund due.", "本期认购金额已全额买入代币，无超额退款。")}</small>
                  ) : myTicket && myTicket.refundDue > 0n ? (
                    <button
                      type="button"
                      className="primary wide"
                      disabled={actionBusy}
                      onClick={() => void handleKeeperFallback({ refundFor: walletAddr! })}
                    >
                      {actionBusy
                        ? l("Refunding...", "退款提交中...")
                        : l(`Claim ${formatEther(myTicket.refundDue)} BNB Excess Refund`, `领回 ${formatEther(myTicket.refundDue)} BNB 超额退款`)}
                    </button>
                  ) : (
                    <>
                      <small>
                        {l(
                          "Auto-Keeper distributes excess refunds automatically, or anyone can push a refund to any participant address below.",
                          "后台 Keeper 会自动逐笔打回超额退款；如需立刻到账，也可手动为指定认购地址触发原路退款。"
                        )}
                      </small>
                      <input
                        disabled={actionBusy}
                        value={refundAddrInput}
                        onChange={(e) => setRefundAddrInput(e.target.value)}
                        placeholder={walletAddr ?? "0x..."}
                      />
                      <button
                        type="button"
                        className="gray wide"
                        style={{ marginTop: 0 }}
                        disabled={actionBusy || !refundTarget}
                        onClick={() => refundTarget && void handleKeeperFallback({ refundFor: refundTarget })}
                      >
                        {l("Push Excess Refund", "触发原路退款")}
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          )}

          {/* On-Chain Ledger & Privacy Invariants */}
          <div className="panel">
            <h3 style={{ marginBottom: 8 }}>{l("On-Chain Privacy & Ledger Audit", "链上隐私与 0-wei 守恒核验")}</h3>
            <KV label={l("Anonymity set upper bound (k)", "匿名集理论上界 k")}>
              k = {token.launch.participantCount}
            </KV>
            <KV label={l("Total deposited (D)", "认购总存入 (D)")}>
              <Bnb>{formatEther(BigInt(token.launch.totalDepositedWei))}</Bnb>
            </KV>
            <KV label={l("Net spent (P)", "单笔实际成交 (P)")}>
              <Bnb>{formatEther(BigInt(token.launch.netSpentWei))}</Bnb>
            </KV>
            <KV label={l("Claimed / Unclaimed", "已领 / 未领代币")}>
              {fmtCompactNum(Number(formatUnits(BigInt(token.launch.claimedTokensWei), 18)), 2)} /{" "}
              {fmtCompactNum(Number(formatUnits(BigInt(token.launch.unclaimedTokensWei), 18)), 2)}
            </KV>
            <KV label={l("Settled block", "结算区块")}>
              {token.launch.settledBlock > 0 ? `#${token.launch.settledBlock}` : "—"}
            </KV>
            {token.pairAddress && (
              <KV label="PCS V2 Pair">
                <Copy value={token.pairAddress} />
              </KV>
            )}
            <small style={{ display: "block", marginTop: 8 }}>
              {l(
                "Only aggregate accounting invariants are displayed — never a depositor-to-recipient linkage table.",
                "仅输出聚合守恒与公开统计，绝不生成出资地址与领币地址的配对对照表。"
              )}
            </small>
            {onVerify && (
              <button type="button" className="gray wide" style={{ marginTop: 10 }} onClick={onVerify}>
                <Icon name="shield-check" size={15} />
                {l("Verify these rules on-chain →", "查看链上隐私证明 →")}
              </button>
            )}
          </div>
        </aside>
      </div>

      {/* Voucher Backup & Confirm Modal before Paying */}
      {joinDialogOpen && (
        <Dialog
          title={l(`Save Your $${token.symbol} Claim Voucher`, `请先备份 $${token.symbol} 隐私领币券`)}
          close={closeAndReleaseJoin}
        >
          <div className="stack" style={{ gap: 12 }}>
            <div style={{ padding: 12, borderRadius: 10, background: "var(--warm)", color: "var(--gold)", fontSize: 12.5, lineHeight: 1.55 }}>
              <b>{l("Important:", "重要说明：")}</b>{" "}
              {l(
                "This voucher is generated only in your browser and is the ONLY way to privately claim your tokens to a fresh address after settlement. If lost, tokens cannot be recovered.",
                "该领币券仅在你本机生成，不上传任何服务器，是你结算后 0 Gas 领币到全新地址的唯一凭证。丢失无法找回，请先完成备份核验再向链上付款。"
              )}
            </div>

            <div className="tabs">
              <button
                type="button"
                disabled={joinBusy}
                className={backupMode === "copy" ? "selected" : ""}
                onClick={() => setBackupMode("copy")}
              >
                {l("Copy & Paste Verify", "复制保存 + 粘贴核验")}
              </button>
              <button
                type="button"
                disabled={joinBusy}
                className={backupMode === "file" ? "selected" : ""}
                onClick={() => setBackupMode("file")}
              >
                {l("Encrypted .0xfour.json File", "导出加密文件备份")}
              </button>
            </div>

            {backupMode === "copy" ? (
              <div className="stack" style={{ gap: 10 }}>
                <div style={{ padding: 10, borderRadius: 10, background: "var(--soft)", fontFamily: "monospace", fontSize: 12, wordBreak: "break-all" }}>
                  {backupCode}
                </div>
                <button
                  type="button"
                  className="gray"
                  disabled={joinBusy}
                  onClick={async () => {
                    await navigator.clipboard?.writeText(backupCode).catch(() => {});
                    setCopiedVoucher(true);
                    notify(l("Voucher copied! Save it safely, then paste below.", "已复制领币券，请妥善保存后粘贴到下方核验。"), "ok");
                  }}
                >
                  <Icon name={copiedVoucher ? "check" : "copy"} size={14} />
                  {copiedVoucher ? l("Copied to clipboard", "已复制到剪贴板") : l("Copy Claim Voucher", "一键复制领币券")}
                </button>
                <div>
                  <label style={{ display: "block", marginBottom: 4 }}>
                    {l("Paste your saved voucher here to confirm:", "粘贴刚保存的领币券以完成核验：")}
                  </label>
                  <input
                    disabled={joinBusy}
                    value={pasteConfirm}
                    onChange={(e) => setPasteConfirm(e.target.value)}
                    placeholder="0x4-v1-..."
                    autoComplete="off"
                    spellCheck={false}
                  />
                </div>
              </div>
            ) : (
              <div className="stack" style={{ gap: 10 }}>
                <div>
                  <label style={{ display: "block", marginBottom: 4 }}>
                    {l("1. Set encryption passphrase (>= 6 chars)", "1. 设置文件加密口令（至少 6 位，忘记无法找回）")}
                  </label>
                  <input
                    type="password"
                    disabled={joinBusy}
                    value={encPass}
                    onChange={(e) => {
                      setEncPass(e.target.value);
                      setFileVerifiedCode("");
                    }}
                    placeholder={l("Enter passphrase...", "输入加密口令...")}
                  />
                </div>
                <button
                  type="button"
                  className="gray"
                  disabled={joinBusy || encPass.length < 6}
                  onClick={() => void handleExportEncryptedVoucher()}
                >
                  {fileExported
                    ? l("Download Encrypted File Again", "重新下载 .0xfour.json 加密文件")
                    : l("Download Encrypted .0xfour.json File", "下载加密 .0xfour.json 领币券文件")}
                </button>
                {fileExported && (
                  <div>
                    <label style={{ display: "block", marginBottom: 4 }}>
                      {l("2. Re-select the saved file to verify decryption:", "2. 重新选择刚下载的加密文件以核验可解密：")}
                    </label>
                    <input
                      type="file"
                      disabled={joinBusy}
                      accept=".json,.0xfour,application/json"
                      onChange={(e) => void handleVerifyEncryptedFile(e)}
                    />
                  </div>
                )}
                {fileVerifiedCode && (
                  <small style={{ color: "var(--good)", fontWeight: 600 }}>
                    ✓ {l("Encrypted backup verified locally!", "加密文件核验通过，随时可解密领币！")}
                  </small>
                )}
              </div>
            )}

            {joinStage && (
              <div style={{ padding: 10, borderRadius: 10, background: "var(--tint)", color: "var(--accent)", fontSize: 12.5 }}>
                {joinStage}
              </div>
            )}

            <button
              type="button"
              className="primary wide"
              disabled={joinBusy || !backupVerified}
              onClick={() => void handleConfirmAndJoin()}
            >
              {joinBusy
                ? l("Confirming deposit...", "正在提交认购...")
                : l(
                    `Confirm Backup & Pay ${token.launch.denominationBnb} BNB`,
                    `确认已备份并支付 ${token.launch.denominationBnb} BNB 认购`
                  )}
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
