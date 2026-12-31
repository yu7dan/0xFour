import { reviewMode } from "./lib/review.js";
import { lazy, Suspense, useEffect, useState, type FormEvent } from "react";
import { getAddress, isAddress, type Address } from "viem";
import { Icon } from "./components/UI.js";
import { LoginDialog } from "./components/LoginDialog.js";
import { WalletSummary } from "./components/Assets.js";
import { TradingAccount, useTradingAccount } from "./components/TradingAccount.js";
import { IssueStudio } from "./components/IssueStudio.js";
import { MarketBoard } from "./components/MarketBoard.js";
import { TokenTerminal } from "./components/TokenTerminal.js";
import { MobileTabBar, TopBar } from "./components/TopBar.js";
import { ToastStack } from "./components/Toast.js";
import { readStars, starsKey, tokenUrl, Waiting, type Draft } from "./components/SpotShared.js";

const privyId = import.meta.env.VITE_PRIVY_APP_ID?.trim();
const Wallets = privyId ? lazy(() => import("./components/Wallets.js")) : null;

export function Spot({ hash }: { hash: string }) {
  return (
    <TradingAccount>
      <MarketApp hash={hash} />
    </TradingAccount>
  );
}

function MarketApp({ hash }: { hash: string }) {
  const { session, member, toasts, dismissToast } = useTradingAccount();
  const [stars, setStars] = useState(readStars);
  const [query, search] = useState("");
  const token = hash.split("/")[2] ?? "";
  const address = hash.startsWith("#/bsc/") && isAddress(token) ? getAddress(token) : undefined;
  const issuing = hash === "#/issue";
  const account = hash === "#/wallet";
  const favourites = hash === "#/watch";
  const activeRoute = issuing
    ? "issue"
    : account
      ? "wallet"
      : favourites
        ? "watch"
        : address
          ? "token"
          : "market";

  const [draft, remember] = useState<Draft>();
  const [back, setBack] = useState<{ href: string; label: string }>();
  useEffect(() => {
    if (account) return;
    remember((prev) =>
      address && prev?.token === address && prev.wallet === session?.account ? prev : undefined,
    );
    setBack(
      issuing
        ? { href: "#/issue", label: "返回发币" }
        : address
          ? { href: tokenUrl(address), label: "返回交易" }
          : undefined,
    );
  }, [account, issuing, address, session?.account]);
  useEffect(() => {
    if (account && draft?.wallet !== session?.account) remember(undefined);
  }, [account, draft?.wallet, session?.account]);

  const [issueOpened, openIssue] = useState(issuing);
  useEffect(() => {
    if (issuing) openIssue(true);
  }, [issuing]);

  const [login, setLogin] = useState<"closed" | "choose" | "email" | "wallet">("closed");
  const [authLoaded, loadAuth] = useState(() => {
    try {
      return (
        localStorage.getItem("0xcat.accountSession") === "1" ||
        sessionStorage.getItem("0xcat.emailSession") === "1"
      );
    } catch {
      return false;
    }
  });
  useEffect(() => {
    if (session || member) setLogin("closed");
  }, [session, member]);
  useEffect(() => {
    document.documentElement.dataset.theme = "dark";
    document.documentElement.lang = "zh-CN";
  }, []);
  useEffect(() => {
    try {
      localStorage.setItem(starsKey, JSON.stringify(stars));
    } catch {
      /* in-memory only */
    }
  }, [stars]);

  const watch = {
    stars,
    toggle: (a: Address) =>
      setStars((list) => (list.includes(a) ? list.filter((x) => x !== a) : [a, ...list].slice(0, 80))),
  };

  function submit(e: FormEvent) {
    e.preventDefault();
    if (isAddress(query.trim())) {
      location.hash = tokenUrl(getAddress(query.trim()));
      search("");
    } else if (!favourites) location.hash = "#/";
  }

  return (
    <div className="cat">
      <TopBar
        query={query}
        search={search}
        submit={submit}
        activeRoute={activeRoute}
        openLogin={() => setLogin("choose")}
      />
      {login !== "closed" && !member && !session && (
        <LoginDialog
          close={() => setLogin("closed")}
          loading={login !== "choose"}
          start={
            Wallets
              ? (method) => {
                  loadAuth(true);
                  setLogin(method);
                }
              : undefined
          }
        />
      )}
      <div className="cat-wrap">
        {(account || authLoaded) && (
          <WalletSummary
            active={account}
            back={
              back && draft && back.href === tokenUrl(draft.token)
                ? { ...back, label: "返回 " + draft.symbol + " 交易" }
                : back
            }
          >
            {Wallets && authLoaded && (
              <Suspense fallback={<Waiting />}>
                <Wallets
                  appId={privyId}
                  requested={login === "email" || login === "wallet" ? login : null}
                  onHandled={() => setLogin("closed")}
                />
              </Suspense>
            )}
          </WalletSummary>
        )}
        {issueOpened && (
          <div hidden={!issuing}>
            <IssueStudio active={issuing} openLogin={() => setLogin("choose")} />
          </div>
        )}
        {issuing || account ? null : address ? (
          <TokenTerminal
            key={hash}
            address={address}
            watch={watch}
            draft={hash.endsWith("/sell") || draft?.wallet !== session?.account ? undefined : draft}
            remember={remember}
            startSell={hash.endsWith("/sell")}
          />
        ) : (
          <MarketBoard query={query} favourites={favourites} watch={watch} />
        )}
        <div className="cat-bottom">
          <span>0xcat · BNB Smart Chain</span>
          {!reviewMode && (
            <a href="#/legacy">
              旧版 0xFour 测试网 <Icon name="arrow-right" size={14} />
            </a>
          )}
        </div>
      </div>
      <MobileTabBar activeRoute={activeRoute} clearSearch={() => search("")} />
      <ToastStack items={toasts} dismiss={dismissToast} />
    </div>
  );
}
