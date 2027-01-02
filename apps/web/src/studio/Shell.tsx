import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Address } from "viem";
import { TopBar } from "../components/TopBar";
import { useTradingAccount } from "../components/TradingAccount";
import { Icon } from "../components/UI";
import { tokenUrl, useRead, type Watch } from "../components/SpotShared";
import { reviewMode } from "../lib/review";
import { visitToken } from "../lib/recent";
import type { Listing, Snapshot } from "../lib/spot";
import { Brand, Specimen } from "./Brand";
import { Action, Finder, Panel, Theme } from "./Controls";
import { FlywheelPage, DocsPage } from "./EngagementPages";
import { Market } from "./Market";
import { QuickPanel } from "./QuickPanel";
import { SideFeed } from "./SideFeed";
import { Watchlist } from "./Watchlist";

const titles = {
  market: "发现市场", issue: "发行代币", wallet: "我的资产", flywheel: "飞轮", docs: "文档",
  watch: "我的自选", token: "交易终端",
};
const navigation = [
  ["market", "layout-grid", "市场"], ["issue", "rocket", "发币"], ["wallet", "wallet", "资产"],
  ["flywheel", "refresh-cw", "飞轮"], ["docs", "file-text", "文档"],
] as const;
const panels = { search: "搜索代币", settings: "设置", holdings: "快捷查看持仓", scenes: "预览场景" };
const motions = { reduced: "减少动效", standard: "标准", strong: "增强" };
const empty: Listing[] = [];
const settings = "0xcat.studio.";
function preference(key: string) {
  try { return localStorage.getItem(settings + key); } catch { return null; }
}
function persist(key: string, value: string) {
  try { localStorage.setItem(settings + key, value); } catch { /* Session only. */ }
}

import type { SpotProps } from "../Spot";
type Props = SpotProps & {
  page: keyof typeof titles;
  watch: Watch;
  dark: boolean;
  setDark: (dark: boolean) => void;
  login: () => void;
  children: ReactNode;
};

export function Shell({ hash, page, watch, preview, demo, dark, setDark, login, children }: Props) {
  const { activities, session } = useTradingAccount();
  const [panel, open] = useState<keyof typeof panels>();
  const [collapsed, collapse] = useState(false);
  const [variant, choose] = useState(() => {
    const saved = Number(preference("mark"));
    return saved === 1 || saved === 2 ? saved : 0;
  });
  const [motion, changeMotion] = useState(() => preference("motion") || "standard");
  const { data, error, retry } = useRead<Snapshot>(demo ? "" : "markets", 6000, 0, true);
  const snapshot = demo?.snapshot ?? data;
  const rows = snapshot?.listings ?? empty;
  const incomplete = !!(error || snapshot?.partial || snapshot?.stale || (data && Date.now() - data.timestamp * 1000 > 60000));
  const saved = rows.filter((row) => watch.stars.includes(row.address));
  const pending = activities.some((a) => a.status === "pending" || a.status === "review");
  const [mobile, phone] = useState(() => typeof window !== "undefined" && matchMedia("(max-width: 960px)").matches);
  useEffect(() => {
    const query = matchMedia("(max-width: 960px)");
    const update = () => phone(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#101017" : "#f8f9fc");
  }, [dark]);
  useLayoutEffect(() => {
    document.documentElement.dataset.motion = motion;
    window.SakugaFX.setMotion(motion);
  }, [motion]);
  useLayoutEffect(() => {
    open(undefined);
    document.title = `0xcat · ${titles[page]}${demo ? " · 演示" : reviewMode ? " · 只读" : ""}`;
  }, [hash, page, !!demo]);
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || e.altKey || document.querySelector('dialog[open]:modal, [aria-modal="true"]')) return;
      if (e.composedPath().some((node) => node instanceof HTMLElement &&
        (node.isContentEditable || node.matches('input,textarea,select,[role="textbox"],[role="option"],[aria-haspopup="listbox"]')))) return;
      if ((e.key === "/" && !e.ctrlKey && !e.metaKey) || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k")) {
        e.preventDefault();
        open("search");
      }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, []);

  function navigate(next: string) {
    open(undefined);
    const path = next === "market" ? "#/" : "#/" + next;
    if (path === location.hash) window.scrollTo(0, 0);
    else location.hash = path;
  }
  function pick(address: Address) {
    const row = rows.find((r) => r.address.toLowerCase() === address.toLowerCase());
    if (row) visitToken(row);
    open(undefined);
    location.hash = tokenUrl(address);
  }
  const pickRow = (row: Listing) => pick(row.address);
  const feed = { snapshot, saved, live: !demo, incomplete, pick: pickRow };
  const nav = (small: boolean) => <nav aria-label={small ? "底部导航" : "主导航"}>
    {navigation.map(([key, icon, label]) => (
      <button key={key} title={titles[key]} aria-label={titles[key]}
        aria-current={key === (page === "watch" || page === "token" ? "market" : page) ? "page" : undefined}
        onClick={() => navigate(key)}>
        <Icon name={icon} size={20} />
        <span>{small ? label : titles[key]}{key === "wallet" && pending && " ·"}</span>
      </button>
    ))}
  </nav>;
  const theme = <Theme dark={dark} switchTo={(on) => {
    setDark(on);
    persist("theme", on ? "dark" : "light");
  }} />;
  const gear = <button className="design" title="设置" aria-label="设置" onClick={() => open("settings")}><Icon name="settings" size={20} /></button>;
  const brand = <Brand variant={variant} home={() => navigate("market")} />;
  const quick = <div className="quick-switches top-quick">
    <button title="我的自选" aria-label="我的自选" aria-pressed={page === "watch"} onClick={() => navigate(page === "watch" ? "market" : "watch")}>
      <Icon name="star" size={16} /><span className="quick-count">{watch.stars.length}</span>
    </button>
    <button title="快捷查看持仓" aria-label="快捷查看持仓" onClick={() => open("holdings")}><Icon name="wallet" size={16} /></button>
  </div>;
  const sceneSwitch = preview && <button className="switcher" onClick={() => open("scenes")} title="切换数据源">
    <Icon name="layers" />{preview.label}<Icon name="chevron-down" size={14} />
  </button>;
  const refresh = demo ? demo.refresh : retry;
  const start = useRef<number | undefined>(undefined);
  const [drag, stretch] = useState(0);
  return (
    <div className={`cat studio${collapsed ? " collapsed" : ""}`}>
      {!mobile && <aside className="side">
        {brand}
        <button className="fold" aria-label={collapsed ? "展开导航" : "折叠导航"} onClick={() => collapse(!collapsed)}>
          <Icon name={collapsed ? "chevron-right" : "arrow-left"} size={14} />
        </button>
        {nav(false)}
        {!collapsed && <SideFeed {...feed} />}
        {gear}
      </aside>}
      <div className="content">
        {reviewMode && <div className="cat-review"><strong>{demo ? "演示环境" : "只读预览"}</strong>
          {demo ? "资产与行情为虚构数据。" : "发行和交易已关闭。"}请勿充值。
        </div>}
        <header className="tools cat-bar">
          {mobile && brand}
          <div className="search-stack">
            <button className="search" aria-label="搜索代币" onClick={() => open("search")}>
              <Icon name="search" size={18} /><span>搜索代币或合约地址</span><kbd>⌘ K</kbd>
            </button>
            {quick}
          </div>
          {preview ? sceneSwitch : <span className="network"><Icon name="bnb" /> BSC 主网</span>}
          {!mobile && theme}
          {demo ? <button className="connect" onClick={() => navigate("wallet")}>演示资产</button> : <TopBar activeRoute={page} openLogin={login} />}
          {mobile && gear}
        </header>
        {mobile && <div className="phone-tools">{sceneSwitch}{quick}</div>}
        <main hidden={page !== "market"} className="market-page"
          onTouchStart={(event) => { start.current = !scrollY && event.touches.length === 1 ? event.touches[0]!.clientY : undefined; }}
          onTouchMove={(event) => {
            if (start.current != null && !scrollY) stretch(Math.max(0, Math.min(82, (event.touches[0]!.clientY - start.current) / 2)));
          }}
          onTouchCancel={() => { start.current = undefined; stretch(0); }}
          onTouchEnd={() => { if (drag > 55) refresh(); start.current = undefined; stretch(0); }}>
          {!!drag && <div className="pull" style={{ height: drag }}>{drag > 55 ? "松开刷新" : "下拉刷新"}</div>}
          <header className="intro">
            <div>
              <h1>发现下一只<em>潜力猫</em>。</h1>
              <p>独立钱包发行 · 可选隐私充值 · 仅展示 0xcat 发行的代币</p>
            </div>
            <Action onClick={() => navigate("issue")}><Icon name="rocket" size={18} /> 发行代币</Action>
          </header>
          {incomplete && <div className="warn" role="alert">{error || "链上行情延迟或不完整，暂停排名。"}<button onClick={retry}>重新读取</button></div>}
          {!snapshot && !error && <p className="loading" role="status">正在同步平台发行与成交…</p>}
          {snapshot && !rows.length && (incomplete ? <p className="loading">等待行情同步，暂时无法确认发行数量。</p> :
            <section className="empty-market">
              <Icon name="rocket" size={30} /><h2>市场暂时没有收录的代币</h2>
              <p>发行确认并完成收录后，行情会出现在这里。</p>
              <div className="line"><a href="#/docs">查看发行指南</a>{!demo && <button onClick={() => open("search")}>按合约地址查询</button>}</div>
            </section>)}
          {mobile && page === "market" && !!rows.length && <SideFeed {...feed} compact />}
          {snapshot && !!rows.length && <Market snapshot={incomplete ? { ...snapshot, stale: true } : snapshot} pick={pickRow} watch={watch} />}
          <footer className="status">
            <span>{demo ? "虚构演示数据" : "发行地址与交易在链上公开"}</span>
            {snapshot && <button onClick={refresh} aria-label="刷新行情"><Icon name="refresh-cw" size={14} />{demo ? "刷新演示" : "#" + snapshot.to}</button>}
          </footer>
        </main>
        {page === "watch" && <main><a className="market-back" href="#/">返回市场</a><Watchlist watch={watch} rows={rows} pick={pick} demo={!!demo} /></main>}
        {page === "docs" && <main className="standalone-main"><DocsPage chapter={hash.split("/")[2]} /></main>}
        {page === "flywheel" && <main className="standalone-main"><FlywheelPage snapshot={snapshot} incomplete={incomplete} demo={!!demo} /></main>}
        {children}
      </div>
      {mobile && nav(true)}
      {panel && <Panel title={panels[panel]} close={() => open(undefined)}>
        {panel === "scenes" && preview?.scenes}
        {panel === "search" && <Finder rows={rows} pick={pick} demo={!!demo} />}
        {panel === "holdings" && <QuickPanel key={session?.account} rows={rows} pick={pick} watch={watch} demo={demo?.positions()}
          login={() => { open(undefined); login(); }} />}
        {panel === "settings" && <>
          <Specimen variant={variant} choose={(v) => { choose(v); persist("mark", String(v)); }} />
          <div className="setting-row">深色主题{theme}</div>
          <div className="setting-row">交互动效<div className="line">{Object.entries(motions).map(([value, label]) => (
            <button key={value} aria-pressed={motion === value} onClick={() => { changeMotion(value); persist("motion", value); }}>{label}</button>
          ))}</div></div>
          <small>系统开启减少动态效果时，优先使用系统偏好。</small>
          {!reviewMode && <a href="#/legacy">旧版 0xFour 测试网 <Icon name="arrow-right" size={14} /></a>}
        </>}
      </Panel>}
    </div>
  );
}
