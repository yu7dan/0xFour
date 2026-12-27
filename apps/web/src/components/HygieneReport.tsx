import React from "react";
import type { Hygiene } from "@0xfour/sdk";
import {
  hygieneCoverageText,
  hygieneReasonText,
  hygieneUnknownText,
  isHygieneCodeTranslated,
} from "@0xfour/openfour-widget/copy";

/**
 * Consumer-safe rendering of an SDK `Hygiene` result.
 *
 * The SDK returns stable machine codes; printing them verbatim leaks developer
 * vocabulary into the main user journey. Everything visible here is localized,
 * and the raw codes are kept behind a collapsed "technical detail" disclosure so
 * nothing is hidden from a reviewer who wants to audit the check.
 */
export function HygieneReport({
  hygiene,
  zh,
  busy,
  amberAck,
  onAmberAck,
}: {
  hygiene: Hygiene;
  zh: boolean;
  busy?: boolean;
  amberAck?: boolean;
  onAmberAck?: (value: boolean) => void;
}) {
  const l = (en: string, cn: string) => (zh ? cn : en);
  const locale = zh ? "zh-CN" : "en";

  const tone =
    hygiene.light === "green"
      ? { bg: "var(--gBg)", fg: "var(--good)" }
      : hygiene.light === "amber"
        ? { bg: "var(--warm)", fg: "var(--gold)" }
        : { bg: "var(--red)", fg: "var(--bad)" };

  const title =
    hygiene.light === "green"
      ? l("Green · Fresh address passed privacy checks", "🟢 绿灯 · 全新空白地址体检通过")
      : hygiene.light === "amber"
        ? l("Amber · Privacy caution detected", "🟡 黄灯 · 检测到潜在隐私关联提示")
        : l("Red · Unsafe recipient blocked", "🔴 红灯拦截 · 该地址会破坏隐私断链");

  // For a green result the SDK puts a full localized notice in `reasons`; we render
  // our own locale-correct notice instead so the zh/en switch always applies.
  const reasonCodes = hygiene.light === "green" ? [] : hygiene.reasons;

  const greenNotice =
    hygiene.light === "green"
      ? l(
          `As of block #${hygiene.block.toString()}, no direct link to the original deposit address was found within the checked on-chain scope. This check does not guarantee network-layer anonymity; receiving is gasless, but selling later needs a little BNB — never fund gas from your original deposit wallet.`,
          `截至区块 #${hygiene.block.toString()}，在所检查的链上范围内未发现与原认购地址的直接关联（本检查不代表网络层绝对匿名；收币免 Gas，但日后从该地址转出/卖出仍需少量 BNB，切勿从原认购钱包转入 Gas）。`
        )
      : null;

  const untranslated = [...reasonCodes, ...hygiene.unknown].filter(
    (code) => !isHygieneCodeTranslated(code, locale)
  );

  return (
    <div
      className="hygiene"
      data-light={hygiene.light}
      style={{ padding: 12, borderRadius: 10, fontSize: 12.5, lineHeight: 1.55, background: tone.bg, color: tone.fg }}
    >
      <b>{title}</b>

      {greenNotice && <p style={{ margin: "6px 0 0" }}>{greenNotice}</p>}

      {reasonCodes.length > 0 && (
        <ul className="hygiene-list">
          {reasonCodes.map((code) => (
            <li key={code}>{hygieneReasonText(code, locale)}</li>
          ))}
        </ul>
      )}

      {hygiene.unknown.length > 0 && (
        <div style={{ marginTop: 6 }}>
          <b>{l("Not covered by this check", "本次未覆盖的检查项")}</b>
          <ul className="hygiene-list">
            {hygiene.unknown.map((code) => (
              <li key={code}>{hygieneUnknownText(code, locale)}</li>
            ))}
          </ul>
        </div>
      )}

      <details className="hygiene-detail">
        <summary>{l("Checked scope & technical detail", "检查范围与技术细节")}</summary>
        <div style={{ marginTop: 6 }}>
          <div>
            <b>{l("Anonymity set upper bound", "匿名集理论上界")}</b>: k = {hygiene.k}
          </div>
          <div>
            <b>{l("Checked at block", "检查区块")}</b>: #{hygiene.block.toString()}
          </div>
          <ul className="hygiene-list">
            {hygiene.coverage.map((code) => (
              <li key={code}>{hygieneCoverageText(code, locale)}</li>
            ))}
          </ul>
          <div className="hygiene-raw">
            <b>{l("Raw codes", "原始代码")}</b>:{" "}
            <code>{[...reasonCodes, ...hygiene.unknown, ...hygiene.coverage].join(" · ") || "—"}</code>
          </div>
          {untranslated.length > 0 && (
            <div style={{ marginTop: 4 }}>
              {l(
                "Some codes have no consumer translation yet and are shown in generic form.",
                "部分代码尚无消费级译文，已以通用措辞展示。"
              )}
            </div>
          )}
        </div>
      </details>

      {hygiene.light === "amber" && onAmberAck && (
        <label className="hygiene-ack">
          <input
            type="checkbox"
            disabled={busy}
            style={{ width: "auto" }}
            checked={Boolean(amberAck)}
            onChange={(e) => onAmberAck(e.target.checked)}
          />
          <span>{l("I understand the privacy caution and want to proceed.", "我已知晓上述隐私提示，仍要领到此地址。")}</span>
        </label>
      )}
    </div>
  );
}
