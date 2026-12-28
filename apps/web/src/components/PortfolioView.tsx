import React, { useEffect, useMemo, useState } from "react";
import { formatEther, isAddress, type Address } from "viem";
import type { SDK, TicketStatus } from "@0xfour/sdk";
import { shortAddr, type TokenItem } from "../lib/marketApi.js";
import { ClaimPanel } from "./ClaimPanel.js";
import { Avatar, Badge, Icon, group } from "./UI.js";

export function PortfolioView({
  sdk,
  tokens,
  walletAddr,
  walletChainId,
  chainId,
  onConnect,
  onOpenToken,
  onRefresh,
  notify,
  zh,
}: {
  sdk: SDK;
  tokens: TokenItem[];
  walletAddr: Address | null;
  walletChainId?: number | null;
  chainId: number;
  onConnect: () => void;
  onOpenToken: (addr: string) => void;
  onRefresh: () => void;
  notify: (msg: string, tone?: "ok" | "err") => void;
  zh: boolean;
}) {
  const l = (en: string, cn: string) => (zh ? cn : en);

  const [tickets, setTickets] = useState<TicketStatus[]>([]);
  const [loadingTickets, setLoadingTickets] = useState(false);
  const [refundingToken, setRefundingToken] = useState<string>("");

  const claimableTokens = useMemo(
    () => tokens.filter((t) => group(t) === 1 || group(t) === 2),
    [tokens]
  );
  const [selectedClaimToken, setSelectedClaimToken] = useState<string>("");
  const [customTokenInput, setCustomTokenInput] = useState("");

  useEffect(() => {
    if (!selectedClaimToken && claimableTokens.length > 0) {
      setSelectedClaimToken(claimableTokens[0]!.address);
    }
  }, [claimableTokens, selectedClaimToken]);

  useEffect(() => {
    let cancelled = false;
    if (!walletAddr) {
      setTickets([]);
      return;
    }
    setLoadingTickets(true);
    sdk
      .tickets(walletAddr)
      .then((list) => {
        if (!cancelled) setTickets([...list]);
      })
      .catch(() => {
        if (!cancelled) setTickets([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingTickets(false);
      });
    return () => {
      cancelled = true;
    };
  }, [sdk, walletAddr, tokens]);

  const tokenByAddr = useMemo(() => {
    const m = new Map<string, TokenItem>();
    for (const t of tokens) m.set(t.address.toLowerCase(), t);
    return m;
  }, [tokens]);

  async function handleRefund(token: Address) {
    if (!walletAddr) return;
    setRefundingToken(token.toLowerCase());
    try {
      const tx = await sdk.act(token, { refundFor: walletAddr });
      notify(l(`Refund confirmed: ${shortAddr(tx.hash)}`, `原路退款已到账：${shortAddr(tx.hash)}`), "ok");
      onRefresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : l("Refund failed", "退款失败"), "err");
    } finally {
      setRefundingToken("");
    }
  }

  const activeClaimAddr: Address | null =
    customTokenInput.trim() && isAddress(customTokenInput.trim())
      ? (customTokenInput.trim() as Address)
      : selectedClaimToken && isAddress(selectedClaimToken)
        ? (selectedClaimToken as Address)
        : null;
  const activeClaimMeta = activeClaimAddr ? tokenByAddr.get(activeClaimAddr.toLowerCase()) : undefined;

  return (
    <div className="stack" style={{ gap: 18 }}>
      <div className="between" style={{ flexWrap: "wrap", gap: 12 }}>
        <div>
          <h1>{l("My Subscriptions & Private Claim", "我的认购与隐私领币")}</h1>
          <p style={{ marginTop: 4 }}>
            {l(
              "Track your joined launches and refunds on the left, or redeem any claim voucher with 0 gas right here — no wallet connection needed for private claims.",
              "左侧查看当前钱包参与过的发射与超额退款；右侧支持免连钱包原地 0 Gas 隐私领币到全新空白地址。"
            )}
          </p>
        </div>
      </div>

      <div className="legacy-columns" style={{ "--columns": "minmax(0, 1.15fr) minmax(340px, 0.95fr)", gap: 18, alignItems: "start" } as React.CSSProperties}>
        {/* Left: Connected Wallet's Joined Launches & Refunds */}
        <section className="panel stack" style={{ gap: 14 }}>
          <div className="between">
            <h3>{l("Joined Launches & Refunds", "当前钱包认购与退款")}</h3>
            {walletAddr && <small>{shortAddr(walletAddr)}</small>}
          </div>

          {!walletAddr ? (
            <div className="empty" style={{ padding: 28 }}>
              <p>{l("Connect your original deposit wallet to inspect your joined tickets and pending BNB refunds.", "连接原认购钱包可查看你参与过的发射及待领取的 BNB 退款。")}</p>
              <button type="button" className="primary" style={{ marginTop: 10 }} onClick={onConnect}>
                <Icon name="wallet" size={15} />
                {l("Connect Wallet", "连接钱包")}
              </button>
            </div>
          ) : loadingTickets ? (
            <div className="empty" style={{ padding: 28 }}>
              <small>{l("Scanning on-chain tickets...", "正在读取链上认购记录...")}</small>
            </div>
          ) : tickets.length === 0 ? (
            <div className="empty" style={{ padding: 28 }}>
              <small>{l("No joined launches found for this wallet yet.", "当前钱包尚未参与任何 0xFour V3 隐私发射。")}</small>
            </div>
          ) : (
            <div className="stack" style={{ gap: 10 }}>
              {tickets.map((tk) => {
                const meta = tokenByAddr.get(tk.token.toLowerCase());
                return (
                  <div
                    key={`${tk.token}-${tk.index}`}
                    style={{
                      padding: 12,
                      borderRadius: 12,
                      border: "1px solid var(--line)",
                      background: "var(--soft)",
                    }}
                    className="stack"
                  >
                    <div className="between" style={{ gap: 10, flexWrap: "wrap" }}>
                      <div className="row" style={{ gap: 10 }}>
                        {meta && <Avatar token={meta} size={36} chain />}
                        <div>
                          <b>{meta ? `$${meta.symbol}` : shortAddr(tk.token)}</b>
                          <div>
                            <small>
                              {l(`Ticket #${tk.index + 1}`, `第 #${tk.index + 1} 票`)}
                              {meta ? ` · ${meta.name}` : ""}
                            </small>
                          </div>
                        </div>
                      </div>
                      <div className="row" style={{ gap: 8 }}>
                        {meta && <Badge token={meta} zh={zh} />}
                        <button type="button" className="gray mini" onClick={() => onOpenToken(tk.token)}>
                          {l("Open", "进入详情")}
                        </button>
                      </div>
                    </div>

                    <div className="between" style={{ fontSize: 12.5 }}>
                      <span className="muted">
                        {tk.refundDue > 0n
                          ? l(`Refund due: ${formatEther(tk.refundDue)} BNB`, `待领原路退款：${formatEther(tk.refundDue)} BNB`)
                          : tk.refundedAs
                            ? l(`Refunded (${tk.refundedAs})`, `已完成原路退款 (${tk.refundedAs})`)
                            : l("No refund pending", "无待退款项")}
                      </span>
                      {tk.refundDue > 0n && (
                        <button
                          type="button"
                          className="primary mini"
                          disabled={refundingToken === tk.token.toLowerCase()}
                          onClick={() => void handleRefund(tk.token)}
                        >
                          {refundingToken === tk.token.toLowerCase()
                            ? l("Refunding...", "退款中...")
                            : l("Claim Refund", "领取退款")}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Right: In-Place Walletless 0-Gas Private Claim */}
        <section className="panel stack" style={{ gap: 14 }}>
          <div className="between">
            <h3>{l("In-Place 0-Gas Private Claim", "原地 0 Gas 隐私领币")}</h3>
            <span className="pill sealed">{l("Walletless", "免连原钱包")}</span>
          </div>

          <div className="stack" style={{ gap: 8 }}>
            <label>{l("Select Settled Token", "选择已结算代币")}</label>
            <select
              value={selectedClaimToken}
              onChange={(e) => {
                setSelectedClaimToken(e.target.value);
                setCustomTokenInput("");
              }}
            >
              {claimableTokens.length === 0 ? (
                <option value="">{l("No settled tokens indexed yet", "暂无已结算代币")}</option>
              ) : (
                claimableTokens.map((t) => (
                  <option key={t.address} value={t.address}>
                    ${t.symbol} — {t.name} ({shortAddr(t.address)})
                  </option>
                ))
              )}
            </select>
            <input
              value={customTokenInput}
              onChange={(e) => setCustomTokenInput(e.target.value)}
              placeholder={l("Or paste any settled token 0x address...", "或直接粘贴任意已结算代币 0x 地址...")}
              spellCheck={false}
            />
          </div>

          {activeClaimAddr ? (
            <ClaimPanel
              sdk={sdk}
              token={activeClaimAddr}
              symbol={activeClaimMeta?.symbol}
              chainId={chainId}
              walletAddr={walletAddr}
              walletChainId={walletChainId}
              zh={zh}
              notify={notify}
              onClaimed={onRefresh}
            />
          ) : (
            <div className="empty" style={{ padding: 24 }}>
              <small>{l("Select a settled token above to redeem your claim voucher.", "请先在上方选择一个已结算代币。")}</small>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
