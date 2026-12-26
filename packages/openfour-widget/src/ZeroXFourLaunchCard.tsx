import React, { useEffect, useRef, useState } from "react";
import type {
  Hygiene,
  LocalHandle,
  RecoveryCode,
  RelayRequest,
  SdkError,
  Stage,
  State,
} from "@0xfour/sdk";
import { formatBnb, formatTokenAmount, shortAddress } from "./format.js";
import { COPY, getStatusBadges, type WidgetLocale } from "./i18n.js";
import type { Address, Props } from "./ZeroXFourCreatePanel.js";

export function ZeroXFourLaunchCard(
  p: Props & { token: Address }
): React.ReactElement {
  const locale: WidgetLocale = p.locale ?? "zh-CN";
  const theme = p.theme ?? "inherit";
  const t = COPY[locale];

  const [state, setState] = useState<State | null>(null);
  const [stage, setStage] = useState<Stage | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Join track (in-memory LocalHandle only — NEVER persisted to localStorage)
  const [pendingTicket, setPendingTicket] = useState<LocalHandle | null>(null);
  const [generatedBackup, setGeneratedBackup] = useState<RecoveryCode>("");
  const [confirmInput, setConfirmInput] = useState("");
  const [backupConfirmed, setBackupConfirmed] = useState(false);
  const [copied, setCopied] = useState(false);

  // Refund fallback input
  const [refundAddr, setRefundAddr] = useState("");

  // Independent 0-BNB Claim track (does NOT require original wallet A)
  const [claimCode, setClaimCode] = useState("");
  const [recipient, setRecipient] = useState("");
  const [hygiene, setHygiene] = useState<Hygiene | null>(null);
  const [checkingHygiene, setCheckingHygiene] = useState(false);
  const [ackRisk, setAckRisk] = useState(false);
  const [cachedRequest, setCachedRequest] = useState<RelayRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const unsub = p.sdk.watch(
      p.token,
      (nextState) => {
        setState(nextState);
      },
      (err) => {
        setErrorMsg(t.errors[err.code] ?? t.errors.rpcUnavailable);
        p.onError?.(err);
      }
    );
    return () => {
      unsub();
    };
  }, [p.sdk, p.token]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  function handleSdkError(err: unknown) {
    const sdkErr = normalizeErr(err);
    setErrorMsg(t.errors[sdkErr.code] ?? t.errors.reverted);
    p.onError?.(sdkErr);
  }

  async function handlePrepare() {
    setErrorMsg(null);
    setSuccessMsg(null);
    setBusy(true);
    try {
      if (pendingTicket) {
        p.sdk.release(pendingTicket);
      }
      const { ticket, backup } = await p.sdk.prepare(p.token);
      setPendingTicket(ticket);
      setGeneratedBackup(backup);
      setConfirmInput("");
      setBackupConfirmed(false);
      setCopied(false);
    } catch (err) {
      handleSdkError(err);
    } finally {
      setBusy(false);
    }
  }

  async function handleCopyBackup() {
    if (!generatedBackup) return;
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      try {
        await navigator.clipboard.writeText(generatedBackup);
        setCopied(true);
      } catch {
        // Ignore clipboard denial cleanly.
      }
    }
  }

  function handleDownloadReceipt() {
    if (!generatedBackup || typeof document === "undefined" || typeof Blob === "undefined") return;
    const text = [
      "0xFour One-Time Recovery Receipt",
      `Token: ${p.token}`,
      `RecoveryCode: ${generatedBackup}`,
      "",
      t.recoveryWarning,
    ].join("\n");
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `0xfour-recovery-${p.token.slice(2, 8)}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function handleConfirmBackup() {
    if (!pendingTicket) return;
    setErrorMsg(null);
    try {
      p.sdk.confirmBackup(pendingTicket, confirmInput);
      setBackupConfirmed(true);
    } catch (err) {
      setBackupConfirmed(false);
      handleSdkError(err);
    }
  }

  async function handleJoin() {
    if (!pendingTicket) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    setBusy(true);
    try {
      const tx = await p.sdk.join(p.token, pendingTicket, {
        onProgress: (st) => setStage(st),
      });
      p.onTx?.(tx);
      setSuccessMsg(`${t.txSuccess}: ${shortAddress(tx.hash)}`);
    } catch (err) {
      handleSdkError(err);
    } finally {
      setBusy(false);
      setStage(null);
    }
  }

  function handleReleasePending() {
    if (pendingTicket) {
      p.sdk.release(pendingTicket);
      setPendingTicket(null);
    }
    setGeneratedBackup("");
    setConfirmInput("");
    setBackupConfirmed(false);
  }

  async function handleAct(action: "finalize" | "cancelExpired" | { refundFor: Address }) {
    setErrorMsg(null);
    setSuccessMsg(null);
    setBusy(true);
    try {
      const tx = await p.sdk.act(p.token, action, {
        onProgress: (st) => setStage(st),
      });
      p.onTx?.(tx);
      setSuccessMsg(`${t.txSuccess}: ${shortAddress(tx.hash)}`);
    } catch (err) {
      handleSdkError(err);
    } finally {
      setBusy(false);
      setStage(null);
    }
  }

  async function handleCheckHygiene() {
    if (!recipient.trim()) return;
    setErrorMsg(null);
    setCheckingHygiene(true);
    try {
      const res = await p.sdk.hygiene(p.token, recipient.trim() as Address);
      setHygiene(res);
      setAckRisk(false);
      setCachedRequest(null);
    } catch (err) {
      handleSdkError(err);
    } finally {
      setCheckingHygiene(false);
    }
  }

  async function handleClaim(mode: "relay" | "direct") {
    setErrorMsg(null);
    setSuccessMsg(null);
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);

    let recovered: LocalHandle | null = null;
    try {
      let req = cachedRequest;
      if (!req) {
        recovered = await p.sdk.recover(p.token, claimCode, { signal: controller.signal });
        req = await p.sdk.prove(recovered, recipient.trim() as Address, {
          signal: controller.signal,
          onProgress: (st) => setStage(st),
        });
        setCachedRequest(req);
      }

      const tx = await p.sdk.submit(req, mode, ackRisk, {
        signal: controller.signal,
        onProgress: (st) => setStage(st),
      });
      p.onTx?.(tx);
      setSuccessMsg(`${t.claimSuccess} (${shortAddress(tx.hash)})`);
      setCachedRequest(null);
    } catch (err) {
      handleSdkError(err);
    } finally {
      if (recovered) {
        p.sdk.release(recovered);
      }
      abortRef.current = null;
      setBusy(false);
      setStage(null);
    }
  }

  const badges = state ? getStatusBadges(state, locale) : [];
  const canRelay =
    Boolean(claimCode.trim()) &&
    Boolean(recipient.trim()) &&
    hygiene !== null &&
    hygiene.light !== "red" &&
    (hygiene.light === "green" || ackRisk);

  const canDirect =
    Boolean(claimCode.trim()) &&
    Boolean(recipient.trim()) &&
    hygiene !== null &&
    hygiene.light !== "red" &&
    ackRisk;

  return (
    <div className="of-widget-root" data-of-theme={theme} data-of-locale={locale}>
      <div className="of-panel of-grid">
        <div className="of-row">
          <div>
            <h2 className="of-title">{t.launchTitle}</h2>
            <div className="of-lede">{shortAddress(p.token)}</div>
          </div>
          <div className="of-row">
            {badges.map((b) => (
              <span key={b.label} className="of-badge" data-tone={b.tone}>
                {b.label}
              </span>
            ))}
          </div>
        </div>

        {state?.stale ? (
          <div className="of-alert" data-tone="warn">
            {t.staleBanner}
          </div>
        ) : null}

        {state?.paused ? (
          <div className="of-alert" data-tone="danger">
            {t.pausedBanner}
          </div>
        ) : null}

        {state ? (
          <div className="of-grid-2">
            <div className="of-alert">
              <div>{t.ticketSize}</div>
              <strong>{formatBnb(state.d)} BNB</strong>
            </div>
            <div className="of-alert">
              <div>{t.participants}</div>
              <strong>
                {state.N} / {state.maxParticipants}
              </strong>
            </div>
            <div className="of-alert">
              <div>{t.budgetCap}</div>
              <strong>{formatBnb(state.capWei)} BNB</strong>
            </div>
            <div className="of-alert">
              <div>{state.poolStatus === "Cancelled" ? t.perTicketRefund : t.perTicketTokens}</div>
              <strong>
                {state.poolStatus === "Cancelled"
                  ? `${formatBnb(state.r)} BNB`
                  : formatTokenAmount(state.q)}
              </strong>
            </div>
          </div>
        ) : null}

        {state && state.N < 3 && (state.poolStatus === "Open" || state.poolStatus === "Upcoming") ? (
          <div className="of-alert" data-tone="warn">
            {t.minParticipantsHint}
          </div>
        ) : null}

        {/* Stage 1: Join Flow */}
        {state && (state.poolStatus === "Open" || state.poolStatus === "Upcoming") ? (
          <section className="of-grid">
            <strong>{t.joinSectionTitle}</strong>
            {!generatedBackup ? (
              <button
                type="button"
                className="of-btn of-btn-primary"
                disabled={busy || state.paused || state.stale}
                onClick={() => void handlePrepare()}
              >
                {t.generateCodeBtn}
              </button>
            ) : (
              <div className="of-grid">
                <div className="of-alert" data-tone="warn">
                  {t.recoveryWarning}
                </div>
                <div className="of-code" data-testid="of-recovery-code">
                  {generatedBackup}
                </div>
                <div className="of-row">
                  <button type="button" className="of-btn" onClick={() => void handleCopyBackup()}>
                    {copied ? t.copiedCodeBtn : t.copyCodeBtn}
                  </button>
                  <button type="button" className="of-btn" onClick={handleDownloadReceipt}>
                    {t.downloadReceiptBtn}
                  </button>
                  <button type="button" className="of-btn" onClick={handleReleasePending}>
                    {t.releaseBtn}
                  </button>
                </div>

                <label className="of-label">
                  <span>{t.confirmCodeLabel}</span>
                  <input
                    className="of-input"
                    type="text"
                    value={confirmInput}
                    onChange={(e) => {
                      setConfirmInput(e.target.value);
                      setBackupConfirmed(false);
                    }}
                    placeholder={t.confirmCodePlaceholder}
                  />
                </label>

                <div className="of-row">
                  <button
                    type="button"
                    className="of-btn"
                    disabled={busy || !confirmInput.trim()}
                    onClick={handleConfirmBackup}
                  >
                    {t.confirmCodeBtn}
                  </button>
                  <button
                    type="button"
                    className="of-btn of-btn-primary"
                    disabled={
                      busy ||
                      !backupConfirmed ||
                      state.poolStatus !== "Open" ||
                      state.paused ||
                      state.stale
                    }
                    onClick={() => void handleJoin()}
                  >
                    {t.joinBtn}
                  </button>
                </div>

                {backupConfirmed ? (
                  <div className="of-alert" data-tone="success">
                    {t.backupVerified}
                  </div>
                ) : null}
              </div>
            )}
          </section>
        ) : null}

        {/* Permissionless settlement & refund fallbacks */}
        {state &&
        (state.poolStatus === "AwaitingSettlement" ||
          state.poolStatus === "Cancelled" ||
          (state.poolStatus === "Settled" && state.r > 0n)) ? (
          <section className="of-grid">
            <strong>{t.settlementSectionTitle}</strong>
            <div className="of-row">
              {state.poolStatus === "AwaitingSettlement" ? (
                <>
                  <button
                    type="button"
                    className="of-btn of-btn-primary"
                    disabled={busy || state.stale}
                    onClick={() => void handleAct("finalize")}
                  >
                    {t.finalizeBtn}
                  </button>
                  <button
                    type="button"
                    className="of-btn"
                    disabled={busy || state.stale}
                    onClick={() => void handleAct("cancelExpired")}
                  >
                    {t.cancelExpiredBtn}
                  </button>
                </>
              ) : null}
            </div>

            {(state.poolStatus === "Cancelled" || state.r > 0n) ? (
              <div className="of-grid">
                <label className="of-label">
                  <span>{t.refundInputLabel}</span>
                  <input
                    className="of-input"
                    type="text"
                    value={refundAddr}
                    onChange={(e) => setRefundAddr(e.target.value)}
                    placeholder="0x..."
                  />
                </label>
                <button
                  type="button"
                  className="of-btn"
                  disabled={busy || !refundAddr.trim() || state.stale}
                  onClick={() => void handleAct({ refundFor: refundAddr.trim() as Address })}
                >
                  {t.refundBtn}
                </button>
              </div>
            ) : null}
          </section>
        ) : null}

        {/* Stage 2: Independent 0-BNB Claim Flow */}
        {state && state.poolStatus === "Settled" ? (
          <section className="of-grid">
            <strong>{t.claimSectionTitle}</strong>

            <div className="of-alert">
              <strong>{t.freshAddressGuideTitle}</strong>
              <div>{t.freshAddressGuideBody}</div>
            </div>

            <label className="of-label">
              <span>{t.claimCodeLabel}</span>
              <input
                className="of-input"
                type="password"
                autoComplete="off"
                value={claimCode}
                onChange={(e) => {
                  setClaimCode(e.target.value);
                  setCachedRequest(null);
                }}
                placeholder={t.claimCodePlaceholder}
              />
            </label>

            <label className="of-label">
              <span>{t.recipientLabel}</span>
              <input
                className="of-input"
                type="text"
                autoComplete="off"
                value={recipient}
                onChange={(e) => {
                  setRecipient(e.target.value);
                  setHygiene(null);
                  setCachedRequest(null);
                }}
                placeholder={t.recipientPlaceholder}
              />
            </label>

            <button
              type="button"
              className="of-btn"
              disabled={checkingHygiene || !recipient.trim()}
              onClick={() => void handleCheckHygiene()}
            >
              {checkingHygiene ? t.checkingHygiene : t.checkHygieneBtn}
            </button>

            {hygiene ? (
              <div
                className="of-alert"
                data-tone={
                  hygiene.light === "red"
                    ? "danger"
                    : hygiene.light === "amber"
                      ? "warn"
                      : "success"
                }
              >
                <strong>
                  {hygiene.light === "red"
                    ? t.hygieneRedTitle
                    : hygiene.light === "amber"
                      ? t.hygieneAmberTitle
                      : t.hygieneGreenTitle}
                </strong>
                <div>
                  #{hygiene.block.toString()} · k={hygiene.k}
                </div>
                {hygiene.reasons.map((r) => (
                  <div key={r}>{t.hygieneReasons[r] ?? r}</div>
                ))}
              </div>
            ) : null}

            {hygiene && hygiene.light !== "red" ? (
              <label className="of-row">
                <input
                  type="checkbox"
                  checked={ackRisk}
                  onChange={(e) => setAckRisk(e.target.checked)}
                />
                <span>{t.acknowledgeRiskLabel}</span>
              </label>
            ) : null}

            <div className="of-row">
              <button
                type="button"
                className="of-btn of-btn-primary"
                disabled={busy || !canRelay}
                onClick={() => void handleClaim("relay")}
              >
                {t.proveAndRelayBtn}
              </button>
              <button
                type="button"
                className="of-btn"
                disabled={busy || !canDirect}
                onClick={() => void handleClaim("direct")}
              >
                {t.directSelfPayBtn}
              </button>
              {busy && abortRef.current ? (
                <button
                  type="button"
                  className="of-btn"
                  onClick={() => abortRef.current?.abort()}
                >
                  {t.cancelOpBtn}
                </button>
              ) : null}
            </div>
          </section>
        ) : null}

        {/* Verified Post-Claim Route (NEVER shown on Cancelled or MigratePending) */}
        {state?.route && state.poolStatus === "Settled" && state.vaultPhase !== "MigratePending" ? (
          <a
            className="of-btn of-btn-primary"
            href={state.route.url}
            target="_blank"
            rel="noopener noreferrer"
          >
            {state.route.kind === "pcsV2" ? t.routePcsBtn : t.routeFourBtn}
          </a>
        ) : null}

        {stage ? (
          <div className="of-alert" data-tone="neutral">
            {t.stageLabels[stage]}
          </div>
        ) : null}

        {successMsg ? (
          <div className="of-alert" data-tone="success">
            {successMsg}
          </div>
        ) : null}

        {errorMsg ? (
          <div className="of-alert" data-tone="danger" role="alert">
            {errorMsg}
          </div>
        ) : null}
      </div>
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
