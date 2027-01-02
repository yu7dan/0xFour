import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { getAddress, isAddress, type Address } from "viem";
import { LoginDialog } from "./components/LoginDialog.js";
import { WalletSummary } from "./components/Assets.js";
import { TradingAccount, useTradingAccount } from "./components/TradingAccount.js";
import { IssueStudio } from "./components/IssueStudio.js";
import { Shell } from "./studio/Shell";
import type { Listing, Snapshot } from "./lib/spot";
import { TokenTerminal } from "./components/TokenTerminal.js";
import { ToastStack } from "./components/Toast.js";
import { readStars, starsKey, tokenUrl, Waiting, type Draft, type Watch } from "./components/SpotShared.js";

const privyId = import.meta.env.VITE_PRIVY_APP_ID?.trim();
const Wallets = privyId ? lazy(() => import("./components/Wallets.js")) : null;

export type SpotProps = {
  hash: string;
  preview?: { label: string; scenes: ReactNode };
  demo?: {
    key: string;
    snapshot: Snapshot;
    positions: () => { native: bigint; held: { row: Listing; balance: bigint; value: bigint | null }[] };
    refresh: () => void;
    assets: ReactNode;
    terminal: (row: Listing, watch: Watch) => ReactNode;
  };
};

export function Spot(props: SpotProps) {
  return (
    <TradingAccount>
      <MarketApp {...props} />
    </TradingAccount>
  );
}

function MarketApp({ hash, preview, demo }: SpotProps) {
  const { session, member, toasts, dismissToast } = useTradingAccount();
  const storage = demo ? `0xcat.studio.${demo.key}-watch` : starsKey;
  const [stars, setStars] = useState(() => readStars(storage));
  const [, route, token, action] = hash.split("/");
  const address = route === "bsc" && token && isAddress(token) ? getAddress(token) : undefined;
  const issuing = hash === "#/issue";
  const account = hash === "#/wallet";
  const favourites = hash === "#/watch";
  const page = issuing ? "issue" : account ? "wallet" : favourites ? "watch"
    : address ? "token" : route === "docs" ? "docs" : route === "flywheel" ? "flywheel" : "market";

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
    if (demo) return false;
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
    try {
      localStorage.setItem(storage, JSON.stringify(stars));
    } catch {
      /* in-memory only */
    }
  }, [storage, stars]);

  const [dark, setDark] = useState(() => typeof document !== "undefined" && document.documentElement.dataset.theme === "dark");
  const watch = {
    stars,
    toggle: (a: Address) =>
      setStars((list) => (list.includes(a) ? list.filter((x) => x !== a) : [a, ...list].slice(0, 80))),
  };

  const openLogin = () => { if (!demo) setLogin("choose"); };
  const example = demo?.snapshot.listings.find((row) => row.address.toLowerCase() === address?.toLowerCase());
  return (
    <Shell hash={hash} page={page} watch={watch} preview={preview} demo={demo} login={openLogin}
      dark={dark} setDark={setDark}>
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
      <div className="standalone-main" hidden={!account && !issuing}>
        {account && demo?.assets}
        {!demo && (account || authLoaded) && (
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
        {(issuing || issueOpened) && (
          <div hidden={!issuing}>
            <IssueStudio active={issuing} openLogin={demo ? undefined : openLogin} />
          </div>
        )}
      </div>
      {address && <main className="terminal-page">
        {demo ? example ? demo.terminal(example, watch) : (
          <p>当前演示场景未收录这个合约。<a href="#/">返回市场</a></p>
        ) : (
          <TokenTerminal
            key={hash}
            address={address}
            watch={watch}
            draft={action === "sell" || action === "buy" || draft?.wallet !== session?.account ? undefined : draft}
            remember={remember}
            startSell={action === "sell"}
            openTrade={action === "buy" || action === "sell"}
            openLogin={openLogin}
            dark={dark}
          />
        )}
      </main>}
      <ToastStack items={toasts} dismiss={dismissToast} />
    </Shell>
  );
}
