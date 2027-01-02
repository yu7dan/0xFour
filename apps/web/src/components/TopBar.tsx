import { useEffect, useRef, useState } from "react";
import { isAddressEqual } from "viem";
import { useTradingAccount } from "./TradingAccount.js";
import { Icon } from "./UI.js";
import { short } from "./SpotShared.js";
import { displayBNB } from "../lib/portfolio.ts";

export function TopBar({
  activeRoute,
  openLogin,
}: {
  activeRoute: string;
  openLogin: () => void;
}) {
  const {
    session,
    member,
    activities,
    signing,
    accountWallets = [],
    walletBalances = {},
    switchAccountWallet,
  } = useTradingAccount();
  const menuRef = useRef<HTMLDivElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const pendingCount = activities.filter((a) => a.status === "pending").length;
  const needsReview = activities.some((a) => a.status === "review");
  const visibleWallets = accountWallets.filter((w) => !w.hidden);
  const canQuickSwitch = !!session && visibleWallets.length > 1 && !!switchAccountWallet;

  useEffect(() => {
    if (!menuOpen) return;
    function onPointerDown(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    }
    function onEsc(e: KeyboardEvent) {
      if (e.key === "Escape") setMenuOpen(false);
    }
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onEsc);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onEsc);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (!canQuickSwitch || signing) setMenuOpen(false);
  }, [canQuickSwitch, signing]);

  return (
    <div className="account-tools">
          {session || member ? (
            <div className="cat-wallet-pill" ref={menuRef}>
              <a className="cat-cta" href="#/wallet" aria-current={activeRoute === "wallet" ? "page" : undefined}>
                <Icon name="wallet" size={16} />
                {session ? short(session.account) : "我的资产"}
                {pendingCount > 0 ? " · 确认中" : needsReview ? " · 待核对" : ""}
              </a>
              {canQuickSwitch && (
                <button
                  type="button"
                  className="cat-wallet-caret"
                  aria-label="切换交易钱包"
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  disabled={signing || switching}
                  onClick={() => setMenuOpen((v) => !v)}
                >
                  <Icon name="chevron-down" size={15} />
                </button>
              )}
              {menuOpen && canQuickSwitch && session && (
                <div className="cat-wallet-menu" role="menu" aria-label="快速切换交易钱包">
                  <small>快速切换内置钱包</small>
                  {visibleWallets.map((w) => {
                    const current = isAddressEqual(w.address, session.account);
                    const balance = walletBalances[w.address.toLowerCase()];
                    return (
                      <button
                        key={w.address}
                        type="button"
                        role="menuitemradio"
                        aria-checked={current}
                        disabled={signing || switching || current}
                        onClick={async () => {
                          setSwitching(true);
                          setMenuOpen(false);
                          try {
                            await switchAccountWallet(w.index);
                          } finally {
                            setSwitching(false);
                          }
                        }}
                      >
                        <span>
                          <b>{w.alias}</b>
                          <code>{short(w.address)}</code>
                          <small>{balance === undefined ? "余额待读取" : `约 ${displayBNB(balance)} BNB`}</small>
                        </span>
                        {current && <Icon name="check" size={14} />}
                      </button>
                    );
                  })}
                  <a href="#/wallet" onClick={() => setMenuOpen(false)}>
                    管理全部钱包与隐私充提 <Icon name="arrow-right" size={13} />
                  </a>
                </div>
              )}
            </div>
          ) : (
            <button
              className="connect cat-login-trigger"
              aria-haspopup="dialog"
              onClick={openLogin}
            >
              登录
            </button>
          )}
    </div>
  );
}
