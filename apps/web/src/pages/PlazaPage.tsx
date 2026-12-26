import React, { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { SDK, State } from "@0xfour/sdk";
import { formatBnb, getStatusBadges, shortAddress } from "@0xfour/openfour-widget";
import { MAIN_COPY, type AppLocale } from "../copy.js";

export function PlazaPage({ sdk, locale }: { sdk: SDK; locale: AppLocale }) {
  const t = MAIN_COPY[locale];
  const navigate = useNavigate();
  const [launches, setLaunches] = useState<readonly State[]>([]);
  const [loading, setLoading] = useState(false);
  const [jumpInput, setJumpInput] = useState("");
  const [jumpErr, setJumpErr] = useState<string | null>(null);

  async function refresh() {
    setLoading(true);
    try {
      const items = await sdk.list();
      setLaunches(items);
    } catch {
      setLaunches([]);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
  }, [sdk]);

  function handleJump(ev: React.FormEvent) {
    ev.preventDefault();
    const addr = jumpInput.trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(addr)) {
      setJumpErr(t.jumpInvalid);
      return;
    }
    setJumpErr(null);
    navigate(`/launch/${addr}`);
  }

  return (
    <>
      <section className="hero-card">
        <h1 className="hero-title">{t.heroTitle}</h1>
        <p className="hero-sub">{t.heroSub}</p>
        <div className="row" style={{ justifyContent: "flex-start" }}>
          <Link className="btn btn-primary" to="/create">
            {t.heroCta}
          </Link>
          <Link className="btn" to="/my">
            {t.heroMyCta}
          </Link>
        </div>
      </section>

      <section className="grid-3">
        <div className="card">
          <strong>{t.promise1Title}</strong>
          <div className="muted">{t.promise1Body}</div>
        </div>
        <div className="card">
          <strong>{t.promise2Title}</strong>
          <div className="muted">{t.promise2Body}</div>
        </div>
        <div className="card">
          <strong>{t.promise3Title}</strong>
          <div className="muted">{t.promise3Body}</div>
        </div>
      </section>

      <form className="card" onSubmit={handleJump}>
        <label htmlFor="jump-token">
          <strong>{t.jumpLabel}</strong>
        </label>
        <div className="row">
          <input
            id="jump-token"
            className="input"
            style={{ flex: "1 1 260px" }}
            value={jumpInput}
            onChange={(e) => setJumpInput(e.target.value)}
            placeholder={t.jumpPlaceholder}
          />
          <button className="btn btn-primary" type="submit">
            {t.jumpBtn}
          </button>
        </div>
        {jumpErr ? (
          <div className="pill" data-tone="danger">
            {jumpErr}
          </div>
        ) : null}
      </form>

      <section className="card">
        <div className="row">
          <h2 style={{ margin: 0, fontSize: 18 }}>{t.plazaTitle}</h2>
          <button className="btn" type="button" disabled={loading} onClick={() => void refresh()}>
            {t.plazaRefresh}
          </button>
        </div>

        {launches.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>
            {t.plazaEmpty}
          </p>
        ) : (
          <div className="grid-2">
            {launches.map((item) => {
              const badges = getStatusBadges(item, locale);
              return (
                <div key={item.token} className="card" style={{ background: "var(--bg)" }}>
                  <div className="row">
                    <strong className="mono">{shortAddress(item.token)}</strong>
                    <div className="row">
                      {badges.map((b) => (
                        <span key={b.label} className="pill" data-tone={b.tone}>
                          {b.label}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className="muted">
                    {formatBnb(item.d)} BNB · {item.N} / {item.maxParticipants}
                  </div>
                  <Link className="btn btn-primary" to={`/launch/${item.token}`}>
                    {t.plazaOpenRoom}
                  </Link>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </>
  );
}
