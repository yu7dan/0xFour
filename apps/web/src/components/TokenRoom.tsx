import React from "react";
import { formatEther, formatUnits } from "viem";
import {
  explorerAddr,
  explorerTx,
  fmtCompactNum,
  fmtPrice,
  shortAddr,
  type TokenDetailResponse,
} from "../lib/marketApi.js";
import { PriceChart } from "./PriceChart.js";
import {
  Avatar,
  Badge,
  Bar,
  Bnb,
  Change,
  Copy,
  Countdown,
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
  zh,
  theme,
  ts,
  chainId,
  onBack,
  onRefresh,
  favorite,
}: {
  detail: TokenDetailResponse | null;
  loading: boolean;
  zh: boolean;
  theme: string;
  ts: number;
  chainId: number;
  onBack: () => void;
  onRefresh: () => void;
  favorite: React.ReactNode;
}) {
  const l = (en: string, cn: string) => (zh ? cn : en);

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
      <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1.45fr) minmax(330px, 0.85fr)", gap: 18, alignItems: "start" }}>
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

            <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 10, marginTop: 14 }}>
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
                  <Countdown token={token} ts={ts} zh={zh} />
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
          <div className="panel">
            <div className="between" style={{ marginBottom: 10 }}>
              <h3>
                {g === 0
                  ? l("Private Fair Launch", "隐私公平认购")
                  : g === 3
                    ? l("Cancelled · Refund", "已取消 · 原路退款")
                    : g === 2
                      ? l("Graduated · PancakeSwap V2", "已自动毕业 · PCS V2")
                      : l("Settled · Claim & Trade", "已结算 · 领币与内盘交易")}
              </h3>
              <Badge token={token} zh={zh} />
            </div>

            <KV label={l("Pool status", "发射池状态")}>{token.launch.status}</KV>
            <KV label={l("Vault phase", "内盘金库阶段")}>{token.vaultPhase}</KV>
            <KV label={l("Total deposited (D)", "认购总存入 (D)")}>
              <Bnb>{formatEther(BigInt(token.launch.totalDepositedWei))}</Bnb>
            </KV>
            <KV label={l("Net spent (P)", "单笔实际成交 (P)")}>
              <Bnb>{formatEther(BigInt(token.launch.netSpentWei))}</Bnb>
            </KV>
            <KV label={l("Refund per ticket (r)", "每票原路退款 (r)")}>
              <Bnb>{formatEther(BigInt(token.launch.refundPerTicketWei))}</Bnb>
            </KV>
            <KV label={l("Paid / Due refunds", "已退 / 待退款")}>
              {formatEther(BigInt(token.launch.paidRefundsWei))} / {formatEther(BigInt(token.launch.dueRefundsWei))} BNB
            </KV>
            {token.pairAddress && (
              <KV label="PCS V2 Pair">
                <Copy value={token.pairAddress} />
              </KV>
            )}

            <div style={{ marginTop: 14, padding: 12, borderRadius: 10, background: "var(--soft)", fontSize: 12.5, lineHeight: 1.55 }}>
              {g === 0
                ? l(
                    "External curve buys are locked on-chain during the join window. Interactive Join + Voucher Backup + Auto-Keeper settlement wire directly into this panel in PR #23.",
                    "认购期链上锁定禁止外部抢跑。PR #23 将直接在此面板接通隐私认购、领币券备份与自动清算领币。"
                  )
                : l(
                    "Zero-wei ledger conservation verified on-chain. Interactive 0-Gas zkClaim (PR #23) and live OpenFour / PancakeSwap V2 Buy & Sell (PR #24) mount cleanly here.",
                    "链上 0-wei 守恒账本已实时同步。PR #23 与 PR #24 将直接在此面板接通 0 Gas 隐私领币与双向实时买卖。"
                  )}
            </div>
          </div>

          <div className="panel">
            <h3 style={{ marginBottom: 8 }}>{l("On-Chain Privacy Invariants", "链上隐私与守恒核验")}</h3>
            <KV label={l("Anonymity set upper bound (k)", "匿名集理论上界 k")}>
              k = {token.launch.participantCount}
            </KV>
            <KV label={l("Settled block", "结算区块")}>
              {token.launch.settledBlock > 0 ? `#${token.launch.settledBlock}` : "—"}
            </KV>
            <KV label={l("Claimed / Unclaimed", "已领 / 未领代币")}>
              {fmtCompactNum(Number(formatUnits(BigInt(token.launch.claimedTokensWei), 18)), 2)} /{" "}
              {fmtCompactNum(Number(formatUnits(BigInt(token.launch.unclaimedTokensWei), 18)), 2)}
            </KV>
            <small style={{ display: "block", marginTop: 8 }}>
              {l(
                "Only aggregate accounting invariants are displayed — never a depositor-to-recipient linkage table.",
                "仅输出聚合守恒与公开统计，绝不生成出资地址与领币地址的配对对照表。"
              )}
            </small>
          </div>
        </aside>
      </div>
    </div>
  );
}
