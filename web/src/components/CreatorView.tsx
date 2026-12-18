import { useState } from "react";
import type { TokenItem } from "@/lib/api";
import { fmtCompactNum, shortAddr } from "@/lib/api";
import { projectLink, scheduleTime } from "@/lib/lifecycle";
import {
  Badge,
  Bar,
  Bnb,
  Coin,
  Copy,
  Countdown,
  Icon,
  KV,
  Stat,
  group,
  pct,
  progress,
} from "./UI";

type Props = {
  tokens: TokenItem[];
  wallet: string;
  zh: boolean;
  ts: number;
  offset: number;
  offline: boolean;
  open: (addr: string) => void;
  create: () => void;
  connect: () => void;
  notify: (s: string, t?: "err" | "ok") => void;
};
export function CreatorView({
  tokens,
  wallet,
  zh,
  ts,
  offset,
  offline,
  open,
  create,
  connect,
  notify,
}: Props) {
  const l = (en: string, cn: string) => (zh ? cn : en);
  const mine = tokens.filter(
    (t) => !!wallet && t.creator.toLowerCase() === wallet.toLowerCase(),
  );
  const [selected, select] = useState("");
  const t = mine.find((t) => t.address === selected) ?? mine[0];
  const p = t?.privacy;
  const stage = t ? group(t) : 0;
  function share() {
    const url = new URL(
      projectLink(t.address),
      window.location.origin + window.location.pathname,
    );
    navigator.clipboard.writeText(url.href).then(
      () => notify(l("Project link copied", "已复制项目链接"), "ok"),
      () =>
        notify(
          l(
            "Unable to copy. Open the project and copy its URL.",
            "请打开项目并复制地址栏链接。",
          ),
          "err",
        ),
    );
  }
  return (
    <section className="issuer">
      <div className="between">
        <h1>{l("My launches", "我发起的项目")}</h1>
        {t && (
          <button className="primary" onClick={create}>
            <Icon name="plus" />
            {l("Create token", "发币")}
          </button>
        )}
      </div>
      {offline ? (
        <p className="notice">
          {l(
            "Market data unavailable. Retrying…",
            "暂时无法读取项目，正在重试…",
          )}
        </p>
      ) : !t ? (
        <div className="panel center vault-gate">
          <div className="vault-mark">
            <Icon name="rocket" size={24} />
          </div>
          <h2>
            {wallet
              ? l("No launches yet", "尚未发起项目")
              : l("Connect the creator wallet", "连接发币钱包")}
          </h2>
          <p>
            {wallet
              ? l(
                  "Tokens launched by this address will appear here.",
                  "当前地址发起的代币会显示在这里。",
                )
              : l(
                  "See public launch data without opening your vault.",
                  "无需解锁保险库即可查看公开发行数据。",
                )}
          </p>
          <button className="primary" onClick={wallet ? create : connect}>
            {wallet
              ? l("Create token", "发币")
              : l("Connect wallet", "连接钱包")}
          </button>
        </div>
      ) : (
        <div className={"issuer-grid" + (mine.length === 1 ? " single" : "")}>
          {mine.length > 1 && (
            <div className="panel issuer-list">
              <div className="between">
                <strong>
                  {l("Projects", "项目")} · {mine.length}
                </strong>
                <Copy value={wallet} />
              </div>
              {mine.map((a) => (
                <button
                  key={a.address}
                  aria-pressed={a.address === t.address}
                  className={
                    "between" + (a.address === t.address ? " selected" : "")
                  }
                  onClick={() => select(a.address)}
                >
                  <Coin token={a} />
                  <Icon name="chevron-right" />
                </button>
              ))}
            </div>
          )}
          <section className="panel issuer-main">
            <div className="between issuer-head">
              <div className="row">
                <Coin token={t} />
                <Badge token={t} zh={zh} />
              </div>
              <div className="row">
                <button className="gray" onClick={share}>
                  <Icon name="share-2" />
                  {l("Copy link", "复制链接")}
                </button>
                <button className="primary" onClick={() => open(t.address)}>
                  {l("View project", "查看项目")}
                  <Icon name="arrow-up-right" />
                </button>
              </div>
            </div>
            <div className="issuer-stats">
              <Stat label={l("Orders", "认购笔数")}>{t.commitCount}</Stat>
              <Stat label={l("Revealed", "已揭晓")}>
                {p?.revealCount ?? "—"}
              </Stat>
              <Stat
                label={
                  stage === 0
                    ? l("Time left", "剩余时间")
                    : stage === 1
                      ? l("Raised", "已募集")
                      : l("Pool balance", "池内余额")
                }
              >
                {stage === 0 ? (
                  <Countdown token={t} ts={ts} zh={zh} />
                ) : stage === 1 ? (
                  <Bnb>{fmtCompactNum(t.totalRaised, 5)}</Bnb>
                ) : t.poolQuote ? (
                  <Bnb>{fmtCompactNum(t.poolQuote, 5)}</Bnb>
                ) : (
                  "—"
                )}
              </Stat>
            </div>
            {stage === 0 && p ? (
              <>
                <h3>{l("Launch schedule", "发行时间表")}</h3>
                <KV label={l("Reveal opens", "开始揭晓")}>
                  {scheduleTime(p.commitEnd, offset, zh)}
                </KV>
                <KV label={l("Trading opens", "公开交易")}>
                  {scheduleTime(p.revealEnd, offset, zh)}
                </KV>
                <p className="hint">
                  {l(
                    "A deposit tier is public. Budgets become visible when orders are revealed. These totals count orders, not individual buyers.",
                    "押金档位公开，预算在揭晓时公开。这里统计订单笔数，同一用户可以认购多笔。",
                  )}
                </p>
              </>
            ) : stage === 1 ? (
              <>
                <div className="between">
                  <h3>{l("Graduation progress", "毕业进度")}</h3>
                  <strong>{pct(progress(t))}</strong>
                </div>
                <Bar value={progress(t)} />
                <KV label={l("Target", "募集目标")}>
                  <Bnb>{t.raiseAmount}</Bnb>
                </KV>
                <KV label={l("Remaining supply", "剩余可售")}>
                  {fmtCompactNum(t.remainingForSale, 4)} {t.symbol}
                </KV>
              </>
            ) : (
              <>
                <h3 className="inline">
                  <Icon name="pcs" size={20} />
                  PancakeSwap V2
                </h3>
                <KV label={l("Liquidity pair", "流动性池")}>
                  {t.pcsPair ? <Copy value={t.pcsPair} /> : "—"}
                </KV>
                <KV label={l("Migration", "迁移交易")}>
                  {t.migrationTxHash ? <Copy value={t.migrationTxHash} /> : "—"}
                </KV>
              </>
            )}
            <div className="sep" />
            <h3>{l("Public launch rules", "公开发行规则")}</h3>
            <KV label={l("Token", "代币合约")}>
              <Copy value={t.address} />
            </KV>
            <KV label={l("Eligibility", "参与方式")}>
              {p?.zkEnabled
                ? l("ZK allowlist", "ZK 白名单")
                : l("Public", "公开")}
            </KV>
            <KV label={l("Limit per participant", "认购上限")}>
              {p ? fmtCompactNum(p.maxPerParticipant, 4) + " " + t.symbol : "—"}
            </KV>
            <KV label={l("Fixed-price allocation", "固定价额度")}>
              {fmtCompactNum(t.sealedSupplyCap, 4)} {t.symbol}
            </KV>
            <KV label={l("Starting price", "发行起价")}>
              <Bnb>{t.initialPrice}</Bnb>
            </KV>
            <p className="hint">
              {l(
                "The launch parameters are fixed on-chain. A shared link contains only the public contract address.",
                "发行参数已上链。分享链接只包含公开的代币合约地址。",
              )}{" "}
              {shortAddr(t.address)}
            </p>
          </section>
        </div>
      )}
    </section>
  );
}
