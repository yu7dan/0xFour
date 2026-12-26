import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import type { Address } from "viem";
import type { Ledger, SDK } from "@0xfour/sdk";
import { formatBnb, formatTokenAmount } from "@0xfour/openfour-widget";
import { VERIFY_COPY, type AppLocale } from "../copy.js";

interface AuditResult {
  block: bigint;
  ledger?: Ledger;
  coverage: string[];
  checks: readonly { id: string; ok: boolean; evidence: string[] }[];
}

export function VerifyPage({ sdk, locale }: { sdk: SDK; locale: AppLocale }) {
  const { token } = useParams<{ token: string }>();
  const t = VERIFY_COPY[locale];
  const [audit, setAudit] = useState<AuditResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  async function runAudit() {
    if (!token || !/^0x[0-9a-fA-F]{40}$/.test(token)) {
      setFailed(true);
      return;
    }
    setLoading(true);
    setFailed(false);
    try {
      const res = await sdk.verify(token as Address);
      setAudit(res);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void runAudit();
  }, [sdk, token]);

  return (
    <>
      <section className="card">
        <div className="row">
          <div>
            <h1 style={{ margin: 0, fontSize: 22 }}>{t.title}</h1>
            <p className="muted" style={{ margin: "6px 0 0" }}>
              {t.subtitle}
            </p>
          </div>
          <div className="row">
            {token ? (
              <Link className="btn" to={`/launch/${token}`}>
                {t.backToLaunch}
              </Link>
            ) : null}
            <button className="btn btn-primary" type="button" disabled={loading} onClick={() => void runAudit()}>
              {t.runAudit}
            </button>
          </div>
        </div>
        <div className="pill" data-tone="warn">
          {t.noPairingNotice}
        </div>
      </section>

      {failed ? (
        <section className="card">
          <div className="pill" data-tone="danger">
            {t.failedLoad}
          </div>
        </section>
      ) : null}

      {audit ? (
        <>
          <section className="grid-2">
            <div className="card">
              <div className="muted">{t.blockChecked}</div>
              <strong className="mono">#{audit.block.toString()}</strong>
            </div>
            <div className="card">
              <div className="muted">{t.anonymityUpperBound}</div>
              <strong className="mono">k = {audit.ledger?.N ?? 0}</strong>
            </div>
          </section>

          {audit.ledger ? (
            <section className="card">
              <h2 style={{ margin: 0, fontSize: 17 }}>{t.ledgerTitle}</h2>
              <div className="grid-2">
                <div className="muted">D (Total Deposited): {formatBnb(audit.ledger.D)} BNB</div>
                <div className="muted">P (Net Spent): {formatBnb(audit.ledger.P)} BNB</div>
                <div className="muted">T (Tokens Acquired): {formatTokenAmount(audit.ledger.T)}</div>
                <div className="muted">q (Per Ticket): {formatTokenAmount(audit.ledger.q)}</div>
                <div className="muted">
                  Refunds (paid / due / dustB): {formatBnb(audit.ledger.paidRefund)} /{" "}
                  {formatBnb(audit.ledger.dueRefund)} / {audit.ledger.dustBNB.toString()} wei
                </div>
                <div className="muted">
                  Claims (claimed / unclaimed / dustT): {formatTokenAmount(audit.ledger.claimed)} /{" "}
                  {formatTokenAmount(audit.ledger.unclaimed)} / {audit.ledger.dustToken.toString()} wei
                </div>
              </div>
            </section>
          ) : null}

          <section className="card">
            <h2 style={{ margin: 0, fontSize: 17 }}>{t.checksTitle}</h2>
            {audit.checks.map((chk) => (
              <div key={chk.id} className="row" style={{ borderBottom: "1px solid var(--border)", paddingBottom: 8 }}>
                <strong className="mono">{chk.id}</strong>
                <span className="pill" data-tone={chk.ok ? "success" : "danger"}>
                  {chk.ok ? "PASS" : "FAIL"}
                </span>
                <div className="muted mono" style={{ width: "100%" }}>
                  {chk.evidence.join(" · ")}
                </div>
              </div>
            ))}
          </section>

          <section className="card">
            <h2 style={{ margin: 0, fontSize: 17 }}>{t.coverageTitle}</h2>
            <div className="muted mono">{audit.coverage.join(" | ")}</div>
          </section>
        </>
      ) : null}

      <section className="card">
        <h2 style={{ margin: 0, fontSize: 17 }}>{t.groth16Title}</h2>
        <p className="muted" style={{ margin: 0 }}>
          {t.groth16Body}
        </p>
      </section>
    </>
  );
}
