import { useEffect, useRef, useState, type FormEvent } from "react";
import { isAddress, isAddressEqual } from "viem";
import { reviewMode } from "../lib/review.js";
import { useTradingAccount } from "./TradingAccount.js";
import { Icon } from "./UI.js";
import { short, tokenUrl } from "./SpotShared.js";
import { clearRecent, rememberSearch, useRecent } from "../lib/recent.ts";
import { displayBNB } from "../lib/portfolio.ts";

export function TopBar({
  query,
  search,
  submit,
  activeRoute,
  openLogin,
}: {
  query: string;
  search: (v: string) => void;
  submit: (e: FormEvent) => void;
  activeRoute: "market" | "watch" | "issue" | "wallet" | "token";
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
  const inputRef = useRef<HTMLInputElement>(null);
  const [focused, focus] = useState(false);
  const recent = useRecent();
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

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (
        e.key === "/" &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement)
      ) {
        e.preventDefault();
        inputRef.current?.focus();
      } else if (e.key === "Escape" && document.activeElement === inputRef.current) {
        if (query) search("");
        inputRef.current?.blur();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [query, search]);

  return (
    <>
      {reviewMode && (
        <div className="cat-review">
          <strong>内部预览</strong>可登录看行情。请勿充值，交易和发行已关闭。
        </div>
      )}
      <div className="cat-bar">
        <div>
          <a className="cat-brand" href="#/" onClick={() => search("")}>
            <img className="cat-brand-mark" src="/brand/cat-logo.png" alt="" width="36" height="36" />
            0xcat
          </a>
          <a
            href="#/"
            aria-current={activeRoute === "market" ? "page" : undefined}
            onClick={() => search("")}
          >
            市场
          </a>
          <a
            href="#/watch"
            aria-current={activeRoute === "watch" ? "page" : undefined}
            onClick={() => search("")}
          >
            自选
          </a>
          <a href="#/issue" aria-current={activeRoute === "issue" ? "page" : undefined}>
            发币
          </a>
          <form onSubmit={(event) => {
            rememberSearch(query);
            inputRef.current?.blur();
            focus(false);
            submit(event);
          }} onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) focus(false);
          }} onKeyDown={(event) => {
            if (event.key === "Escape") focus(false);
          }}>
            <Icon name="search" />
            <input
              ref={inputRef}
              type="search"
              aria-label="搜索"
              placeholder="搜索代币或粘贴合约地址"
              autoComplete="off"
              onFocus={() => focus(true)}
              value={query}
              onChange={(e) => search(e.target.value)}
            />
            {isAddress(query.trim()) ? (
              <button>
                查询 <Icon name="arrow-right" />
              </button>
            ) : (
              !query && <kbd className="cat-kbd" aria-hidden>/</kbd>
            )}
            {focused && !query && (
              <div className="cat-recent" onMouseDown={(e) => e.preventDefault()}>
                <div className="cat-line">
                  <small>仅在当前页面记住浏览和搜索</small>
                  <button type="button" onClick={() => clearRecent(!recent.enabled)}>{recent.enabled ? "关闭记录" : "开启记录"}</button>
                </div>
                {!!recent.searches.length && <div className="cat-recent-queries">
                  {recent.searches.map((q) => <button type="button" key={q} onClick={() => {
                    search(q);
                    focus(false);
                    inputRef.current?.blur();
                    if (isAddress(q)) location.hash = tokenUrl(q);
                    else location.hash = "#/";
                  }}><bdi>{q}</bdi></button>)}
                </div>}
                {recent.visits.map(({ address, symbol, name }) => (
                  <a key={address} href={tokenUrl(address)} onClick={() => { inputRef.current?.blur(); focus(false); }}>
                    <bdi>{symbol || name}</bdi><small>{short(address)}</small>
                  </a>
                ))}
                {(recent.visits.length > 0 || recent.searches.length > 0) &&
                  <button type="button" onClick={() => clearRecent()}>清空浏览和搜索</button>}
              </div>
            )}
          </form>
          <span>
            <Icon name="bnb" />
            BSC 主网
          </span>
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
              className="cat-cta cat-login-trigger"
              aria-haspopup="dialog"
              onClick={openLogin}
            >
              登录
            </button>
          )}
        </div>
      </div>
    </>
  );
}

export function MobileTabBar({
  activeRoute,
  clearSearch,
}: {
  activeRoute: "market" | "watch" | "issue" | "wallet" | "token";
  clearSearch: () => void;
}) {
  const { activities } = useTradingAccount();
  const hasPending = activities.some((a) => a.status === "pending" || a.status === "review");
  return (
    <nav className="cat-tabbar" aria-label="快捷导航">
      <a
        href="#/"
        aria-current={activeRoute === "market" || activeRoute === "token" ? "page" : undefined}
        onClick={clearSearch}
      >
        <Icon name="activity" size={18} />
        <span>行情</span>
      </a>
      <a
        href="#/watch"
        aria-current={activeRoute === "watch" ? "page" : undefined}
        onClick={clearSearch}
      >
        <Icon name="star" size={18} />
        <span>自选</span>
      </a>
      <a href="#/issue" aria-current={activeRoute === "issue" ? "page" : undefined}>
        <Icon name="rocket" size={18} />
        <span>发币</span>
      </a>
      <a href="#/wallet" aria-current={activeRoute === "wallet" ? "page" : undefined}>
        <Icon name="wallet" size={18} />
        <span>资产{hasPending ? "·" : ""}</span>
      </a>
    </nav>
  );
}
