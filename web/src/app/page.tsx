"use client";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ethers } from "ethers";
import { DICT, Lang } from "@/lib/i18n";
import {
  HealthInfo,
  localSigner,
  LocalReceipt,
  StealthPosition,
  TokenDetailResponse,
  TokenItem,
  ZkIdentityPass,
  apiGet,
  createRandomZkPass,
  fmtCountdown,
  fmtPrice,
  loadAllReceipts,
  loadAllStealthPositions,
  loadZkPass,
  shortAddr,
} from "@/lib/api";
import { Market } from "@/components/Market";
import {
  Icon,
  Coin,
  Avatar,
  Dialog,
  group,
  deadline,
  Change,
  Copy,
} from "@/components/UI";
import { LaunchStudio } from "@/components/LaunchStudio";
import { TokenTerminal } from "@/components/TokenTerminal";
import { VaultView } from "@/components/VaultView";

import { orderLabel } from "@/components/OrderInfo";
import {
  getOrderTasks,
  parseRoute,
  projectLink,
  Route as ViewMode,
} from "@/lib/lifecycle";
import { useOrders } from "@/lib/useOrders";

export default function ZeroXFourApp() {
  const [lang, setLang] = useState<Lang>("en");
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [view, setView] = useState<ViewMode>("markets");

  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [tokens, setTokens] = useState<TokenItem[]>([]);
  const [blockTs, setBlockTs] = useState<number>(Math.floor(Date.now() / 1000));
  const [wallOffset, setWallOffset] = useState<number>(0);
  const [liveNowTs, setLiveNowTs] = useState<number>(
    Math.floor(Date.now() / 1000),
  );

  const [search, setSearch] = useState("");

  const [walletMenuOpen, setWalletMenuOpen] = useState(false);
  const [walletAddr, setWalletAddr] = useState("");
  const [local, setLocal] = useState(false);
  const [loading, setLoading] = useState(true),
    [offline, setOffline] = useState(false);
  const [stars, setStars] = useState<string[]>([]),
    [watch, setWatch] = useState(false);
  const [menu, setMenu] = useState(false);
  const selected = React.useRef("");
  const eth = React.useRef<any>(null);
  const [providers, setProviders] = useState<{ name: string; provider: any }[]>(
    [],
  );
  const zh = lang === "zh",
    l = (en: string, cn: string) => (zh ? cn : en);
  // Selected token detail
  const [selectedAddr, setSelectedAddr] = useState<string>("");
  const [detailError, setDetailError] = useState(false);
  const [marketFilter, setMarketFilter] = useState(0);
  const [marketSort, setMarketSort] = useState("new");
  const requestId = React.useRef(0);
  const [detail, setDetail] = useState<TokenDetailResponse | null>(null);

  // Local Privacy Vault state
  const [zkPass, setZkPass] = useState<ZkIdentityPass | null>(null);
  const [receipts, setReceipts] = useState<LocalReceipt[]>([]);
  const [stealthPositions, setStealthPositions] = useState<StealthPosition[]>(
    [],
  );

  const [toast, setToast] = useState<{
    msg: string;
    tone: "ok" | "err";
  } | null>(null);

  const notify = useCallback((msg: string, tone: "ok" | "err" = "ok") => {
    setToast({ msg, tone });
    setTimeout(() => setToast((cur) => (cur?.msg === msg ? null : cur)), 4400);
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  const syncLocalVault = useCallback(() => {
    setReceipts(loadAllReceipts());
    setStealthPositions(loadAllStealthPositions());
  }, []);

  // Initialize local Privacy Vault & auto-provision a local ZK Identity Pass on first visit
  useEffect(() => {
    syncLocalVault();
    const existing = loadZkPass();
    if (existing) {
      setZkPass(existing);
    } else {
      createRandomZkPass("Local Random ZK Pass")
        .then(setZkPass)
        .catch(() => {});
    }
  }, [syncLocalVault]);

  useEffect(() => {
    setTheme(localStorage.getItem("four-theme") === "dark" ? "dark" : "light");
    setLang(localStorage.getItem("four-lang") === "zh" ? "zh" : "en");
    try {
      const watchlist = JSON.parse(localStorage.getItem("four-stars") || "[]");
      if (Array.isArray(watchlist)) setStars(watchlist);
    } catch {}
    const announce = (e: any) => {
      const { provider, info } = e.detail || {};
      if (provider?.request && info?.name)
        setProviders((ps) =>
          ps.some((x) => x.provider === provider)
            ? ps
            : [...ps, { name: info.name, provider }],
        );
    };
    window.addEventListener("eip6963:announceProvider", announce);
    window.dispatchEvent(new Event("eip6963:requestProvider"));
    const onkeydown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenu(false);
      if (
        e.key === "/" &&
        !document.querySelector("dialog[open]") &&
        !/INPUT|TEXTAREA/.test((e.target as Element)?.tagName)
      ) {
        e.preventDefault();
        document.getElementById("find")?.focus();
      }
    };
    window.addEventListener("keydown", onkeydown);
    const outside = (e: PointerEvent) => {
      if (!(e.target as Element).closest("header")) setMenu(false);
    };
    window.addEventListener("pointerdown", outside);
    return () => {
      window.removeEventListener("pointerdown", outside);
      window.removeEventListener("keydown", onkeydown);
      window.removeEventListener("eip6963:announceProvider", announce);
    };
  }, []);
  useEffect(() => {
    document.documentElement.lang = zh ? "zh-CN" : "en";
  }, [zh]);
  useEffect(() => {
    const id = setInterval(
      () => setLiveNowTs(Math.floor(Date.now() / 1000) + wallOffset),
      1000,
    );
    return () => clearInterval(id);
  }, [wallOffset]);
  const lastTs = React.useRef(0);
  const refreshChain = useCallback(async () => {
    try {
      const [h, r] = await Promise.all([
        apiGet<HealthInfo>("/api/health"),
        apiGet<{ tokens: TokenItem[]; blockTimestamp: number }>("/api/tokens"),
      ]);
      setHealth(h);
      setTokens(r.tokens);
      setOffline(false);
      setBlockTs(r.blockTimestamp);
      if (lastTs.current !== r.blockTimestamp) {
        lastTs.current = r.blockTimestamp;
        setWallOffset(r.blockTimestamp - Math.floor(Date.now() / 1000));
        setLiveNowTs(r.blockTimestamp);
      }
      return r.tokens;
    } catch {
      setOffline(true);
    } finally {
      setLoading(false);
    }
  }, []);
  const refreshDetail = useCallback(async (addr: string) => {
    const request = ++requestId.current;
    try {
      const d = await apiGet<TokenDetailResponse>("/api/tokens/" + addr);
      if (request === requestId.current && selected.current === addr) {
        setDetail(d);
        setDetailError(false);
      }
    } catch {
      if (request === requestId.current && selected.current === addr)
        setDetailError(true);
    }
  }, []);
  const syncRoute = useCallback(() => {
    const { view: next, address } = parseRoute(window.location.hash);
    setMenu(false);
    setView(next);
    setSelectedAddr(address);
    if (address !== selected.current) {
      selected.current = address;
      setDetail(null);
      setDetailError(false);
      if (address) refreshDetail(address);
    }
    window.scrollTo(0, 0);
  }, [refreshDetail]);
  useEffect(() => {
    syncRoute();
    window.addEventListener("hashchange", syncRoute);
    return () => window.removeEventListener("hashchange", syncRoute);
  }, [syncRoute]);
  useEffect(() => {
    const pageTitle =
      view === "token"
        ? detail?.token.symbol
        : view === "launch"
          ? l("Create", "发币")
          : view === "vault" || view === "orders"
            ? l("Portfolio", "资产")
            : l("Markets", "市场");
    document.title = pageTitle ? pageTitle + " · 0xFour" : "0xFour";
  }, [view, detail?.token.symbol, zh]);
  const refresh = useCallback(async () => {
    await Promise.all([
      refreshChain(),
      selected.current ? refreshDetail(selected.current) : null,
    ]);
  }, [refreshChain, refreshDetail]);
  useEffect(() => {
    let end = false,
      timer: ReturnType<typeof setTimeout>;
    async function poll() {
      await refresh();
      if (!end) timer = setTimeout(poll, 5000);
    }
    poll();
    const visible = () => {
      if (!document.hidden) {
        syncLocalVault();
        refresh();
      }
    };
    document.addEventListener("visibilitychange", visible);
    return () => {
      document.removeEventListener("visibilitychange", visible);
      end = true;
      clearTimeout(timer);
    };
  }, [refresh, syncLocalVault]);
  function go(hash: string) {
    if (window.location.hash === hash) syncRoute();
    else window.location.hash = hash;
  }
  function navigate(v: Exclude<ViewMode, "token" | "invalid">) {
    if (v === "markets") {
      setSearch("");
      setWatch(false);
      setMarketFilter(0);
      setMarketSort("new");
    }
    go(
      {
        markets: "#/markets",
        launch: "#/create",
        vault: "#/portfolio",
        orders: "#/portfolio/orders",
      }[v],
    );
  }
  function openToken(addr: string) {
    go(projectLink(addr));
  }
  function disconnect() {
    eth.current = null;
    setWalletAddr("");
    setLocal(false);
    setWalletMenuOpen(false);
  }
  async function connect(provider?: any) {
    try {
      if (!provider) {
        if (health?.chainId !== 31337) return;
        const account = await localSigner(health);
        eth.current = null;
        setLocal(true);
        setWalletAddr(account.address);
      } else {
        const [address] = await provider.request({
          method: "eth_requestAccounts",
        });
        eth.current = provider;
        setLocal(false);
        setWalletAddr(ethers.getAddress(address));
      }
      setWalletMenuOpen(false);
    } catch (e: any) {
      notify(e.message, "err");
    }
  }
  useEffect(() => {
    let p = eth.current;
    if (!p) return;
    const changed = (as: string[]) =>
      as[0] ? setWalletAddr(ethers.getAddress(as[0])) : disconnect();
    p.on?.("accountsChanged", changed);
    return () => {
      p.removeListener?.("accountsChanged", changed);
    };
  }, [walletAddr, local]);
  async function getSigner(): Promise<ethers.Signer> {
    if (!health || offline || !walletAddr)
      throw Error(l("Connect to the market first", "请先连接市场和钱包"));
    if (local) {
      const signer = await localSigner(health);
      if (signer.address.toLowerCase() !== walletAddr.toLowerCase())
        throw Error("Reconnect wallet");
      return signer;
    }
    if (!eth.current) throw Error("Wallet disconnected");
    const bp = new ethers.BrowserProvider(eth.current);
    if ((await bp.getNetwork()).chainId !== BigInt(health.chainId))
      await eth.current.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: ethers.toQuantity(health.chainId) }],
      });
    const next = new ethers.BrowserProvider(eth.current);
    if ((await next.getNetwork()).chainId !== BigInt(health.chainId))
      throw Error("Network mismatch");
    return next.getSigner(walletAddr);
  }
  const showWallet = () => {
    setMenu(false);
    setWalletMenuOpen(true);
  };
  const favorite = (a: TokenItem) => (
    <button
      className={"ico " + (stars.includes(a.address) ? "favor" : "")}
      aria-label={l("Watchlist", "自选")}
      onClick={(e) => {
        e.stopPropagation();
        const list = stars.includes(a.address)
          ? stars.filter((x) => x !== a.address)
          : [a.address, ...stars];
        setStars(list);
        localStorage.setItem("four-stars", JSON.stringify(list));
      }}
    >
      <Icon name="star" />
    </button>
  );
  // A fresh local deployment can reuse addresses. Keep earlier records on disk,
  // but never offer them for redemption on a different fork.
  const start =
    health?.chainId === 31337 && health.deployedAt
      ? Date.parse(health.deployedAt) || 0
      : 0;
  const ownReceipts = useMemo(
    () =>
      receipts.filter(
        (r) =>
          r.createdAt >= start &&
          r.committer.toLowerCase() === walletAddr.toLowerCase(),
      ),
    [receipts, walletAddr, start],
  );
  const positions = useMemo(
    () =>
      stealthPositions.filter(
        (p) =>
          p.createdAt >= start &&
          walletAddr &&
          (!p.owner || p.owner.toLowerCase() === walletAddr.toLowerCase()),
      ),
    [stealthPositions, walletAddr, start],
  );
  const { statuses: commitStatuses, penaltyBps } = useOrders(
    offline ? null : health,
    ownReceipts,
    walletAddr,
    syncLocalVault,
  );
  const tasks = getOrderTasks(ownReceipts, tokens, commitStatuses, blockTs);
  const first = tasks[0];
  const injected =
    typeof window !== "undefined" ? (window as any).ethereum : null;
  const route = (
    v: "launch" | "vault" | "markets",
    label: string,
    icon?: "plus" | "briefcase-business",
    cls = "",
  ) => (
    <button
      className={"desk " + cls + (view === v && !cls ? " violet" : "")}
      onClick={() => navigate(v)}
    >
      {icon && <Icon name={icon} />}
      {label}
    </button>
  );
  const changeLang = () => {
    localStorage.setItem("four-lang", zh ? "en" : "zh");
    setLang(zh ? "en" : "zh");
    setMenu(false);
  };
  const common = {
    health,
    lang,
    getSigner,
    notify,
    zkPass,
    walletAddr,
    onConnect: showWallet,
  };
  return (
    <>
      <header>
        <nav>
          <button className="logo" onClick={() => navigate("markets")}>
            <img className="mark" src="/0xfour.png?v=orbit" alt="" />
            0xFour
          </button>
          {route("markets", l("Markets", "市场"))}
          <div className="search">
            <Icon name="search" size={18} />
            <input
              id="find"
              placeholder={l(
                "Search tokens, creators, 0x…",
                "搜索代币、创建者、地址…",
              )}
              value={search}
              onChange={(e) => {
                if (view !== "markets") navigate("markets");
                setSearch(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter")
                  document.querySelector<HTMLElement>("tr[data-id]")?.click();
              }}
            />
            <kbd className="desk">/</kbd>
          </div>
          <div className="expand desk" />
          {route("vault", l("Portfolio", "资产"), "briefcase-business")}
          {route("launch", l("Create", "发币"), "plus", "primary")}
          <button className="gray desk" onClick={showWallet}>
            <Icon name="wallet" />
            {walletAddr ? shortAddr(walletAddr) : l("Connect", "连接")}
          </button>
          <button
            className="ico gray"
            aria-label="Menu"
            onClick={() => setMenu(!menu)}
          >
            <Icon name="menu" />
          </button>
        </nav>
        {menu && (
          <div className="tray">
            <button onClick={showWallet}>
              <Icon name="wallet" />
              {walletAddr
                ? shortAddr(walletAddr)
                : l("Connect wallet", "连接钱包")}
            </button>
            <button
              onClick={() => {
                navigate("markets");
                setWatch(true);
              }}
            >
              <Icon name="star" />
              {l("Watchlist", "自选")}
            </button>
            <button
              onClick={() => {
                const next = theme === "dark" ? "light" : "dark";
                setTheme(next);
                localStorage.setItem("four-theme", next);
                setMenu(false);
              }}
            >
              <Icon name={theme === "dark" ? "sun" : "moon"} />
              {l("Switch theme", "切换深浅主题")}
            </button>
            <button onClick={changeLang}>
              <Icon name="globe" />
              {zh ? "English" : "简体中文"}
            </button>
          </div>
        )}
      </header>
      <div id="rail">
        <div className="row">
          <button
            onClick={() => {
              navigate("markets");
              setWatch(true);
            }}
          >
            <Icon name="star" />
            {l("Watchlist", "自选")}
          </button>
          │
          {[...tokens]
            .sort(
              (a, b) => +stars.includes(b.address) - +stars.includes(a.address),
            )
            .slice(0, 12)
            .map((a) => (
              <button key={a.address} onClick={() => openToken(a.address)}>
                <Avatar token={a} size={18} />
                {a.symbol}
                {group(a) ? (
                  <Change value={a.change24h} />
                ) : (
                  <span className="violet">
                    {fmtCountdown(deadline(a), liveNowTs)}
                  </span>
                )}
              </button>
            ))}
          <span className="expand" />
          <span className="inline muted">
            <Icon name="bnb" />
            {offline
              ? l("Offline", "离线")
              : health?.chainId === 31337
                ? l("Local fork", "本地分叉")
                : "BNB Chain"}
          </span>
        </div>
      </div>
      <main>
        {view === "markets" && first && (
          <div className="order-notice">
            <button onClick={() => openToken(first.token.address)}>
              <Icon
                name={first.state === "reveal" ? "mail-open" : "bell"}
                size={18}
              />
              <strong>{first.token.symbol}</strong>
              <span>{orderLabel(first.state, zh)}</span>
              {first.state !== "refund" && (
                <b>
                  {liveNowTs >= first.deadline
                    ? l("Awaiting block", "等待新区块")
                    : fmtCountdown(first.deadline, liveNowTs)}
                </b>
              )}
              <Icon name="arrow-right" />
            </button>
            <button onClick={() => navigate("orders")}>
              {l("Orders", "订单")} · {tasks.length}
            </button>
          </div>
        )}
        {view === "invalid" && (
          <div className="empty">
            {l("Invalid link", "链接无效")}{" "}
            <button className="gray" onClick={() => navigate("markets")}>
              {l("Markets", "返回市场")}
            </button>
          </div>
        )}
        {view === "markets" && (
          <Market
            {...{ tokens, zh, loading, offline, stars, watch, favorite }}
            ts={liveNowTs}
            filter={marketFilter}
            setFilter={setMarketFilter}
            sort={marketSort}
            setSort={setMarketSort}
            query={search}
            open={openToken}
            toggle={() => setWatch(!watch)}
            retry={refreshChain}
          />
        )}
        {view === "token" &&
          (detail && !detailError && health ? (
            <TokenTerminal
              key={selectedAddr + ":" + detail.token.privacy?.lifecyclePhase}
              {...common}
              detail={detail}
              blockTs={blockTs}
              liveNowTs={liveNowTs}
              wallOffset={health?.chainId === 31337 ? wallOffset : 0}
              commitStatuses={commitStatuses}
              penaltyBps={penaltyBps}
              receipts={ownReceipts}
              stealthPositions={positions}
              onRefresh={refresh}
              onVaultUpdated={syncLocalVault}
              onBack={() => go("#/markets")}
              favorite={favorite(detail.token)}
              theme={theme}
            />
          ) : (
            <div className="empty">
              {detailError || offline ? (
                <>
                  <p>
                    {l(
                      "Project unavailable. Check the network or project link.",
                      "暂时无法加载该项目，请检查网络或项目链接。",
                    )}
                  </p>
                  <button className="gray" onClick={() => navigate("markets")}>
                    {l("Markets", "返回市场")}
                  </button>
                </>
              ) : (
                l("Loading project…", "正在加载项目…")
              )}
              <button onClick={refresh} aria-label={l("Retry", "重试")}>
                <Icon name="refresh-cw" />
              </button>
            </div>
          ))}
        {view === "launch" && (
          <LaunchStudio
            {...common}
            onDeployed={async (addr) => {
              await refreshChain();
              if (addr) openToken(addr);
              else navigate("markets");
            }}
          />
        )}
        {(view === "vault" || view === "orders") &&
          (walletAddr ? (
            <VaultView
              key={walletAddr}
              showOrders={view === "orders"}
              onOrders={(open) => navigate(open ? "orders" : "vault")}
              liveNowTs={liveNowTs}
              wallOffset={health?.chainId === 31337 ? wallOffset : 0}
              onVaultUpdated={syncLocalVault}
              {...common}
              blockTs={blockTs}
              tokens={tokens}
              commitStatuses={commitStatuses}
              penaltyBps={penaltyBps}
              receipts={ownReceipts}
              stealthPositions={positions}
              onZkPassChange={setZkPass}
              onSelectToken={openToken}
              onRefresh={refresh}
            />
          ) : (
            <div className="panel center">
              <h2>{l("Portfolio", "我的资产")}</h2>
              <p>
                {l(
                  "See balances, orders and launches.",
                  "查看余额、订单与发射记录。",
                )}
              </p>
              <button className="primary" onClick={showWallet}>
                {l("Connect wallet", "连接钱包")}
              </button>
            </div>
          ))}
      </main>
      <footer className="between">
        <span>0xFour · OpenFour / {health?.network || "BNB Chain"}</span>
        <button onClick={changeLang}>{zh ? "English" : "中文"}</button>
      </footer>
      <div id="mobile">
        {view === "launch" && (
          <div className="cta row">
            <button
              className="primary"
              onClick={() =>
                document.getElementById("action")?.scrollIntoView()
              }
            >
              {l("Launch summary", "发射摘要")}
            </button>
          </div>
        )}
        <button onClick={() => navigate("markets")}>
          <Icon name="chart-line" />
          {l("Markets", "市场")}
        </button>
        <button onClick={() => navigate("launch")}>
          <Icon name="plus" />
          {l("Create", "发币")}
        </button>
        <button onClick={() => navigate("vault")}>
          <Icon name="briefcase-business" />
          {l("Portfolio", "资产")}
        </button>
        <button onClick={showWallet}>
          <Icon name="wallet" />
          {walletAddr ? l("Wallet", "钱包") : l("Connect", "连接")}
        </button>
      </div>
      {walletMenuOpen && (
        <Dialog
          title={
            walletAddr
              ? l("My wallet", "我的钱包")
              : l("Connect wallet", "连接钱包")
          }
          close={() => setWalletMenuOpen(false)}
        >
          {walletAddr ? (
            <>
              <Copy value={walletAddr} />
              <button className="wide gray" onClick={disconnect}>
                {l("Disconnect", "断开连接")}
              </button>
            </>
          ) : (
            <>
              <p>{l("Choose an installed wallet.", "选择已安装的钱包。")}</p>
              {(providers.length
                ? providers
                : injected
                  ? [{ name: "Browser wallet", provider: injected }]
                  : []
              ).map(({ name, provider }, i) => (
                <button
                  key={i}
                  className="choice"
                  onClick={() => connect(provider)}
                >
                  <Icon
                    size={26}
                    name={
                      /metamask/i.test(name)
                        ? "mm"
                        : /binance/i.test(name)
                          ? "binance"
                          : /okx/i.test(name)
                            ? "okx"
                            : "wallet"
                    }
                  />
                  {name}
                </button>
              ))}
              {!injected && !providers.length && (
                <p>
                  {l("No browser wallet detected.", "未检测到浏览器钱包。")}
                </p>
              )}
              {health?.chainId === 31337 && (
                <button className="choice" onClick={() => connect()}>
                  <Icon name="bnb" size={26} />
                  <span>
                    {l("Local test wallet", "本地测试钱包")}
                    <small>
                      31337 ·{" "}
                      {l(
                        "Public test key. Never send real funds.",
                        "公开测试账户，请勿转入真实资产。",
                      )}
                    </small>
                  </span>
                </button>
              )}
            </>
          )}
        </Dialog>
      )}
      {toast && (
        <div id="toast" role="status">
          {toast.msg}
        </div>
      )}
    </>
  );
}
