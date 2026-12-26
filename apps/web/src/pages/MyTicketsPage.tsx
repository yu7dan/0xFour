import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import type { Address } from "viem";
import type { SDK, TicketStatus } from "@0xfour/sdk";
import { formatBnb, shortAddress } from "@0xfour/openfour-widget";
import { MAIN_COPY, type AppLocale } from "../copy.js";

export function MyTicketsPage({
  sdk,
  locale,
  account,
}: {
  sdk: SDK;
  locale: AppLocale;
  account?: Address;
}) {
  const t = MAIN_COPY[locale];
  const [records, setRecords] = useState<readonly TicketStatus[]>([]);
  const [busyRefund, setBusyRefund] = useState<string | null>(null);
  const [tokenInput, setTokenInput] = useState("");
  const [codeInput, setCodeInput] = useState("");
  const [unlockState, setUnlockState] = useState<"idle" | "ready" | "spent" | "error">("idle");
  const [unlockToken, setUnlockToken] = useState<string>("");

  useEffect(() => {
    if (!account) {
      setRecords([]);
      return;
    }
    let active = true;
    sdk
      .tickets(account)
      .then((res) => {
        if (active) setRecords(res);
      })
      .catch(() => {
        if (active) setRecords([]);
      });
    return () => {
      active = false;
    };
  }, [sdk, account]);

  async function handleRefund(token: Address) {
    if (!account) return;
    setBusyRefund(token);
    try {
      await sdk.act(token, { refundFor: account });
      const refreshed = await sdk.tickets(account);
      setRecords(refreshed);
    } finally {
      setBusyRefund(null);
    }
  }

  async function handleRecover(ev: React.FormEvent) {
    ev.preventDefault();
    const token = tokenInput.trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(token) || !codeInput.trim()) {
      setUnlockState("error");
      return;
    }
    try {
      const handle = await sdk.recover(token as Address, codeInput);
      try {
        const spent = await sdk.isSpent(handle);
        setUnlockToken(token);
        setUnlockState(spent ? "spent" : "ready");
      } finally {
        sdk.release(handle);
      }
    } catch {
      setUnlockState("error");
    }
  }

  return (
    <>
      <section className="card">
        <h1 style={{ margin: 0, fontSize: 22 }}>{t.myTitle}</h1>
        <p className="muted" style={{ margin: 0 }}>
          {t.mySubtitle}
        </p>
      </section>

      <section className="card">
        <h2 style={{ margin: 0, fontSize: 17 }}>{t.myPublicSection}</h2>
        {!account ? (
          <p className="muted" style={{ margin: 0 }}>
            {t.myConnectHint}
          </p>
        ) : records.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>
            {t.myNoTickets}
          </p>
        ) : (
          <div className="grid-2">
            {records.map((rec) => (
              <div key={`${rec.token}-${rec.index}`} className="card" style={{ background: "var(--bg)" }}>
                <div className="row">
                  <strong className="mono">{shortAddress(rec.token)}</strong>
                  <span className="pill" data-tone="brand">
                    #{rec.index}
                  </span>
                </div>
                <div className="muted">
                  {rec.refundedAs
                    ? `${t.myRefunded} (${rec.refundedAs})`
                    : `${t.myRefundDue}: ${formatBnb(rec.refundDue)} BNB`}
                </div>
                {rec.refundDue > 0n && !rec.refundedAs ? (
                  <button
                    className="btn"
                    type="button"
                    disabled={busyRefund === rec.token}
                    onClick={() => void handleRefund(rec.token)}
                  >
                    {t.myTriggerRefund}
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </section>

      <form className="card" onSubmit={(ev) => void handleRecover(ev)}>
        <h2 style={{ margin: 0, fontSize: 17 }}>{t.myRecoverSection}</h2>
        <label>
          <div className="muted">{t.myTokenLabel}</div>
          <input
            className="input"
            value={tokenInput}
            onChange={(e) => setTokenInput(e.target.value)}
            placeholder="0x..."
          />
        </label>
        <label>
          <div className="muted">{t.myCodeLabel}</div>
          <input
            className="input"
            type="password"
            autoComplete="off"
            value={codeInput}
            onChange={(e) => setCodeInput(e.target.value)}
            placeholder={t.myCodePlaceholder}
          />
        </label>
        <button className="btn btn-primary" type="submit">
          {t.myUnlockBtn}
        </button>

        {unlockState === "ready" ? (
          <div className="card" style={{ background: "var(--bg)" }}>
            <div className="pill" data-tone="success">
              {t.myUnlockedReady}
            </div>
            <Link className="btn btn-primary" to={`/launch/${unlockToken}`}>
              {t.myGoClaimBtn}
            </Link>
          </div>
        ) : null}

        {unlockState === "spent" ? (
          <div className="pill" data-tone="warn">
            {t.myUnlockedSpent}
          </div>
        ) : null}

        {unlockState === "error" ? (
          <div className="pill" data-tone="danger">
            {t.myInvalidRecover}
          </div>
        ) : null}
      </form>
    </>
  );
}
