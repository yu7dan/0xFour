import { useEffect, useMemo, useState } from "react";
import { Link, Route, Routes, useLocation } from "react-router-dom";
import type { Address, WalletClient } from "viem";
import type { SDK } from "@0xfour/sdk";
import { shortAddress } from "@0xfour/openfour-widget";
import { MAIN_COPY, type AppLocale, type AppTheme } from "./copy.js";
import { buildWebSdk, connectBrowserWallet, loadWebConfig } from "./sdk-context.js";
import { PlazaPage } from "./pages/PlazaPage.js";
import { CreatePage } from "./pages/CreatePage.js";
import { LaunchPage } from "./pages/LaunchPage.js";
import { MyTicketsPage } from "./pages/MyTicketsPage.js";
import { VerifyPage } from "./pages/VerifyPage.js";

export function App({ injectedSdk }: { injectedSdk?: SDK }) {
  const location = useLocation();
  const [locale, setLocale] = useState<AppLocale>(() => {
    if (typeof window !== "undefined") {
      const q = new URLSearchParams(window.location.search).get("lang");
      if (q === "en" || q === "zh-CN") return q;
    }
    return "zh-CN";
  });
  const [theme, setTheme] = useState<AppTheme>(() => {
    if (typeof window !== "undefined") {
      const q = new URLSearchParams(window.location.search).get("theme");
      if (q === "light" || q === "dark") return q;
    }
    return "dark";
  });
  const [account, setAccount] = useState<Address | undefined>(undefined);
  const [walletChainId, setWalletChainId] = useState<number | undefined>(undefined);
  const [wallet, setWallet] = useState<WalletClient | undefined>(undefined);

  const cfg = useMemo(() => loadWebConfig(), []);
  const sdk = useMemo(() => injectedSdk ?? buildWebSdk(cfg, wallet), [injectedSdk, cfg, wallet]);
  const t = MAIN_COPY[locale];

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.setAttribute("data-theme", theme);
      document.documentElement.lang = locale;
    }
  }, [theme, locale]);

  async function handleConnect() {
    try {
      const res = await connectBrowserWallet();
      setAccount(res.account);
      setWalletChainId(res.chainId);
      setWallet(res.wallet);
    } catch {
      // Wallet unavailable or rejected.
    }
  }

  function handleDisconnect() {
    setAccount(undefined);
    setWalletChainId(undefined);
    setWallet(undefined);
  }

  return (
    <div className="app-shell" data-theme={theme} data-locale={locale}>
      <header className="app-header">
        <div className="header-inner">
          <Link className="brand-link" to="/">
            <span className="brand-mark">0x4</span>
            <span>0xFour</span>
          </Link>

          <nav className="nav-links" aria-label="Main Navigation">
            <Link className="nav-link" to="/" aria-current={location.pathname === "/" ? "page" : undefined}>
              {t.navPlaza}
            </Link>
            <Link className="nav-link" to="/create" aria-current={location.pathname === "/create" ? "page" : undefined}>
              {t.navCreate}
            </Link>
            <Link className="nav-link" to="/my" aria-current={location.pathname === "/my" ? "page" : undefined}>
              {t.navMy}
            </Link>
          </nav>

          <div className="header-controls">
            <button
              className="btn"
              type="button"
              onClick={() => setLocale((prev) => (prev === "zh-CN" ? "en" : "zh-CN"))}
            >
              {locale === "zh-CN" ? "EN" : "中文"}
            </button>
            <button
              className="btn"
              type="button"
              onClick={() => setTheme((prev) => (prev === "dark" ? "light" : "dark"))}
            >
              {theme === "dark" ? t.themeLight : t.themeDark}
            </button>
            {account ? (
              <button className="btn" type="button" onClick={handleDisconnect}>
                {shortAddress(account)} · {t.disconnectWallet}
              </button>
            ) : (
              <button className="btn btn-primary" type="button" onClick={() => void handleConnect()}>
                {t.connectWallet}
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="app-main">
        <div className="provenance-bar">
          <span>{t.provenanceBanner}</span>
          {walletChainId !== undefined && walletChainId !== cfg.chainId ? (
            <span className="pill" data-tone="danger">
              {t.wrongNetwork}
            </span>
          ) : null}
        </div>

        <Routes>
          <Route path="/" element={<PlazaPage sdk={sdk} locale={locale} />} />
          <Route path="/create" element={<CreatePage sdk={sdk} locale={locale} theme={theme} />} />
          <Route path="/launch/:token" element={<LaunchPage sdk={sdk} locale={locale} theme={theme} />} />
          <Route path="/my" element={<MyTicketsPage sdk={sdk} locale={locale} account={account} />} />
          <Route path="/verify/:token" element={<VerifyPage sdk={sdk} locale={locale} />} />
        </Routes>
      </main>

      <footer className="app-footer">{t.footerNote}</footer>
    </div>
  );
}
