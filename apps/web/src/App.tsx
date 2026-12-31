import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Address, WalletClient } from "viem";
import { createWalletClient, custom } from "viem";
import { bscTestnet } from "viem/chains";
import {
  apiGet,
  shortAddr,
  type ServiceHealth,
  type TokenDetailResponse,
  type TokenItem,
  type TokenListResponse,
} from "./lib/marketApi.js";
import {
  buildTradingClient,
  buildWebSdk,
  connectBrowserWallet,
  getInjectedEthereum,
  loadWebConfig,
} from "./sdk-context.js";
import { Market } from "./components/Market.js";
import { LaunchStudio } from "./components/LaunchStudio.js";
import { TokenRoom } from "./components/TokenRoom.js";
import { PortfolioView } from "./components/PortfolioView.js";
import { VerifyView } from "./components/VerifyView.js";
import { Change, Icon } from "./components/UI.js";

type RouteView = "markets" | "launch" | "portfolio" | "token" | "verify";

const THEME_KEY = "0xfour.theme";
const LANG_KEY = "0xfour.lang";

function readPref(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writePref(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* storage unavailable (private mode): preferences simply do not persist */
  }
}

function readUrlPref(name: string): string | null {
  try {
    return new URLSearchParams(window.location.search).get(name);
  } catch {
    return null;
  }
}

export function App() {
  const [zh, setZh] = useState(() => {
    const fromUrl = readUrlPref("lang");
    if (fromUrl === "en") return false;
    if (fromUrl === "zh-CN" || fromUrl === "zh") return true;
    return readPref(LANG_KEY) !== "en";
  });
  const [theme, setTheme] = useState<"light" | "dark">(() => {
    const fromUrl = readUrlPref("theme");
    if (fromUrl === "light" || fromUrl === "dark") return fromUrl;
    return readPref(THEME_KEY) === "light" ? "light" : "dark";
  });
  const [view, setView] = useState<RouteView>("markets");
  const [selectedToken, setSelectedToken] = useState<string>("");

  const [health, setHealth] = useState<ServiceHealth | null>(null);
  const [tokens, setTokens] = useState<TokenItem[]>([]);
  const [detail, setDetail] = useState<TokenDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [offline, setOffline] = useState(false);

  const [filter, setFilter] = useState(0);
  const [sort, setSort] = useState("new");
  const [query, setQuery] = useState("");
  const [watch, setWatch] = useState(false);
  const [stars, setStars] = useState<string[]>([]);
  const [ts, setTs] = useState(() => Math.floor(Date.now() / 1000));

  const [walletAddr, setWalletAddr] = useState<Address | null>(null);
  const [walletClient, setWalletClient] = useState<WalletClient | undefined>(undefined);
  const [walletChainId, setWalletChainId] = useState<number | null>(null);
  const [toast, setToast] = useState<{ msg: string; tone: "ok" | "err" } | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const detailReqIdRef = useRef(0);
  const detailAbortRef = useRef<AbortController | null>(null);

  const l = (en: string, cn: string) => (zh ? cn : en);

  const notify = useCallback((msg: string, tone: "ok" | "err" = "ok") => {
    setToast({ msg, tone });
    window.setTimeout(() => setToast((cur) => (cur?.msg === msg ? null : cur)), 3800);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    writePref(THEME_KEY, theme);
  }, [theme]);

  useEffect(() => {
    writePref(LANG_KEY, zh ? "zh-CN" : "en");
    document.documentElement.lang = zh ? "zh-CN" : "en";
  }, [zh]);

  useEffect(() => {
    const id = window.setInterval(() => setTs(Math.floor(Date.now() / 1000)), 1000);
    return () => window.clearInterval(id);
  }, []);

  // Slash key shortcut for search
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "/" && document.activeElement?.tagName !== "INPUT" && document.activeElement?.tagName !== "TEXTAREA") {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Listen to wallet accountsChanged / chainChanged
  useEffect(() => {
    const eth = getInjectedEthereum();
    if (!eth?.on) return;
    const onAccounts = (accs: unknown) => {
      const list = Array.isArray(accs) ? (accs as Address[]) : [];
      if (!list.length) {
        setWalletAddr(null);
        setWalletClient(undefined);
      } else {
        const next = list[0]!;
        setWalletAddr(next);
        setWalletClient(createWalletClient({ account: next, chain: bscTestnet, transport: custom(eth) }));
      }
    };
    const onChain = (hex: unknown) => {
      if (typeof hex === "string") setWalletChainId(Number.parseInt(hex, 16));
    };
    eth.on("accountsChanged", onAccounts);
    eth.on("chainChanged", onChain);
    return () => {
      eth.removeListener?.("accountsChanged", onAccounts);
      eth.removeListener?.("chainChanged", onChain);
    };
  }, []);

  // Stabilize SDK config by primitive fields so periodic /health polls NEVER rebuild SDK or reset active modals/proofs!
  const healthChainId = health?.chainId;
  const healthRegistry = health?.addresses?.registry;
  const healthPool = health?.addresses?.pool;
  const healthPcsRouter = health?.addresses?.pcsRouter;
  const healthPcsFactory = health?.addresses?.pcsFactory;
  const healthWbnb = health?.addresses?.wrappedNative;
  const healthPresetId = health?.presetId;
  const healthDeployBlock = health?.deployBlock;

  const cfg = useMemo(
    () =>
      loadWebConfig(
        healthChainId != null ||
          healthRegistry ||
          healthPool ||
          healthPcsRouter ||
          healthPcsFactory ||
          healthWbnb ||
          healthPresetId ||
          healthDeployBlock
          ? {
              ok: true,
              chainId: healthChainId,
              presetId: healthPresetId,
              deployBlock: healthDeployBlock,
              addresses: {
                ...(healthRegistry ? { registry: healthRegistry } : {}),
                ...(healthPool ? { pool: healthPool } : {}),
                ...(healthPcsRouter ? { pcsRouter: healthPcsRouter } : {}),
                ...(healthPcsFactory ? { pcsFactory: healthPcsFactory } : {}),
                ...(healthWbnb ? { wrappedNative: healthWbnb } : {}),
              },
            }
          : null
      ),
    [
      healthChainId,
      healthRegistry,
      healthPool,
      healthPcsRouter,
      healthPcsFactory,
      healthWbnb,
      healthPresetId,
      healthDeployBlock,
    ]
  );
  const sdk = useMemo(() => buildWebSdk(cfg, walletClient), [cfg, walletClient]);
  const trading = useMemo(() => buildTradingClient(cfg, walletClient), [cfg, walletClient]);

  const loadMarkets = useCallback(async () => {
    setLoading(true);
    try {
      const [h, list] = await Promise.all([
        apiGet<ServiceHealth>("/health").catch(() => null),
        apiGet<TokenListResponse>("/api/tokens"),
      ]);
      if (h) setHealth(h);
      setTokens(list.tokens);
      setOffline(false);
    } catch {
      setOffline(true);
    } finally {
      setLoading(false);
    }
  }, []);

  const loadDetail = useCallback(async (addr: string, opts?: { silent?: boolean }) => {
    if (!addr) return;
    const reqId = ++detailReqIdRef.current;
    detailAbortRef.current?.abort();
    const ac = new AbortController();
    detailAbortRef.current = ac;

    if (!opts?.silent) setDetailLoading(true);
    try {
      const d = await apiGet<TokenDetailResponse>(`/api/tokens/${addr}`, ac.signal);
      if (reqId !== detailReqIdRef.current || ac.signal.aborted) return;
      setDetail(d);
    } catch {
      if (reqId !== detailReqIdRef.current || ac.signal.aborted) return;
      if (!opts?.silent) setDetail(null);
    } finally {
      if (reqId === detailReqIdRef.current && !opts?.silent) {
        setDetailLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadMarkets();
    const id = window.setInterval(() => void loadMarkets(), 12000);
    return () => window.clearInterval(id);
  }, [loadMarkets]);

  useEffect(() => {
    if (view === "token" && selectedToken) {
      setDetail((cur) =>
        cur && cur.token.address.toLowerCase() === selectedToken.toLowerCase() ? cur : null
      );
      void loadDetail(selectedToken);
      const id = window.setInterval(() => void loadDetail(selectedToken, { silent: true }), 6000);
      return () => {
        window.clearInterval(id);
        detailReqIdRef.current++;
        detailAbortRef.current?.abort();
      };
    }
    detailReqIdRef.current++;
    detailAbortRef.current?.abort();
    return undefined;
  }, [view, selectedToken, loadDetail]);

  // Sync URL hash cleanly (`#/token/0x...`, `#/verify/0x...`, `#/launch`, `#/`)
  useEffect(() => {
    const applyHash = () => {
      const h = window.location.hash || "";
      const tokenMatch = h.match(/^#\/token\/(0x[0-9a-fA-F]{40})$/);
      if (tokenMatch) {
        setSelectedToken(tokenMatch[1]!);
        setView("token");
        return;
      }
      const verifyMatch = h.match(/^#\/verify\/(0x[0-9a-fA-F]{40})$/);
      if (verifyMatch) {
        setSelectedToken(verifyMatch[1]!);
        setView("verify");
        return;
      }
      if (h === "#/launch" || h === "#/create") {
        setView("launch");
        return;
      }
      if (h === "#/portfolio" || h === "#/claim") {
        setView("portfolio");
        return;
      }
      setView("markets");
    };
    applyHash();
    window.addEventListener("hashchange", applyHash);
    return () => window.removeEventListener("hashchange", applyHash);
  }, []);

  function openToken(addr: string) {
    setSelectedToken(addr);
    setView("token");
    window.location.hash = `#/token/${addr}`;
  }

  function openVerify(addr: string) {
    setSelectedToken(addr);
    setView("verify");
    window.location.hash = `#/verify/${addr}`;
  }

  function openView(next: "markets" | "launch" | "portfolio") {
    setView(next);
    window.location.hash = next === "launch" ? "#/launch" : next === "portfolio" ? "#/portfolio" : "#/legacy";
  }

  async function handleConnect() {
    try {
      const res = await connectBrowserWallet();
      setWalletAddr(res.account);
      setWalletClient(res.wallet);
      setWalletChainId(res.chainId);
      notify(l(`Connected ${shortAddr(res.account)}`, `已连接 ${shortAddr(res.account)}`), "ok");
    } catch (err) {
      const msg = err instanceof Error && err.message === "no_browser_wallet"
        ? l("No EVM wallet extension detected.", "未检测到浏览器钱包扩展（如 MetaMask / OKX）。")
        : l("Wallet connection cancelled.", "已取消连接钱包。");
      notify(msg, "err");
    }
  }

  function toggleStar(addr: string) {
    setStars((prev) => (prev.includes(addr) ? prev.filter((x) => x !== addr) : [...prev, addr]));
  }

  const favoriteButton = (item: TokenItem) => (
    <button
      type="button"
      className={stars.includes(item.address) ? "ico selected" : "ico"}
      title={l("Watchlist", "自选")}
      onClick={(e) => {
        e.stopPropagation();
        toggleStar(item.address);
      }}
    >
      <Icon name="star" size={14} />
    </button>
  );

  return (
    <>
      <header>
        <nav>
          <button type="button" className="id" onClick={() => { window.location.hash = "#/"; }} title="返回 0xcat 主网" style={{ padding: "4px 6px" }}>
            <img src="/brand/cat-logo.png" alt="0xFour" width={28} height={28} />
            <b style={{ fontSize: 16, letterSpacing: "-0.03em" }}>0xFour · 测试网</b>
            <span className="pill sealed desk">Legacy</span>
          </button>

          <div className="search">
            <Icon name="search" size={15} />
            <input
              ref={searchRef}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                if (view !== "markets") openView("markets");
              }}
              placeholder={l("Search tokens, symbols, or 0x address...", "搜索代币名称、代码或 0x 地址...")}
            />
            <kbd className="desk">/</kbd>
          </div>

          <button
            type="button"
            className={view === "markets" ? "desk selected" : "desk"}
            onClick={() => openView("markets")}
          >
            {l("Markets", "发射广场")}
          </button>
          <button
            type="button"
            className={view === "launch" ? "desk selected" : "desk"}
            onClick={() => openView("launch")}
          >
            <Icon name="rocket" size={15} />
            {l("Create Token", "发币工作室")}
          </button>
          <button
            type="button"
            className={view === "portfolio" ? "desk selected" : "desk"}
            onClick={() => openView("portfolio")}
          >
            <Icon name="shield-check" size={15} />
            {l("My Claims", "我的认购")}
          </button>

          <button type="button" className="ico" onClick={() => setZh((v) => !v)} title="Language">
            {zh ? "EN" : "中文"}
          </button>
          <button
            type="button"
            className="ico"
            onClick={() => setTheme((t) => (t === "light" ? "dark" : "light"))}
            title={l("Toggle theme", "切换主题")}
          >
            <Icon name={theme === "light" ? "moon" : "sun"} size={16} />
          </button>

          <button
            type="button"
            className={walletAddr ? "gray" : "primary"}
            onClick={() => void handleConnect()}
          >
            <Icon name="wallet" size={15} />
            <span className="desk">{walletAddr ? shortAddr(walletAddr) : l("Connect", "连接钱包")}</span>
          </button>
        </nav>
      </header>

      {/* Mobile bottom navigation (the desktop nav items are hidden under 850px) */}
      <div id="mobile">
        <button
          type="button"
          className={view === "markets" ? "selected" : ""}
          onClick={() => openView("markets")}
        >
          <Icon name="chart-candlestick" size={18} />
          {l("Markets", "广场")}
        </button>
        <button
          type="button"
          className={view === "launch" ? "selected" : ""}
          onClick={() => openView("launch")}
        >
          <Icon name="rocket" size={18} />
          {l("Create", "发币")}
        </button>
        <button
          type="button"
          className={view === "portfolio" ? "selected" : ""}
          onClick={() => openView("portfolio")}
        >
          <Icon name="shield-check" size={18} />
          {l("Claim", "领币")}
        </button>
        <button type="button" onClick={() => void handleConnect()}>
          <Icon name="wallet" size={18} />
          {walletAddr ? shortAddr(walletAddr) : l("Connect", "连接")}
        </button>
      </div>

      {/* Live ticker rail */}
      {tokens.length > 0 && (
        <div id="rail">
          <div className="row">
            <small>{l("Live on BSC Testnet", "BSC Testnet 实时发射")}:</small>
            {tokens.slice(0, 10).map((t) => (
              <button type="button" key={t.address} onClick={() => openToken(t.address)}>
                <b>${t.symbol}</b>
                {t.change24h != null ? <Change value={t.change24h} /> : <small>{t.launch.participantCount}t</small>}
              </button>
            ))}
          </div>
        </div>
      )}

      {walletAddr && walletChainId != null && walletChainId !== cfg.chainId && (
        <div style={{ background: "var(--warm)", color: "var(--gold)", padding: "8px 16px", textAlign: "center", fontSize: 12.5 }}>
          {l(
            `Wallet is on chain ${walletChainId}. Please switch to BSC Testnet (${cfg.chainId}).`,
            `当前钱包网络为 ${walletChainId}，请切换至 BSC Testnet (${cfg.chainId})。`
          )}
        </div>
      )}

      <main>
        {view === "markets" && (
          <Market
            filter={filter}
            setFilter={setFilter}
            sort={sort}
            setSort={setSort}
            tokens={tokens}
            zh={zh}
            ts={ts}
            query={query}
            open={openToken}
            favorite={favoriteButton}
            stars={stars}
            watch={watch}
            toggle={() => setWatch((v) => !v)}
            loading={loading}
            offline={offline}
            retry={() => void loadMarkets()}
            reset={() => {
              setFilter(0);
              setQuery("");
              setWatch(false);
            }}
            create={() => openView("launch")}
            my={() => openView("portfolio")}
          />
        )}

        {view === "launch" && (
          <LaunchStudio
            sdk={sdk}
            health={health}
            walletAddr={walletAddr}
            onConnect={() => void handleConnect()}
            onDeployed={async (tokenAddr) => {
              await loadMarkets();
              openToken(tokenAddr);
            }}
            zh={zh}
            notify={notify}
          />
        )}

        {view === "portfolio" && (
          <PortfolioView
            sdk={sdk}
            tokens={tokens}
            walletAddr={walletAddr}
            walletChainId={walletChainId}
            chainId={cfg.chainId}
            onConnect={() => void handleConnect()}
            onOpenToken={openToken}
            onRefresh={() => void loadMarkets()}
            notify={notify}
            zh={zh}
          />
        )}

        {view === "token" && (
          <TokenRoom
            detail={detail}
            loading={detailLoading}
            sdk={sdk}
            trading={trading}
            walletAddr={walletAddr}
            walletChainId={walletChainId}
            onConnect={() => void handleConnect()}
            notify={notify}
            zh={zh}
            theme={theme}
            ts={ts}
            chainId={cfg.chainId}
            onBack={() => openView("markets")}
            onRefresh={() => void loadDetail(selectedToken)}
            favorite={detail ? favoriteButton(detail.token) : null}
            onVerify={() => openVerify(selectedToken)}
          />
        )}

        {view === "verify" && selectedToken && (
          <VerifyView
            sdk={sdk}
            token={selectedToken as Address}
            chainId={cfg.chainId}
            zh={zh}
            onBack={() => openToken(selectedToken)}
          />
        )}
      </main>

      <footer>
        <div className="between" style={{ flexWrap: "wrap", gap: 10 }}>
          <span>
            {l(
              "0xFour V3 · BSC Testnet developer-owned isolated OpenFour proxies reusing pinned official implementations (not an official Four.meme listing).",
              "0xFour V3 · 当前运行在项目自有 BSC Testnet 隔离 OpenFour 代理部署上（复用官方实现），非官方已上线状态。"
            )}
          </span>
          <span>
            Pool: {shortAddr(cfg.pool)} · Preset #{cfg.presetId.toString()} ·{" "}
            <a className="violet" href="/credits.txt" target="_blank" rel="noreferrer">
              Credits
            </a>
          </span>
        </div>
      </footer>

      {toast && (
        <div
          role="status"
          style={{
            position: "fixed",
            bottom: 24,
            left: "50%",
            transform: "translateX(-50%)",
            padding: "10px 18px",
            borderRadius: 999,
            background: toast.tone === "err" ? "var(--red)" : "var(--gBg)",
            color: toast.tone === "err" ? "var(--bad)" : "var(--good)",
            border: "1px solid currentColor",
            fontWeight: 650,
            zIndex: 50,
            boxShadow: "0 12px 28px rgba(0,0,0,0.18)",
          }}
        >
          {toast.msg}
        </div>
      )}
    </>
  );
}
