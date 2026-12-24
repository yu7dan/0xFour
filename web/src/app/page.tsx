"use client";
import React, { useCallback, useEffect, useMemo, useState } from "react";

import { DICT, Lang } from "@/lib/i18n";
import {
  HealthInfo,
  LocalReceipt,
  StealthPosition,
  TokenDetailResponse,
  TokenItem,
  apiGet,
  fmtCountdown,
  fmtPrice,
  shortAddr,
} from "@/lib/api";
import { DeviceLock, useDeviceLock } from "@/components/DeviceLock";
import { marketReader, validMarketPage, validProject } from "@/lib/marketRead";
import { verifyMarket } from "@/lib/network";
import { useWallet } from "@/lib/useWallet";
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
import { RecoverOrder } from "@/components/RecoverOrder";
import { CreatorView } from "@/components/CreatorView";
import { BackupDialog, type BackupMode } from "@/components/BackupPanel";
import { VaultView } from "@/components/VaultView";

import { orderLabel } from "@/components/OrderInfo";
import {
  clockProjection,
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
  // Blocks whose logs the history node pruned. The list may be incomplete.
  const [historyGaps, setHistoryGaps] = useState<number[]>([]);
  const [blockTs, setBlockTs] = useState<number>(Math.floor(Date.now() / 1000));
  const [wallOffset, setWallOffset] = useState<number>(0);
  const [liveNowTs, setLiveNowTs] = useState<number>(
    Math.floor(Date.now() / 1000),
  );

  const [search, setSearch] = useState("");

  const [loading, setLoading] = useState(true),
    [offline, setOffline] = useState(false);
  const [stars, setStars] = useState<string[]>([]),
    [watch, setWatch] = useState(false);
  const [menu, setMenu] = useState(false);
  const selected = React.useRef("");
  // Match a single receipt without putting a private order reference in a URL.
  const [focusOrder, setFocusOrder] = useState("");
  const [hasDraft, keepDraft] = useState(false);
  const [draftVersion, setDraftVersion] = useState(0);
  function clearDraft() {
    keepDraft(false);
    setDraftVersion((n) => n + 1);
  }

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
  const [detailReads] = useState(() => marketReader());
  const [detail, setDetail] = useState<TokenDetailResponse | null>(null);

  const {
    vault,
    data,
    lock,
    lockTicket,
    prompt,
    showPrompt,
    openSession,
    legacy,
    hasVault,
  } = useDeviceLock();
  const zkPass = data?.identity ?? null;
  const receipts = useMemo<LocalReceipt[]>(() => data?.orders ?? [], [data]);
  const stealthPositions = useMemo<StealthPosition[]>(
    () => data?.positions ?? [],
    [data],
  );
  const [epoch, setEpoch] = useState(0);
  const wasOpen = React.useRef(false);
  useEffect(() => {
    if (wasOpen.current && !vault) setEpoch((x) => x + 1);
    wasOpen.current = !!vault;
  }, [vault]);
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
      () =>
        setLiveNowTs(
          Math.max(
            clock.current?.block ?? 0,
            Math.floor(Date.now() / 1000) + wallOffset,
          ),
        ),
      1000,
    );
    return () => clearInterval(id);
  }, [wallOffset]);
  const clock = React.useRef<ReturnType<typeof clockProjection> | null>(null);
  const [marketReads] = useState(() => marketReader());
  const refreshChain = useCallback(async () => {
    const read = marketReads.begin();
    try {
      const [h, r] = await Promise.all([
        apiGet<HealthInfo>("/api/health", read.signal),
        apiGet<{ tokens: TokenItem[]; blockTimestamp: number; historyGaps?: number[] }>("/api/tokens", read.signal),
      ]);
      verifyMarket(
        h,
        process.env.NEXT_PUBLIC_ZEROXFOUR_PROFILE ?? "local",
        process.env.NEXT_PUBLIC_ZEROXFOUR_CORE,
        process.env.NEXT_PUBLIC_ZEROXFOUR_ROUTER,
      );
      if (!validMarketPage(r)) throw Error("Invalid market response");
      if (!read.current()) return;
      setHealth(h);
      setTokens(r.tokens);
      setHistoryGaps(
        Array.isArray(r.historyGaps)
          ? r.historyGaps.filter((n) => Number.isSafeInteger(n))
          : [],
      );
      setOffline(false);
      setBlockTs(r.blockTimestamp);
      if (clock.current?.block !== r.blockTimestamp) {
        const local = Math.floor(Date.now() / 1000);
        const projection = clockProjection(
          clock.current,
          r.blockTimestamp,
          local,
        );
        clock.current = projection;
        setWallOffset(projection.offset);
        setLiveNowTs(Math.max(r.blockTimestamp, local + projection.offset));
      }
      return r.tokens;
    } catch {
      if (read.current()) setOffline(true);
    } finally {
      if (read.current()) setLoading(false);
      read.finish();
    }
  }, [marketReads]);
  const refreshDetail = useCallback(async (addr: string) => {
    const request = detailReads.begin();
    try {
      const d = await apiGet<TokenDetailResponse>("/api/tokens/" + addr, request.signal);
      if (!validProject(d, addr)) throw Error("Invalid project response");
      if (request.current() && selected.current === addr) {
        setDetail(d);
        setDetailError(false);
      }
    } catch {
      if (request.current() && selected.current === addr)
        setDetailError(true);
    } finally {
      request.finish();
    }
  }, [detailReads]);
  const syncRoute = useCallback((initial = false) => {
    const { view: next, address } = parseRoute(window.location.hash);
    setMenu(false);
    setView(next);
    setSelectedAddr(address);
    if (address !== selected.current) {
      selected.current = address;
      setDetail(null);
      setDetailError(false);
      detailReads.cancel();
      if (address && !initial) refreshDetail(address);
    }
    window.scrollTo(0, 0);
  }, [refreshDetail, detailReads]);
  useEffect(() => {
    syncRoute(true);
    const changed = () => syncRoute();
    window.addEventListener("hashchange", changed);
    return () => window.removeEventListener("hashchange", changed);
  }, [syncRoute]);
  const pageTitle =
    view === "token"
      ? detail?.token.symbol
      : view === "launch"
        ? l("Create", "发币")
        : view === "lookup"
          ? l("Find an order", "查询订单")
          : view === "creator"
            ? l("My launches", "我发起的项目")
            : view === "vault" || view === "orders"
              ? l("Portfolio", "资产")
              : l("Markets", "市场");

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
      // A route change or explicit retry may have issued its own read.
      // Do not repeatedly cancel a slow project load on every timer tick.
      await Promise.all([
        marketReads.busy() ? null : refreshChain(),
        selected.current && !detailReads.busy()
          ? refreshDetail(selected.current)
          : null,
      ]);
      if (!end) timer = setTimeout(poll, 5000);
    }
    poll();
    const visible = () => {
      if (!document.hidden && !marketReads.busy() && !detailReads.busy()) {
        clearTimeout(timer);
        poll();
      }
    };
    document.addEventListener("visibilitychange", visible);
    return () => {
      document.removeEventListener("visibilitychange", visible);
      end = true;
      marketReads.cancel();
      detailReads.cancel();
      clearTimeout(timer);
    };
  }, [refreshChain, refreshDetail, marketReads, detailReads]);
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
        lookup: "#/portfolio/lookup",
        creator: "#/portfolio/launches",
      }[v],
    );
  }
  function openOrder(r: LocalReceipt) {
    setFocusOrder(r.commitId);
    openToken(r.tokenAddress);
  }
  function openToken(addr: string) {
    go(projectLink(addr));
  }
  const {
    walletAddr,
    wrongNetwork,
    connect,
    disconnect,
    walletMenuOpen,
    setWalletMenuOpen,
    walletError,
    pendingWallet,
    getSigner,
    switchMarket,
    walletEpoch,
    active,
  } = useWallet(health, offline, zh, lock, notify);
  useEffect(() => {
    if (!vault || view !== "token") setFocusOrder("");
  }, [view, vault]);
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
  const [backup, setBackup] = useState<BackupMode | null>(null);
  const backupScope = [
    health?.chainId,
    health?.deployedAt,
    health?.addresses.router,
    walletAddr,
    zkPass?.commitmentDec,
  ].join("/");
  useEffect(() => {
    setBackup(null);
  }, [backupScope, vault, view]);
  const { statuses: commitStatuses, penaltyBps } = useOrders(
    offline ? null : health,
    ownReceipts,
    walletAddr,
    vault,
  );
  const tasks = getOrderTasks(ownReceipts, tokens, commitStatuses, blockTs);
  const first = tasks[0];
  const dueSoon =
    first?.state === "reveal" && first.deadline - liveNowTs <= 300;
  const revealCount = tasks.filter((x) => x.state === "reveal").length;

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
  const openVault = () => {
    setWalletMenuOpen(false);
    if (walletAddr) showPrompt(true);
    else showWallet();
  };
  const common = {
    onBackup: setBackup,
    openVault,
    health,
    lang,
    getSigner,
    notify: (message: string, tone?: "ok" | "err") => {
      if (active()) notify(message, tone);
    },
    zkPass,
    walletAddr,
    onConnect: showWallet,
  };
  return (
    <>
      <title>{pageTitle ? pageTitle + " · 0xFour" : "0xFour"}</title>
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
            <button onClick={() => navigate("creator")}>
              <Icon name="rocket" />
              {l("My launches", "我发起的项目")}
            </button>
            <button onClick={() => navigate("lookup")}>
              <Icon name="history" />
              {l("Find an order", "查询认购订单")}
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
                : health?.chainId === 97
                  ? "BSC Testnet · tBNB"
                  : "BNB Chain"}
          </span>
        </div>
      </div>
      <main>
        {legacy && (
          <div className="notice between migration-notice">
            <span className="inline">
              <Icon name="shield-check" />
              {l(
                "This browser still has unencrypted vault records.",
                "此浏览器仍有未加密的旧版资料。",
              )}
            </span>
            <button className="mini gray" onClick={() => showPrompt(true)}>
              {l("Protect records", "加密保护")}
            </button>
          </div>
        )}
        {health?.chainId === 97 && (
          <div className="notice between">
            <span className="inline">
              <Icon name="info" />
              {l(
                "BSC Testnet · Use test funds only. All BNB amounts are tBNB.",
                "BSC 测试网 · 页面中的 BNB 均为测试币 tBNB，请勿转入真实资产。",
              )}
            </span>
            {wrongNetwork && (
              <button className="gray mini" onClick={() => switchMarket(true)}>
                {l("Add BSC Testnet", "添加 BSC 测试网")}
              </button>
            )}
          </div>
        )}
        {health?.chainId === 31337 && wrongNetwork && (
          <div className="notice between">
            <span className="inline">
              <Icon name="info" />
              {l(
                "Local fork · Test funds only. A browser wallet does not know this network yet.",
                "本地分叉 · 仅测试资产。浏览器钱包尚未添加此网络。",
              )}
            </span>
            <button className="gray mini" onClick={() => switchMarket(true)}>
              {l("Add local test network", "添加本地测试网络")}
            </button>
          </div>
        )}
        {wrongNetwork && (
          <div className="notice between" role="status">
            {l(
              "Wallet network differs from this market.",
              "钱包网络与当前市场不一致。",
            )}
            <button className="gray mini" onClick={() => switchMarket()}>
              {l("Switch network", "切换网络")}
            </button>
          </div>
        )}
        {view === "markets" && hasVault && !vault && (
          <div className="order-notice locked-orders">
            <button onClick={openVault}>
              <Icon name="lock-keyhole" />
              {walletAddr
                ? l(
                    "Unlock to check reveal deadlines and refunds",
                    "解锁查看揭晓时间和退款",
                  )
                : l(
                    "Reconnect to check saved orders",
                    "重新连接钱包查看本机订单",
                  )}
              <Icon name="arrow-right" />
            </button>
          </div>
        )}
        {view === "markets" && first && (
          <div className={"order-notice" + (dueSoon ? " urgent-orders" : "")}>
            <button onClick={() => openOrder(first.receipt)}>
              <Icon
                name={first.state === "reveal" ? "mail-open" : "bell"}
                size={18}
              />
              <strong>{first.token.symbol}</strong>
              <span>
                {first.state === "reveal"
                  ? l("Time left to reveal", "揭晓剩余时间")
                  : first.state === "waiting"
                    ? l("Reveal opens in", "距开始揭晓")
                    : orderLabel(first.state, zh)}
              </span>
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
              {revealCount > 0 && (
                <span>
                  {l("Reveal now", "待揭晓")} {revealCount} ·{" "}
                </span>
              )}
              {l("Orders", "订单")} {tasks.length}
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
        {view === "markets" && historyGaps.length > 0 && (
          <div className="notice between" role="status">
            <span className="inline">
              <Icon name="info" />
              {l(
                `History node is missing logs for ${historyGaps.length} block` +
                  (historyGaps.length === 1 ? "" : "s") +
                  ` (${historyGaps.slice(0, 3).join(", ")}${historyGaps.length > 3 ? ", …" : ""}). Launches in those blocks cannot be listed yet; this retries automatically.`,
                `历史节点暂时缺少 ${historyGaps.length} 个区块（${historyGaps.slice(0, 3).join("、")}${historyGaps.length > 3 ? " 等" : ""}）的日志，这些区块中的发行暂时无法列出。系统会自动重试。`,
              )}
            </span>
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
            reset={() => navigate("markets")}
            create={() => navigate("launch")}
            retry={refreshChain}
          />
        )}
        {view === "token" &&
          (detail && health ? (
            <TokenTerminal
              key={[
                selectedAddr,
                health.deployedAt,
                health.addresses.router,
                epoch,
                walletEpoch,
              ].join(":")}
              {...common}
              detail={detail}
              paused={offline || detailError}
              blockTs={blockTs}
              liveNowTs={liveNowTs}
              wallOffset={health?.chainId === 31337 ? wallOffset : 0}
              commitStatuses={commitStatuses}
              penaltyBps={penaltyBps}
              receipts={ownReceipts}
              stealthPositions={positions}
              onRefresh={refresh}
              vault={vault}
              focusOrder={focusOrder}
              onOrders={() => navigate("orders")}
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
        {(view === "launch" || hasDraft) && (
          <LaunchStudio
            key={[epoch, walletEpoch, draftVersion].join("-")}
            {...common}
            visible={view === "launch"}
            keepDraft={keepDraft}
            clearDraft={clearDraft}
            onDeployed={async (addr) => {
              clearDraft();
              await refreshChain();
              if (parseRoute(window.location.hash).view !== "launch") return;
              if (addr) openToken(addr);
              else navigate("markets");
            }}
          />
        )}
        {["vault", "orders", "creator", "lookup"].includes(view) && (
          <div
            className="portfolio-nav"
            role="navigation"
            aria-label={l("Portfolio tools", "资产工具")}
          >
            <button
              className={
                view === "vault" || view === "orders" ? "selected" : ""
              }
              onClick={() => navigate("vault")}
            >
              <Icon name="briefcase-business" />
              {l("Portfolio", "资产")}
            </button>
            <button
              className={view === "creator" ? "selected" : ""}
              onClick={() => navigate("creator")}
            >
              <Icon name="rocket" />
              {l("My launches", "我的发行")}
            </button>
            <button
              className={view === "lookup" ? "selected" : ""}
              onClick={() => navigate("lookup")}
            >
              <Icon name="history" />
              {l("Find an order", "查询订单")}
            </button>
          </div>
        )}
        {view === "creator" && (
          <CreatorView
            key={walletAddr + "-" + walletEpoch}
            tokens={tokens}
            wallet={walletAddr}
            open={openToken}
            create={() => navigate("launch")}
            connect={showWallet}
            zh={zh}
            ts={liveNowTs}
            offset={health?.chainId === 31337 ? wallOffset : 0}
            offline={offline}
            notify={notify}
          />
        )}
        {view === "lookup" && (
          <RecoverOrder
            key={[health?.addresses.router, walletAddr, walletEpoch].join(":")}
            health={health}
            zh={zh}
            account={walletAddr}
            onConnect={showWallet}
            getSigner={getSigner}
            onRefresh={refresh}
            offset={health?.chainId === 31337 ? wallOffset : 0}
            blockTs={blockTs}
            offline={offline}
            open={openToken}
          />
        )}
        {(view === "vault" || view === "orders") &&
          (walletAddr && vault ? (
            <VaultView
              onLookup={() => navigate("lookup")}
              lock={lock}
              key={walletAddr + "-" + walletEpoch}
              showOrders={view === "orders"}
              showCreated={() => navigate("creator")}
              onOrders={(open) => navigate(open ? "orders" : "vault")}
              liveNowTs={liveNowTs}
              wallOffset={health?.chainId === 31337 ? wallOffset : 0}
              vault={vault}
              {...common}
              blockTs={blockTs}
              tokens={tokens}
              commitStatuses={commitStatuses}
              penaltyBps={penaltyBps}
              receipts={ownReceipts}
              stealthPositions={positions}
              onOrder={openOrder}
              onSelectToken={openToken}
              onRefresh={refresh}
            />
          ) : (
            <div className="panel center vault-gate">
              <div className="vault-mark">
                <Icon name="shield-check" size={25} />
              </div>
              <h2>
                {walletAddr
                  ? l("Private portfolio", "私密资产")
                  : l("Portfolio", "我的资产")}
              </h2>
              <p>
                {walletAddr
                  ? l(
                      "Open your local vault to see saved orders, one-time accounts and your ZK identity.",
                      "打开本地保险库，查看认购凭证、一次性账户和 ZK 身份。",
                    )
                  : l(
                      "See balances, orders and launches.",
                      "查看余额、订单与发射记录。",
                    )}
              </p>
              <button className="primary" onClick={openVault}>
                {walletAddr
                  ? l("Open vault", "打开保险库")
                  : l("Connect wallet", "连接钱包")}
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
      {backup && vault && health && zkPass && walletAddr && (
        <BackupDialog
          key={backupScope + backup}
          mode={backup}
          change={setBackup}
          close={() => setBackup(null)}
          current={{
            scope: {
              chain: health.chainId,
              deployment: health.deployedAt || "",
              router: health.addresses.router,
              wallet: walletAddr,
            },
            orders: ownReceipts,
            positions: positions.filter(
              (p) => p.owner?.toLowerCase() === walletAddr.toLowerCase(),
            ),
            identity: zkPass,
          }}
          unassigned={positions.filter((p) => !p.owner).length}
          vault={vault}
          l={l}
          notify={common.notify}
        />
      )}
      {prompt && (
        <DeviceLock
          key={walletAddr + "-" + walletEpoch}
          zh={zh}
          ticket={lockTicket}
          onOpen={(next, ticket) => {
            if (!active()) return next.lock();
            if (!walletAddr) {
              next.lock();
              notify(
                l(
                  "Records encrypted. Connect a wallet to unlock.",
                  "资料已加密，连接钱包后可解锁。",
                ),
              );
            }
            openSession(next, ticket);
          }}
          close={() => showPrompt(false)}
        />
      )}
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
              <button
                className="wide gray"
                onClick={() => {
                  setWalletMenuOpen(false);
                  vault ? lock() : openVault();
                }}
              >
                <Icon name="shield-check" />
                {vault
                  ? l("Lock vault", "锁定保险库")
                  : l("Open vault", "打开保险库")}
              </button>
              <button className="wide gray" onClick={disconnect}>
                {l("Disconnect", "断开连接")}
              </button>
            </>
          ) : (
            <>
              <p role="status">
                {pendingWallet
                  ? l("Waiting for wallet approval…", "等待钱包确认…")
                  : l("Choose an installed wallet.", "选择已安装的钱包。")}
              </p>
              {walletError && (
                <p className="notice" role="alert">
                  {walletError}
                </p>
              )}
              {(providers.length
                ? providers
                : injected
                  ? [{ name: "Browser wallet", provider: injected }]
                  : []
              ).map(({ name, provider }, i) => (
                <button
                  key={i}
                  className="choice"
                  disabled={pendingWallet}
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
                <button
                  className="choice"
                  disabled={pendingWallet}
                  onClick={() => connect()}
                >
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
