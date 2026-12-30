import { useRef } from "react";
import {
  allocations,
  defaultTax,
  shares,
  split,
  tags,
  taxProblem,
  total,
  type Tax,
} from "../lib/launchSettings.js";
import type { Draft } from "../lib/issue.js";
import { Icon } from "./UI.js";

type SettingsProps = { draft: Draft; change: (patch: Partial<Draft>) => void; address?: string };
export function IssueModes({ draft, change }: SettingsProps) {
  const saved = useRef<Tax>(defaultTax);
  return (
    <div className="issue-block">
      <div className="cat-line">
        <h2>发行方式</h2>
        <button
          className="issue-jump"
          type="button"
          onClick={() => {
            document.getElementById("issue-socials")?.scrollIntoView({ block: "start" });
            document.querySelector<HTMLInputElement>("#issue-socials input")?.focus({ preventScroll: true });
          }}
        >
          <Icon name="globe" size={14} />
          网站与社交链接 <Icon name="arrow-down" size={13} />
        </button>
      </div>
      <div className="issue-modes">
        {(
          [
            ["无税发行", "不收项目税，按平台费率交易", "zap"],
            ["有税发行", "自定义买卖税率和税金分配", "chart-pie"],
          ] as const
        ).map(([title, text, icon], i) => (
          <button
            key={title}
            type="button"
            aria-pressed={!!draft.tax === !!i}
            onClick={() => {
              if (draft.tax) saved.current = draft.tax;
              change({ tax: i ? saved.current : null });
            }}
          >
            <Icon name={icon} size={21} />
            <strong>{title}</strong>
            <span className="issue-dot" />
            <small>{text}</small>
          </button>
        ))}
      </div>
    </div>
  );
}
function Percent({
  label,
  value,
  max = 100,
  min = 0,
  onChange,
}: {
  label: string;
  value: number;
  max?: number;
  min?: number;
  onChange: (n: number) => void;
}) {
  return (
    <span className="issue-rate">
      <input
        aria-label={label}
        type="number"
        inputMode="numeric"
        value={Number.isFinite(value) ? value : ""}
        min={min}
        max={max}
        step={1}
        onChange={(e) => onChange(e.target.valueAsNumber)}
      />
      <span>%</span>
    </span>
  );
}
export function TaxControls({
  tax: t,
  update,
  address,
  privacyNotice,
}: {
  tax: Tax;
  update: (patch: Tax) => void;
  address?: string;
  privacyNotice?: { severity: "critical" | "high" | "info"; message: string } | null;
}) {
  const sum = total(t);
  const problem = taxProblem(t);
  return (
    <section id="issue-tax" className="issue-tax issue-block">
      <div className="cat-line">
        <h2>买卖税率</h2>
        <small>每项 1% – 10%</small>
      </div>
      <div className="issue-two">
        {(
          [
            ["feeRate", "买入税"],
            ["feeRateSell", "卖出税"],
          ] as const
        ).map(([key, label]) => (
          <label key={key}>
            {label}
            <Percent
              min={1}
              max={10}
              label={label}
              value={t[key]}
              onChange={(n) => update({ ...t, [key]: n })}
            />
          </label>
        ))}
      </div>
      <div className="cat-line">
        <h2>税金分配</h2>
        <b className={sum === 100 ? "cat-good" : "cat-bad"} aria-live="polite">
          合计 {Number.isFinite(sum) ? sum + "%" : "—"} / 100%
        </b>
      </div>
      <div className="issue-picks">
        {allocations.map(([text, values]) => (
          <button
            type="button"
            key={text}
            aria-pressed={shares.every(([key], i) => t[key] === values[i])}
            onClick={() => update({ ...t, ...split(values) })}
          >
            {text}
          </button>
        ))}
      </div>
      <div className="issue-stack" aria-hidden>
        {shares.map(([k, , color]) => (
          <span key={k} style={{ width: Math.max(0, Math.min(100, t[k] || 0)) + "%", background: color }} />
        ))}
      </div>
      {shares.map(([key, label, color]) => (
        <label className="issue-share" key={key}>
          <i style={{ background: color }} />
          {label}
          <Percent
            label={label + "占比"}
            value={t[key]}
            onChange={(value) => update({ ...t, [key]: value })}
          />
        </label>
      ))}
      {t.divideRate > 0 && (
        <label>
          分红最低持仓量 <small>枚</small>
          <select value={t.minSharing} onChange={(e) => update({ ...t, minSharing: Number(e.target.value) })}>
            {[4, 5, 6, 7, 8]
              .flatMap((p) => Array.from({ length: 9 }, (_, i) => (i + 1) * 10 ** p))
              .map((n) => (
                <option key={n} value={n}>
                  {n.toLocaleString("en-US")}
                </option>
              ))}
          </select>
        </label>
      )}
      {t.recipientRate > 0 && (
        <div>
          <div className="cat-line">
            <label htmlFor="tax-wallet">收款钱包</label>
            {address && (
              <button type="button" onClick={() => update({ ...t, recipientAddress: address })}>
                使用当前钱包
              </button>
            )}
          </div>
          <input
            id="tax-wallet"
            value={t.recipientAddress}
            onChange={(e) => update({ ...t, recipientAddress: e.target.value.trim() })}
            placeholder="可接收 BNB 的 0x 地址"
            autoComplete="off"
            spellCheck={false}
          />
          <small>收款地址会公开，请确认你希望使用这个地址。</small>
          {privacyNotice && privacyNotice.message !== problem && (
            <small
              className={privacyNotice.severity === "high" ? "cat-warn-text" : undefined}
              role="status"
            >
              {privacyNotice.message}
            </small>
          )}
        </div>
      )}
      {problem && (
        <div className="cat-bad" role="status">
          {problem}
        </div>
      )}
    </section>
  );
}
export function SocialFields({ draft, change }: SettingsProps) {
  return (
    <>
      <div className="issue-block" id="issue-socials">
        <div className="cat-line">
          <h2>网站与社交媒体</h2>
          <small>选填</small>
        </div>
        <div className="issue-two">
          {(
            [
              ["webUrl", "官方网站", "https://example.com"],
              ["twitterUrl", "X / Twitter", "https://x.com/…"],
              ["telegramUrl", "Telegram", "https://t.me/…"],
              ["deboxUrl", "DeBox", "https://debox.pro/…"],
            ] as const
          ).map(([key, label, placeholder]) => (
            <label key={key}>
              {label}
              <input
                id={"issue-" + key}
                spellCheck={false}
                maxLength={200}
                type="url"
                placeholder={placeholder}
                value={draft[key]}
                onChange={(e) => change({ [key]: e.target.value })}
              />
            </label>
          ))}
        </div>
      </div>
      <div className="issue-block" id="issue-settings">
        <h2>发行设置</h2>
        <div className="issue-two">
          <label>
            分类
            <select value={draft.label} onChange={(e) => change({ label: e.target.value as Draft["label"] })}>
              {tags.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </label>
          <label>
            募集币种
            <span className="issue-asset">
              <Icon name="bnb" />
              BNB <small>BSC</small>
            </span>
          </label>
        </div>
        <div className="cat-line">
          <div>
            <b>防狙击</b>
            <small className="issue-hint">开启后，开盘前几个区块的平台交易费更高，随后逐步降低。</small>
          </div>
          <button
            role="switch"
            className="issue-switch"
            type="button"
            aria-label="防狙击"
            aria-checked={draft.feePlan}
            onClick={() => change({ feePlan: !draft.feePlan })}
          >
            <span />
          </button>
        </div>
        <label>
          发行时首购 <small>BNB · 选填</small>
          <input
            id="issue-preSale"
            inputMode="decimal"
            placeholder="0"
            value={draft.preSale}
            onFocus={(e) => e.target.select()}
            onBlur={() => {
              if (!draft.preSale) change({ preSale: "0" });
            }}
            onChange={(e) => change({ preSale: e.target.value })}
          />
        </label>
        <div className="issue-picks">
          {["0", "0.01", "0.05", "0.1", "0.5"].map((n) => (
            <button
              key={n}
              type="button"
              aria-pressed={draft.preSale === n}
              onClick={() => change({ preSale: n })}
            >
              {n === "0" ? "不首购" : n + " BNB"}
            </button>
          ))}
        </div>
      </div>
    </>
  );
}
export function ModeSummary({ draft, creatorIncentives = false }: { draft: Draft; creatorIncentives?: boolean }) {
  const t = draft.tax;
  return (
    <>
      {[draft.webUrl, draft.twitterUrl, draft.telegramUrl, draft.deboxUrl].some(Boolean) && (
        <div className="issue-links-preview">
          {[
            ["网站", draft.webUrl],
            ["X", draft.twitterUrl],
            ["Telegram", draft.telegramUrl],
            ["DeBox", draft.deboxUrl],
          ].map(
            ([label, url]) =>
              url && (
                <div key={label}>
                  <small>{label}</small>
                  <bdi>{url}</bdi>
                </div>
              ),
          )}
        </div>
      )}
      <div className="cat-line">
        <span>发行方式</span>
        <b>
          {creatorIncentives ? "创作者激励" : t ? "有税" : "无税"} · {draft.label}
        </b>
      </div>
      <div className="cat-line">
        <span>{creatorIncentives ? "内盘项目买税 / 卖税" : "项目买税 / 卖税"}</span>
        <b>
          {t
            ? [t.feeRate, t.feeRateSell].map((n) => (Number.isFinite(n) ? n + "%" : "—")).join(" / ")
            : "0% / 0%"}
        </b>
      </div>
      {t && (
        <div className="issue-allocation">
          {shares
            .filter(([key]) => t[key] > 0)
            .map(([key, label, color]) => (
              <span key={key}>
                <i style={{ background: color }} />
                {label} {t[key]}%
              </span>
            ))}
          {t.divideRate > 0 && <small>最低持仓 {t.minSharing.toLocaleString("en-US")} 枚</small>}
          {t.recipientRate > 0 && <small>收款钱包 {t.recipientAddress || "待填写"}</small>}
          {taxProblem(t) && <small role="alert">{taxProblem(t)}</small>}
        </div>
      )}
      <div className="cat-line">
        <span>防狙击</span>
        <b>{draft.feePlan ? "开启 · 开盘费率较高" : "关闭"}</b>
      </div>
      <div className="cat-line">
        <span>首购金额</span>
        <b>{draft.preSale || "0"} BNB</b>
      </div>
    </>
  );
}
