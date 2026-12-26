import React, { useEffect, useState } from "react";
import type { Plan, SDK, SdkError, Stage, Tx } from "@0xfour/sdk";
import { formatBnb, parseBnb } from "./format.js";
import { COPY, type WidgetLocale } from "./i18n.js";

export type Address = `0x${string}`;

export type Props = {
  sdk: SDK;
  locale?: "zh-CN" | "en";
  theme?: "inherit" | "four" | "light" | "dark";
  onTx?: (tx: Tx) => void;
  onError?: (error: SdkError) => void;
};

export function ZeroXFourCreatePanel(
  p: Props & { onCreated: (token: Address) => void }
): React.ReactElement {
  const locale: WidgetLocale = p.locale ?? "zh-CN";
  const theme = p.theme ?? "inherit";
  const t = COPY[locale];

  // UX-01: strictly empty initial fields — ZERO pre-filled fake tokens, icons, or descriptions.
  const [iconURI, setIconURI] = useState("");
  const [name, setName] = useState("");
  const [symbol, setSymbol] = useState("");
  const [plans, setPlans] = useState<readonly Plan[]>([]);
  const [planId, setPlanId] = useState("");
  const [capInput, setCapInput] = useState("");
  const [stage, setStage] = useState<Stage | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    p.sdk
      .schema()
      .then((res) => {
        if (!active) return;
        setPlans(res.plans);
        if (res.plans[0] && !planId) {
          setPlanId(res.plans[0].planId);
        }
      })
      .catch((err: unknown) => {
        if (!active) return;
        const sdkErr = normalizeErr(err);
        setErrorMsg(t.errors[sdkErr.code] ?? t.errors.rpcUnavailable);
        p.onError?.(sdkErr);
      });
    return () => {
      active = false;
    };
  }, [p.sdk]);

  const selectedPlan = plans.find((pl) => pl.planId === planId);

  async function handleSubmit(ev: React.FormEvent) {
    ev.preventDefault();
    setErrorMsg(null);
    const capWei = parseBnb(capInput);
    if (!selectedPlan || capWei === undefined) {
      const sdkErr: SdkError = { code: "invalidInput", retryable: false };
      setErrorMsg(t.errors.invalidInput);
      p.onError?.(sdkErr);
      return;
    }

    setBusy(true);
    try {
      const result = await p.sdk.create(
        {
          iconURI: iconURI.trim(),
          name: name.trim(),
          symbol: symbol.trim(),
          planId: selectedPlan.planId,
          capWei,
        },
        {
          onProgress: (st) => setStage(st),
        }
      );
      p.onTx?.({ hash: result.hash, block: result.block });
      p.onCreated(result.token);
    } catch (err) {
      const sdkErr = normalizeErr(err);
      setErrorMsg(t.errors[sdkErr.code] ?? t.errors.reverted);
      p.onError?.(sdkErr);
    } finally {
      setBusy(false);
      setStage(null);
    }
  }

  return (
    <div className="of-widget-root" data-of-theme={theme} data-of-locale={locale}>
      <form className="of-panel of-grid" onSubmit={(ev) => void handleSubmit(ev)}>
        <div>
          <h2 className="of-title">{t.createTitle}</h2>
          <p className="of-lede">{t.createLede}</p>
        </div>

        <label className="of-label">
          <span>{t.iconLabel}</span>
          <input
            className="of-input"
            type="url"
            required
            value={iconURI}
            onChange={(e) => setIconURI(e.target.value)}
            placeholder={t.iconPlaceholder}
          />
        </label>

        <div className="of-grid-2">
          <label className="of-label">
            <span>{t.nameLabel}</span>
            <input
              className="of-input"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t.namePlaceholder}
            />
          </label>

          <label className="of-label">
            <span>{t.symbolLabel}</span>
            <input
              className="of-input"
              type="text"
              required
              value={symbol}
              onChange={(e) => setSymbol(e.target.value)}
              placeholder={t.symbolPlaceholder}
            />
          </label>
        </div>

        <div className="of-grid-2">
          <label className="of-label">
            <span>{t.planLabel}</span>
            <select
              className="of-select"
              value={planId}
              onChange={(e) => setPlanId(e.target.value)}
              required
            >
              {plans.length === 0 ? (
                <option value="">--</option>
              ) : (
                plans.map((pl) => (
                  <option key={pl.planId} value={pl.planId}>
                    {pl.planId} ({formatBnb(pl.d)} BNB)
                  </option>
                ))
              )}
            </select>
          </label>

          <label className="of-label">
            <span>{t.capLabel}</span>
            <input
              className="of-input"
              type="text"
              inputMode="decimal"
              required
              value={capInput}
              onChange={(e) => setCapInput(e.target.value)}
              placeholder={t.capPlaceholder}
            />
          </label>
        </div>

        {selectedPlan ? (
          <div className="of-alert" data-tone="neutral">
            {t.planSummary(
              formatBnb(selectedPlan.d),
              selectedPlan.maxParticipants,
              capInput.trim() || formatBnb(selectedPlan.d * 3n)
            )}
          </div>
        ) : null}

        <div className="of-alert" data-tone="warn">
          <strong>{t.createDisclosureTitle}</strong>
          <div>{t.createDisclosureBody}</div>
        </div>

        {stage ? (
          <div className="of-alert" data-tone="neutral">
            {t.stageLabels[stage]}
          </div>
        ) : null}

        {errorMsg ? (
          <div className="of-alert" data-tone="danger" role="alert">
            {errorMsg}
          </div>
        ) : null}

        <button className="of-btn of-btn-primary" type="submit" disabled={busy || !selectedPlan}>
          {busy ? t.creating : t.createButton}
        </button>
      </form>
    </div>
  );
}

function normalizeErr(err: unknown): SdkError {
  if (
    typeof err === "object" &&
    err !== null &&
    typeof (err as SdkError).code === "string" &&
    typeof (err as SdkError).retryable === "boolean"
  ) {
    return err as SdkError;
  }
  return { code: "reverted", retryable: false };
}
