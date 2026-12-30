import { useEffect, useRef, type FormEvent } from "react";
import { isAddress } from "viem";
import { reviewMode } from "../lib/review.js";
import { useTradingAccount } from "./TradingAccount.js";
import { Icon } from "./UI.js";
import { short } from "./SpotShared.js";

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
  const { session, member, activities } = useTradingAccount();
  const inputRef = useRef<HTMLInputElement>(null);
  const pendingCount = activities.filter((a) => a.status === "pending").length;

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
            <img src="/orbit-cat.svg" alt="" width="36" height="36" />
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
          <form onSubmit={submit}>
            <Icon name="search" />
            <input
              ref={inputRef}
              type="search"
              aria-label="搜索"
              placeholder="搜索代币或粘贴合约地址"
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
          </form>
          <span>
            <Icon name="bnb" />
            BSC 主网
          </span>
          {session || member ? (
            <a className="cat-cta" href="#/wallet" aria-current={activeRoute === "wallet" ? "page" : undefined}>
              <Icon name="wallet" size={16} />
              {session ? short(session.account) : "我的资产"}
              {pendingCount > 0 ? " · 确认中" : ""}
            </a>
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
  const hasPending = activities.some((a) => a.status === "pending");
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
