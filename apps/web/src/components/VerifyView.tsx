import React, { useCallback, useEffect, useState } from "react";
import type { Address } from "viem";
import type { Ledger, SDK } from "@0xfour/sdk";
import { hygieneCoverageText } from "@0xfour/openfour-widget/copy";
import { explorerAddr, shortAddr } from "../lib/marketApi.js";
import { Icon } from "./UI.js";

type AuditResult = {
  block: bigint;
  ledger?: Ledger;
  coverage: string[];
  checks: readonly { id: string; ok: boolean; evidence: string[] }[];
};

const CHECK_COPY: Record<string, { zh: string; en: string; why: { zh: string; en: string } }> = {
  merkle_root_match: {
    zh: "票据树根可由公开认购事件重建",
    en: "Ticket tree root rebuilds from public join events",
    why: {
      zh: "证明链上公布的最终树根与全部认购票一致，没有人被悄悄排除或插入。",
      en: "Proves the published final root matches every joined ticket, so nobody was silently dropped or inserted.",
    },
  },
  single_atomic_pool_batch: {
    zh: "结算只发生一笔原子批买",
    en: "Settlement executed exactly one atomic batch buy",
    why: {
      zh: "证明全场只有一个成交价来源，不存在分批成交造成的价差。",
      en: "Proves a single price source for the whole launch, so no split fills can create price variance.",
    },
  },
  ledger_conservation: {
    zh: "资金与代币守恒（0 wei 误差）",
    en: "Funds and tokens conserved (0 wei error)",
    why: {
      zh: "证明存入总额 = 实际成交 + 已退 + 待退 + 尘埃，且获得代币 = 已领 + 未领 + 尘埃。",
      en: "Proves deposits = spent + refunded + due + dust, and acquired tokens = claimed + unclaimed + dust.",
    },
  },
  equal_allocation_zero_variance: {
    zh: "每张票的分配完全一致（方差 0）",
    en: "Every ticket received an identical allocation (zero variance)",
    why: {
      zh: "证明所有已领币数量都等于同一个每票应得值，不存在暗箱差别定价。",
      en: "Proves every claim equals the same per-ticket amount, so no hidden differential pricing exists.",
    },
  },
};

function fmtBnb(wei: bigint): string {
  const neg = wei < 0n;
  const v = neg ? -wei : wei;
  const whole = v / 10n ** 18n;
  const frac = (v % 10n ** 18n).toString().padStart(18, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole.toString()}${frac ? `.${frac}` : ""}`;
}

function fmtToken(wei: bigint): string {
  const v = wei < 0n ? -wei : wei;
  const whole = v / 10n ** 18n;
  const num = Number(whole);
  if (num >= 1e9) return `${(num / 1e9).toFixed(2)}B`;
  if (num >= 1e6) return `${(num / 1e6).toFixed(2)}M`;
  if (num >= 1e3) return `${(num / 1e3).toFixed(2)}K`;
  return whole.toString();
}

export function VerifyView({
  sdk,
  token,
  chainId,
  zh,
  onBack,
}: {
  sdk: SDK;
  token: Address;
  chainId: number;
  zh: boolean;
  onBack: () => void;
}) {
  const l = (en: string, cn: string) => (zh ? cn : en);
  const [audit, setAudit] = useState<AuditResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  const run = useCallback(async () => {
    setLoading(true);
    setFailed(null);
    try {
      const res = await sdk.verify(token);
      setAudit(res as AuditResult);
    } catch (err) {
      setAudit(null);
      setFailed(err instanceof Error ? err.message : l("Verification failed", "核验失败"));
    } finally {
      setLoading(false);
    }
  }, [sdk, token, zh]);

  useEffect(() => {
    void run();
  }, [run]);

  const allOk = audit ? audit.checks.every((c) => c.ok) : false;

  return (
    <div className="stack" style={{ gap: 16 }}>
      <div className="between" style={{ flexWrap: "wrap", gap: 10 }}>
        <button type="button" className="gray" onClick={onBack}>
          <Icon name="arrow-left" size={15} />
          {l("Back to launch room", "返回发射房间")}
        </button>
        <div className="row" style={{ gap: 8 }}>
          <button type="button" className="gray mini" onClick={() => void run()} disabled={loading}>
            {loading ? l("Recomputing...", "正在重算...") : l("Re-run audit", "重新核验")}
          </button>
          <a className="gray mini" href={explorerAddr(token, chainId)} target="_blank" rel="noreferrer">
            BscScan
          </a>
        </div>
      </div>

      <div className="panel stack" style={{ gap: 8 }}>
        <h1 style={{ fontSize: 22, margin: 0 }}>{l("On-chain privacy & rule verification", "链上隐私与规则验证台")}</h1>
        <p className="muted" style={{ margin: 0, fontSize: 13 }}>
          {l(
            "Every number below is recomputed in your browser from public chain events at a fixed confirmed block. Nothing here comes from our server.",
            "以下每一项都由你的浏览器在固定确认区块上、从公开链上事件独立重算得出，不依赖我们的服务器。"
          )}
        </p>
        <div className="verify-notice">
          {l(
            "This page only shows aggregate statistics. It never outputs a depositor ↔ recipient pairing table.",
            "本页只输出聚合统计，绝不生成出资地址与领币地址的配对对照表。"
          )}
        </div>
        <small className="muted">
          {l("Token", "代币")}: {shortAddr(token)}
          {audit ? ` · ${l("checked at block", "检查区块")} #${audit.block.toString()}` : ""}
        </small>
      </div>

      {failed && (
        <div className="panel" style={{ color: "var(--bad)" }}>
          <b>{l("Could not complete verification", "无法完成核验")}</b>
          <div style={{ marginTop: 6, fontSize: 12.5 }}>{failed}</div>
        </div>
      )}

      {audit && (
        <>
          <div className="panel stack" style={{ gap: 10 }}>
            <div className="between">
              <b>{l("Rule checks", "规则核验结果")}</b>
              <span className={allOk ? "pill live" : "pill amber"}>
                {allOk ? l("All checks passed", "全部通过") : l("Some checks failed", "存在未通过项")}
              </span>
            </div>
            {audit.checks.map((c) => {
              const copy = CHECK_COPY[c.id];
              return (
                <div key={c.id} className="verify-check" data-ok={c.ok}>
                  <div className="row" style={{ gap: 8, alignItems: "flex-start" }}>
                    <Icon name={c.ok ? "shield-check" : "triangle-alert"} size={16} />
                    <div style={{ minWidth: 0 }}>
                      <b>{copy ? (zh ? copy.zh : copy.en) : c.id}</b>
                      {copy && <p className="muted" style={{ margin: "4px 0 0", fontSize: 12.5 }}>{zh ? copy.why.zh : copy.why.en}</p>}
                      <details className="hygiene-detail">
                        <summary>{l("Evidence", "证据")}</summary>
                        <code className="verify-evidence">{c.evidence.join("\n")}</code>
                      </details>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {audit.ledger && (
            <div className="panel stack" style={{ gap: 10 }}>
              <b>{l("Conservation ledger (0-wei)", "资金守恒账本（0 wei 误差）")}</b>
              <div className="verify-ledger">
                <div>
                  <small className="muted">{l("Tickets (N)", "参与票数 N")}</small>
                  <div className="value">{audit.ledger.N}</div>
                </div>
                <div>
                  <small className="muted">{l("Deposited (D)", "认购总存入 D")}</small>
                  <div className="value">{fmtBnb(audit.ledger.D)} BNB</div>
                </div>
                <div>
                  <small className="muted">{l("Spent in one batch (P)", "单笔实际成交 P")}</small>
                  <div className="value">{fmtBnb(audit.ledger.P)} BNB</div>
                </div>
                <div>
                  <small className="muted">{l("Refunded / due", "已退 / 待退")}</small>
                  <div className="value">
                    {fmtBnb(audit.ledger.paidRefund)} / {fmtBnb(audit.ledger.dueRefund)} BNB
                  </div>
                </div>
                <div>
                  <small className="muted">{l("Per-ticket refund (r)", "每票退款 r")}</small>
                  <div className="value">{fmtBnb(audit.ledger.r)} BNB</div>
                </div>
                <div>
                  <small className="muted">{l("Dust (BNB / token)", "尘埃（BNB / 代币）")}</small>
                  <div className="value">
                    {audit.ledger.dustBNB.toString()} wei / {audit.ledger.dustToken.toString()} wei
                  </div>
                </div>
                <div>
                  <small className="muted">{l("Tokens acquired (T)", "获得代币 T")}</small>
                  <div className="value">{fmtToken(audit.ledger.T)}</div>
                </div>
                <div>
                  <small className="muted">{l("Claimed / unclaimed", "已领 / 未领")}</small>
                  <div className="value">
                    {fmtToken(audit.ledger.claimed)} / {fmtToken(audit.ledger.unclaimed)}
                  </div>
                </div>
                <div>
                  <small className="muted">{l("Per-ticket tokens (q)", "每票应得 q")}</small>
                  <div className="value">{fmtToken(audit.ledger.q)}</div>
                </div>
              </div>
              <small className="muted">
                {l(
                  "Anonymity set upper bound k = N: the number of tickets that are cryptographically indistinguishable in a claim, not the number of distinct humans.",
                  "匿名集理论上界 k = N：领币时在密码学上不可区分的票据数量，不等于独立自然人数。"
                )}
              </small>
            </div>
          )}

          <div className="panel stack" style={{ gap: 8 }}>
            <b>{l("What this page covers", "本页覆盖范围")}</b>
            <ul className="hygiene-list">
              {audit.coverage.map((c) => (
                <li key={c}>{hygieneCoverageText(c, zh ? "zh-CN" : "en")}</li>
              ))}
            </ul>
            <details className="hygiene-detail">
              <summary>{l("Raw coverage codes", "原始覆盖代码")}</summary>
              <code className="verify-evidence">{audit.coverage.join("\n")}</code>
            </details>
            <small className="muted">
              {l(
                "Internal contract-call transfers are not covered without an archive trace indexer. This is a hackathon testnet prototype: circuit artifacts use a single-contributor dev setup and are not for mainnet.",
                "未覆盖合约内部调用转账（需归档 trace 索引器）。本项目为黑客松测试网原型：电路资产使用单方开发用可信设置，不可用于主网。"
              )}
            </small>
          </div>
        </>
      )}
    </div>
  );
}
