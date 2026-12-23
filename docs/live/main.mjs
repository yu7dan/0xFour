import { readMarket, readBalance } from "./chain.mjs";
import { lookupOrder } from "./order.mjs";
import { registration, checkRegistration } from "../verify-testnet.mjs";

const ADDR_RE = /^0x[0-9a-fA-F]{40}$/;
const HASH_RE = /^0x[0-9a-fA-F]{64}$/;
const EXPLORER = "https://testnet.bscscan.com";
const RPC_URL = "https://bsc-testnet-dataseed.bnbchain.org";

const translations = {
  en: {
    "meta.title": "0xFour · BSC Testnet live dashboard",
    "a11y.skip": "Skip to content",
    "nav.home": "0xFour home",
    "nav.primary": "Primary navigation",
    "nav.back": "← Walkthrough",
    "nav.practice": "Launch practice",
    "lang.switchToZh": "Switch to Chinese",
    "lang.switchToEn": "Switch to English",
    "hero.eyebrow": "Live markets",
    "hero.title": "BSC Testnet",
    "hero.subtitle":
      "Recent launches, deposit orders and tBNB balances. Read-only — no signatures.",
    "disclosure.top":
      "Queries send the public address or transaction hash you enter to public BSC testnet RPC nodes. Nothing is saved in this browser.",
    "market.title": "Recent market window",
    "market.subtitle": "Projects launched in the latest 5,000 blocks.",
    "market.refresh": "Refresh",
    "market.refreshing": "Refreshing…",
    "market.loading": "Loading market window from public RPC…",
    "market.errorTitle": "Could not load the market window.",
    "market.errorBody":
      "The public RPC did not respond. Check your connection and retry.",
    "market.retry": "Retry",
    "market.stale":
      "Refresh failed. Showing the previous result, which may be out of date.",
    "market.staleBadge": "Stale",
    "market.emptyTitle": "No launches in this window.",
    "market.emptyBody": "No launches were found in this block range.",
    "market.emptyCta": "Try a practice launch",
    "market.range": "Exact block range",
    "market.projects": "Projects",
    "market.time": "Snapshot time",
    "market.col.token": "Token",
    "market.col.creator": "Creator",
    "market.col.tx": "Transaction",
    "market.col.block": "Block",
    "market.viewToken": "Token ↗",
    "market.viewCreator": "Creator ↗",
    "market.viewTx": "Transaction ↗",
    "market.blockLink": "Block {block} ↗",
    "preset.title": "Live preset verification",
    "preset.subtitle":
      "Checks the public registration receipt, contract links and preset 900040001 on BSC Testnet.",
    "preset.button": "Verify preset",
    "preset.checkingButton": "Checking…",
    "preset.checking": "Checking public BSC Testnet nodes…",
    "preset.match": "Preset matches at block {block}.",
    "preset.mismatch":
      "Mismatch: on-chain records differ from the published registration.",
    "preset.offline":
      "Offline or RPC unavailable. Verification could not complete — try again.",
    "preset.networkErrorHint":
      "This is a connectivity failure, not a mismatch result.",
    "preset.presetLabel": "Preset {value}",
    "preset.receipt": "Registration receipt ↗",
    "preset.router": "Router contract ↗",
    "preset.blockLink": "Block {block} ↗",
    "wallet.title": "Test wallet & balance",
    "wallet.subtitle":
      "Connect an injected test wallet or paste any public address. Read-only: no signing, no sending.",
    "wallet.connect": "Connect test wallet",
    "wallet.connecting": "Connecting…",
    "wallet.disconnect": "Disconnect",
    "wallet.connected": "Connected",
    "wallet.wrongNetworkPill": "Wrong network",
    "wallet.noProvider":
      "No injected wallet detected. Paste a public address below instead.",
    "wallet.connectError": "Wallet connection was rejected or failed.",
    "wallet.noAccount": "The wallet returned no account.",
    "wallet.wrongNetwork":
      "Wrong network. Switch your wallet to BSC Testnet (Chain ID 97 / 0x61, currency tBNB) before querying the connected account.",
    "wallet.networkDetails": "Network details",
    "wallet.chainId": "Chain ID",
    "wallet.chainIdValue": "97 (0x61)",
    "wallet.currency": "Currency",
    "wallet.currencyValue": "tBNB only",
    "wallet.rpc": "Public RPC",
    "wallet.explorer": "Explorer",
    "wallet.disconnectNote":
      "Disconnect clears this page only and does not revoke the wallet's site permission.",
    "wallet.account": "Account",
    "wallet.queryBalance": "Query balance",
    "wallet.addressLabel": "Public address",
    "wallet.addressPlaceholder": "0x… (40 hex characters)",
    "wallet.balanceButton": "Read balance",
    "wallet.balanceLoading": "Reading balance…",
    "wallet.invalidAddress":
      "Enter a valid 0x address with 40 hex characters.",
    "wallet.balanceLabel": "Balance",
    "wallet.balanceError":
      "Could not read the balance from public RPC. Retry when the node is reachable.",
    "wallet.balanceNote":
      "Addresses are sent to public BSC testnet nodes when queried.",
    "wallet.balanceTitle": "tBNB balance",
    "wallet.connectHint":
      "Only your public account address is requested. No signature or transaction is created.",
    "order.title": "Deposit order lookup",
    "order.subtitle":
      "Look up a sealed-order deposit by its transaction hash.",
    "order.hashLabel": "Deposit transaction hash",
    "order.hashPlaceholder": "0x… (64 hex characters)",
    "order.button": "Look up order",
    "order.loading": "Looking up the deposit on BSC Testnet…",
    "order.notFound": "No order was found for this deposit transaction hash.",
    "order.error":
      "Could not query public RPC. Check your connection and retry.",
    "order.errorHint": "The lookup failed before a result was returned.",
    "order.invalidHash":
      "Enter a valid 0x transaction hash with 64 hex characters.",
    "order.limit":
      "Read-only lookup. It cannot recover order secrets, and it never signs or sends transactions.",
    "order.explorer": "View deposit on explorer ↗",
    "order.status": "Status",
    "order.status1": "Committed",
    "order.status2": "Revealed",
    "order.status3": "Refunded",
    "order.statusUnknown": "Status {n}",
    "order.depositTier": "Locked deposit tier",
    "order.token": "Token",
    "order.commitId": "Commitment ID",
    "order.payer": "Payer",
    "order.block": "Deposit block",
    "order.depositedAt": "Deposited at",
    "order.checkedAt": "Checked at",
    "order.tx": "Deposit transaction",
    "order.hashNote":
      "Transaction hashes are sent to public BSC testnet nodes when queried.",
    "order.samplesTitle": "ORBIT97 sample deposits",
    "order.launchTx": "ORBIT97 launch tx ↗",
    "order.samplesNote":
      "Check either order on BSC Testnet. Test tokens have no monetary value.",
    "order.sample1": "Demo deposit 1",
    "order.sample2": "Demo deposit 2",
    "order.blockLink": "Block {block} ↗",
    "order.addressLink": "Explorer ↗",
    "footer.network": "Chain ID 97 · tBNB only",
    "footer.note":
      "Read-only. No wallet signatures, no transactions, no storage, no analytics.",
  },
  zh: {
    "meta.title": "0xFour · BSC 测试网实时面板",
    "a11y.skip": "跳到主要内容",
    "nav.home": "0xFour 首页",
    "nav.primary": "主导航",
    "nav.back": "← 返回演示",
    "nav.practice": "发币演练",
    "lang.switchToZh": "切换到中文",
    "lang.switchToEn": "切换到英文",
    "hero.eyebrow": "链上市场",
    "hero.title": "BSC 测试网",
    "hero.subtitle": "近期发射、押金订单与 tBNB 余额查询。只读，不签名。",
    "disclosure.top":
      "查询会将你输入的公开地址或交易哈希发送至公共 BSC 测试网 RPC 节点，浏览器中不保存任何数据。",
    "market.title": "近期市场窗口",
    "market.subtitle": "最近 5,000 个区块内发射的项目。",
    "market.refresh": "刷新",
    "market.refreshing": "刷新中…",
    "market.loading": "正在通过公共 RPC 读取市场窗口…",
    "market.errorTitle": "无法读取市场窗口。",
    "market.errorBody": "公共 RPC 未响应，请检查网络后重试。",
    "market.retry": "重试",
    "market.stale": "刷新失败。当前显示上一次结果，可能已过期。",
    "market.staleBadge": "已过期",
    "market.emptyTitle": "此窗口内没有项目。",
    "market.emptyBody": "该区块范围内未发现发射项目。",
    "market.emptyCta": "体验模拟发币",
    "market.range": "精确区块范围",
    "market.projects": "项目数",
    "market.time": "快照时间",
    "market.col.token": "代币",
    "market.col.creator": "创建者",
    "market.col.tx": "交易",
    "market.col.block": "区块",
    "market.viewToken": "代币 ↗",
    "market.viewCreator": "创建者 ↗",
    "market.viewTx": "交易 ↗",
    "market.blockLink": "区块 {block} ↗",
    "preset.title": "实时预设核对",
    "preset.subtitle":
      "在 BSC 测试网上核对公开注册回执、合约关联与预设 900040001。",
    "preset.button": "核对预设",
    "preset.checkingButton": "核对中…",
    "preset.checking": "正在核对公共 BSC 测试网节点…",
    "preset.match": "预设一致，核对区块 {block}。",
    "preset.mismatch": "记录不一致：链上数据与公开注册信息不符。",
    "preset.offline": "离线或 RPC 不可用，未能完成核对，请重试。",
    "preset.networkErrorHint": "这是连接失败，并非记录不一致。",
    "preset.presetLabel": "预设 {value}",
    "preset.receipt": "注册回执 ↗",
    "preset.router": "路由合约 ↗",
    "preset.blockLink": "区块 {block} ↗",
    "wallet.title": "测试钱包与余额",
    "wallet.subtitle":
      "连接浏览器测试钱包或粘贴任意公开地址。只读操作：不签名，不发交易。",
    "wallet.connect": "连接测试钱包",
    "wallet.connecting": "连接中…",
    "wallet.disconnect": "断开连接",
    "wallet.connected": "已连接",
    "wallet.wrongNetworkPill": "网络不匹配",
    "wallet.noProvider": "未检测到浏览器钱包，请在下方粘贴公开地址。",
    "wallet.connectError": "钱包连接被拒绝或失败。",
    "wallet.noAccount": "钱包未返回账户。",
    "wallet.wrongNetwork":
      "网络不匹配。请将钱包切换至 BSC 测试网（链 ID 97 / 0x61，货币 tBNB）后再查询已连接账户。",
    "wallet.networkDetails": "网络参数",
    "wallet.chainId": "链 ID",
    "wallet.chainIdValue": "97 (0x61)",
    "wallet.currency": "货币",
    "wallet.currencyValue": "仅限 tBNB",
    "wallet.rpc": "公共 RPC",
    "wallet.explorer": "浏览器",
    "wallet.disconnectNote": "断开仅清除本页状态，不会撤销钱包的站点授权。",
    "wallet.account": "账户",
    "wallet.queryBalance": "查询余额",
    "wallet.addressLabel": "公开地址",
    "wallet.addressPlaceholder": "0x…（40 位十六进制字符）",
    "wallet.balanceButton": "读取余额",
    "wallet.balanceLoading": "正在读取余额…",
    "wallet.invalidAddress": "请输入有效的 0x 地址（40 位十六进制字符）。",
    "wallet.balanceLabel": "余额",
    "wallet.balanceError": "无法从公共 RPC 读取余额，请在节点可用时重试。",
    "wallet.balanceNote": "查询时地址会发送至公共 BSC 测试网节点。",
    "wallet.balanceTitle": "tBNB 余额",
    "wallet.connectHint": "仅请求公开账户地址，不会创建签名或交易。",
    "order.title": "押金订单查询",
    "order.subtitle": "通过押金交易哈希查询密封订单。",
    "order.hashLabel": "押金交易哈希",
    "order.hashPlaceholder": "0x…（64 位十六进制字符）",
    "order.button": "查询订单",
    "order.loading": "正在 BSC 测试网上查询押金…",
    "order.notFound": "未找到该押金交易哈希对应的订单。",
    "order.error": "无法查询公共 RPC，请检查网络后重试。",
    "order.errorHint": "查询失败，未返回结果。",
    "order.invalidHash": "请输入有效的 0x 交易哈希（64 位十六进制字符）。",
    "order.limit": "仅只读查询，无法恢复订单秘密，也不会签名或发送交易。",
    "order.explorer": "在浏览器查看押金 ↗",
    "order.status": "状态",
    "order.status1": "已承诺",
    "order.status2": "已揭晓",
    "order.status3": "已退款",
    "order.statusUnknown": "状态 {n}",
    "order.depositTier": "锁定押金档位",
    "order.token": "代币",
    "order.commitId": "承诺 ID",
    "order.payer": "付款地址",
    "order.block": "押金区块",
    "order.depositedAt": "押金时间",
    "order.checkedAt": "核对时间",
    "order.tx": "押金交易",
    "order.hashNote": "查询时交易哈希会发送至公共 BSC 测试网节点。",
    "order.samplesTitle": "ORBIT97 链上订单",
    "order.launchTx": "查看发行交易 ↗",
    "order.samplesNote": "选择一笔订单，直接从 BSC 测试网核对。测试币无实际价值。",
    "order.sample1": "认购订单 1",
    "order.sample2": "认购订单 2",
    "order.blockLink": "区块 {block} ↗",
    "order.addressLink": "浏览器 ↗",
    "footer.network": "链 ID 97 · 仅限 tBNB",
    "footer.note":
      "只读面板。不请求钱包签名，不发送交易，不存储数据，无统计追踪。",
  },
};

const state = {
  market: {
    data: null,
    loading: false,
    error: false,
    stale: false,
    fetchedAt: null,
  },
  preset: { phase: "idle", block: null },
  wallet: { account: null, chainId: null, status: "idle", errorKey: null },
  balance: { phase: "idle", address: null, value: null, formError: null },
  order: { phase: "idle", hash: null, data: null, formError: null },
};

let lang = detectLang();
let marketGen = 0;
let presetGen = 0;
let connectGen = 0;
let walletSyncGen = 0;
let balanceGen = 0;
let orderGen = 0;
let walletListening = false;
const eventAttached = new WeakSet();

function detectLang() {
  let param = null;
  try {
    param = new URLSearchParams(window.location.search).get("lang");
  } catch (error) {
    param = null;
  }
  if (param && /^zh/i.test(param)) return "zh";
  if (param && /^en/i.test(param)) return "en";
  return (navigator.language || "").toLowerCase().startsWith("zh")
    ? "zh"
    : "en";
}

function updateUrlLang() {
  try {
    const url = new URL(window.location.href);
    url.searchParams.set("lang", lang);
    window.history.replaceState(
      null,
      "",
      url.pathname + url.search + url.hash,
    );
  } catch (error) {
    // URL updates are optional when history is unavailable.
  }
}

function t(key, vars) {
  const table = translations[lang] || translations.en;
  let text = Object.prototype.hasOwnProperty.call(table, key)
    ? table[key]
    : translations.en[key];
  if (text === undefined) text = key;
  if (vars) {
    for (const [name, value] of Object.entries(vars)) {
      text = text.split(`{${name}}`).join(String(value));
    }
  }
  return text;
}

function $(id) {
  return document.getElementById(id);
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function hasValue(value) {
  return value !== undefined && value !== null && value !== "";
}

function textValue(value) {
  return hasValue(value) ? String(value) : "—";
}

function externalLink(text, href, className) {
  const link = el("a", className || "mini-link", text);
  link.href = href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  return link;
}

function explorerAddress(value) {
  return typeof value === "string" && ADDR_RE.test(value)
    ? `${EXPLORER}/address/${value}`
    : null;
}

function explorerTx(value) {
  return typeof value === "string" && HASH_RE.test(value)
    ? `${EXPLORER}/tx/${value}`
    : null;
}

function explorerBlock(value) {
  if (!hasValue(value)) return null;
  const block = Number(value);
  return Number.isInteger(block) && block >= 0
    ? `${EXPLORER}/block/${block}`
    : null;
}

function formatTime(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  // Accept unix seconds and millisecond timestamps.
  const milliseconds = number > 1e12 ? number : number * 1000;
  const date = new Date(milliseconds);
  if (Number.isNaN(date.getTime())) return "—";
  const locale = lang === "zh" ? "zh-CN" : "en-US";
  try {
    return new Intl.DateTimeFormat(locale, {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).format(date);
  } catch (error) {
    return date.toISOString();
  }
}

function normalizeChainId(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const trimmed = value.trim().toLowerCase();
    const parsed = trimmed.startsWith("0x")
      ? parseInt(trimmed, 16)
      : parseInt(trimmed, 10);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function applyStatic() {
  document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
  document.title = t("meta.title");
  document.querySelectorAll("[data-i18n]").forEach((node) => {
    node.textContent = t(node.dataset.i18n);
  });
  document.querySelectorAll("[data-i18n-placeholder]").forEach((node) => {
    node.placeholder = t(node.dataset.i18nPlaceholder);
  });
  document.querySelectorAll("[data-i18n-aria-label]").forEach((node) => {
    node.setAttribute("aria-label", t(node.dataset.i18nAriaLabel));
  });
  const langLabel = $("lang-label");
  if (langLabel) langLabel.textContent = lang === "zh" ? "EN" : "中文";
  const langButton = $("lang-btn");
  if (langButton) {
    langButton.setAttribute(
      "aria-label",
      t(lang === "zh" ? "lang.switchToEn" : "lang.switchToZh"),
    );
  }
}

/* Market window */
async function loadMarket() {
  if (state.market.loading) return;
  const gen = ++marketGen;
  state.market.loading = true;
  state.market.error = false;
  renderMarket();
  try {
    const data = await readMarket();
    if (gen !== marketGen) return;
    if (!data || typeof data !== "object" || !Array.isArray(data.projects)) {
      throw new Error("Invalid market response");
    }
    state.market.data = data;
    state.market.loading = false;
    state.market.error = false;
    state.market.stale = false;
    state.market.fetchedAt = Date.now();
  } catch (error) {
    if (gen !== marketGen) return;
    state.market.loading = false;
    state.market.error = true;
    state.market.stale = Boolean(state.market.data);
  }
  renderMarket();
}

function statBox(labelKey, value, mono) {
  const box = el("div", "stat");
  box.append(el("span", "stat-label", t(labelKey)));
  box.append(
    el("span", "stat-value" + (mono ? " mono" : ""), textValue(value)),
  );
  return box;
}

function projectField(labelKey, value, mono) {
  const wrap = el("div", "pfield");
  wrap.append(el("span", "plabel", t(labelKey)));
  const node = el(
    mono ? "code" : "span",
    "pvalue" + (mono ? " addr" : ""),
    textValue(value),
  );
  if (mono && hasValue(value)) node.title = String(value);
  wrap.append(node);
  return wrap;
}

function renderProject(project) {
  const item = el("li", "project");
  const fields = el("div", "project-fields");
  fields.append(
    projectField("market.col.token", project && project.token, true),
    projectField("market.col.creator", project && project.creator, true),
    projectField("market.col.tx", project && project.tx, true),
    projectField("market.col.block", project && project.block, false),
  );
  item.append(fields);

  const links = el("div", "project-links");
  const tokenHref = explorerAddress(project && project.token);
  const creatorHref = explorerAddress(project && project.creator);
  const txHref = explorerTx(project && project.tx);
  const blockHref = explorerBlock(project && project.block);
  if (tokenHref) {
    links.append(externalLink(t("market.viewToken"), tokenHref));
  }
  if (creatorHref) {
    links.append(externalLink(t("market.viewCreator"), creatorHref));
  }
  if (txHref) {
    links.append(externalLink(t("market.viewTx"), txHref));
  }
  if (blockHref) {
    links.append(
      externalLink(
        t("market.blockLink", { block: textValue(project.block) }),
        blockHref,
      ),
    );
  }
  if (links.childNodes.length) item.append(links);
  return item;
}

function renderMarket() {
  const market = state.market;
  const refreshButton = $("market-refresh");
  const refreshLabel = $("market-refresh-label");
  const badge = $("market-badge");
  const staleBox = $("market-stale");
  const body = $("market-body");
  if (!refreshButton || !body) return;

  refreshButton.disabled = market.loading;
  refreshButton.classList.toggle("is-loading", market.loading);
  if (refreshLabel) {
    refreshLabel.textContent = market.loading
      ? t("market.refreshing")
      : t("market.refresh");
  }

  if (badge) {
    if (market.stale && market.data) {
      badge.hidden = false;
      badge.className = "pill pill-warn";
      badge.textContent = t("market.staleBadge");
    } else {
      badge.hidden = true;
      badge.textContent = "";
    }
  }

  if (staleBox) {
    staleBox.replaceChildren();
    if (market.stale && market.data) {
      staleBox.hidden = false;
      staleBox.append(el("span", null, t("market.stale")));
      const retry = el("button", "btn btn-small btn-warn", t("market.retry"));
      retry.type = "button";
      retry.disabled = market.loading;
      retry.addEventListener("click", loadMarket);
      staleBox.append(retry);
    } else {
      staleBox.hidden = true;
    }
  }

  body.replaceChildren();
  if (!market.data) {
    if (market.loading) {
      const loading = el("div", "state state-loading");
      loading.append(el("span", "spinner"));
      loading.append(el("p", null, t("market.loading")));
      body.append(loading);
    } else if (market.error) {
      const failure = el("div", "state state-error");
      failure.append(el("strong", null, t("market.errorTitle")));
      failure.append(el("p", null, t("market.errorBody")));
      const retry = el("button", "btn btn-primary btn-small", t("market.retry"));
      retry.type = "button";
      retry.addEventListener("click", loadMarket);
      failure.append(retry);
      body.append(failure);
    }
    return;
  }

  const data = market.data;
  const projects = Array.isArray(data.projects) ? data.projects : [];
  const rangeText =
    hasValue(data.from) && hasValue(data.to)
      ? `${data.from} – ${data.to}`
      : "—";
  const stats = el("div", "stats");
  stats.append(
    statBox("market.range", rangeText, true),
    statBox("market.projects", String(projects.length), false),
    statBox("market.time", formatTime(data.timestamp), false),
  );
  body.append(stats);

  const toHref = explorerBlock(data.to);
  if (toHref) {
    const rangeLinks = el("div", "range-links");
    rangeLinks.append(
      externalLink(
        t("market.blockLink", { block: textValue(data.to) }),
        toHref,
      ),
    );
    body.append(rangeLinks);
  }

  if (!projects.length) {
    const empty = el("div", "state state-empty");
    empty.append(el("strong", null, t("market.emptyTitle")));
    empty.append(el("p", null, t("market.emptyBody")));
    const practice = el(
      "a",
      "btn btn-primary btn-small",
      t("market.emptyCta"),
    );
    practice.href = "../markets/#launch";
    empty.append(practice);
    body.append(empty);
    return;
  }

  const list = el("ul", "project-list");
  projects.forEach((project) => list.append(renderProject(project)));
  body.append(list);
}

/* Preset verification */
function netRow(labelKey, value) {
  const row = el("li");
  row.append(el("span", null, t(labelKey)));
  row.append(el("code", null, value));
  return row;
}

function renderPresetMeta() {
  const meta = $("preset-meta");
  if (!meta) return;
  meta.replaceChildren();
  if (!registration) return;
  meta.append(
    el(
      "span",
      "pill pill-violet",
      t("preset.presetLabel", { value: textValue(registration.preset) }),
    ),
  );
  const receiptHref = explorerTx(registration.tx);
  if (receiptHref) {
    meta.append(externalLink(t("preset.receipt"), receiptHref));
  }
  const routerHref = explorerAddress(registration.router);
  if (routerHref) {
    meta.append(externalLink(t("preset.router"), routerHref));
  }
}

function renderPreset() {
  renderPresetMeta();
  const button = $("preset-btn");
  const output = $("preset-result");
  if (!button || !output) return;
  const preset = state.preset;
  const busy = preset.phase === "checking";
  button.disabled = busy;
  button.textContent = busy ? t("preset.checkingButton") : t("preset.button");

  output.className = "result";
  output.replaceChildren();
  if (preset.phase === "checking") {
    output.classList.add("result-pending");
    const row = el("div", "result-row");
    row.append(el("span", "spinner"));
    row.append(el("span", null, t("preset.checking")));
    output.append(row);
  } else if (preset.phase === "match") {
    output.classList.add("result-good");
    output.append(
      el("strong", null, t("preset.match", { block: String(preset.block) })),
    );
    const href = explorerBlock(preset.block);
    if (href) {
      output.append(
        externalLink(
          t("preset.blockLink", { block: String(preset.block) }),
          href,
        ),
      );
    }
  } else if (preset.phase === "mismatch") {
    output.classList.add("result-bad");
    output.append(el("strong", null, t("preset.mismatch")));
    const receiptHref = registration ? explorerTx(registration.tx) : null;
    if (receiptHref) {
      output.append(externalLink(t("preset.receipt"), receiptHref));
    }
  } else if (preset.phase === "offline") {
    output.classList.add("result-offline");
    output.append(el("strong", null, t("preset.offline")));
    output.append(el("span", "result-note", t("preset.networkErrorHint")));
  }
}

async function verifyPreset() {
  if (state.preset.phase === "checking") return;
  const gen = ++presetGen;
  state.preset = { phase: "checking", block: null };
  renderPreset();
  try {
    const result = await checkRegistration();
    if (gen !== presetGen) return;
    if (typeof result === "number" && result > 0) {
      state.preset = { phase: "match", block: result };
    } else if (result === false) {
      state.preset = { phase: "mismatch", block: null };
    } else {
      state.preset = { phase: "mismatch", block: null };
    }
  } catch (error) {
    if (gen !== presetGen) return;
    state.preset = { phase: "offline", block: null };
  }
  renderPreset();
}

/* Wallet and balance */
function resetBalance() {
  balanceGen++;
  state.balance = { phase: "idle", address: null, value: null, formError: null };
}

function cancelPendingOrder() {
  if (state.order.phase === "loading") {
    orderGen++;
    state.order = { phase: "idle", hash: null, data: null, formError: null };
  }
}

function renderWallet() {
  const area = $("wallet-connect-area");
  const accountArea = $("wallet-account-balance");
  if (!area || !accountArea) return;
  area.replaceChildren();
  accountArea.replaceChildren();
  const wallet = state.wallet;

  if (wallet.status === "connected" && wallet.account) {
    const box = el("div", "account-box");
    const head = el("div", "account-head");
    const correctNetwork = wallet.chainId === 97;
    head.append(
      el(
        "span",
        "pill " + (correctNetwork ? "pill-lime" : "pill-warn"),
        correctNetwork
          ? t("wallet.connected")
          : t("wallet.wrongNetworkPill"),
      ),
    );
    const disconnect = el(
      "button",
      "btn btn-small btn-ghost",
      t("wallet.disconnect"),
    );
    disconnect.type = "button";
    disconnect.addEventListener("click", clearWalletState);
    head.append(disconnect);
    box.append(head);

    box.append(el("span", "field-label", t("wallet.account")));
    const address = el("code", "account-addr", wallet.account);
    address.title = wallet.account;
    box.append(address);

    if (!correctNetwork) {
      const warning = el(
        "div",
        "notice notice-warn narrow-notice",
        t("wallet.wrongNetwork"),
      );
      box.append(warning);

      const details = el("details", "net-details");
      details.append(el("summary", null, t("wallet.networkDetails")));
      const list = el("ul", "net-list");
      list.append(netRow("wallet.chainId", t("wallet.chainIdValue")));
      list.append(netRow("wallet.currency", t("wallet.currencyValue")));
      list.append(netRow("wallet.rpc", RPC_URL));
      const explorerRow = el("li");
      explorerRow.append(el("span", null, t("wallet.explorer")));
      explorerRow.append(
        externalLink(EXPLORER.replace("https://", "") + " ↗", EXPLORER),
      );
      list.append(explorerRow);
      details.append(list);
      box.append(details);
    } else {
      const queryButton = el(
        "button",
        "btn btn-secondary",
        t("wallet.queryBalance"),
      );
      queryButton.type = "button";
      queryButton.id = "account-balance-btn";
      queryButton.addEventListener("click", () => {
        if (state.wallet.account) queryBalance(state.wallet.account);
      });
      box.append(queryButton);
    }

    box.append(el("p", "hint", t("wallet.disconnectNote")));
    area.append(box);
  } else {
    const row = el("div", "connect-row");
    const button = el(
      "button",
      "btn btn-primary",
      wallet.status === "connecting"
        ? t("wallet.connecting")
        : t("wallet.connect"),
    );
    button.type = "button";
    button.id = "wallet-connect-btn";
    button.disabled = wallet.status === "connecting";
    button.addEventListener("click", connectWallet);
    row.append(button);
    area.append(row);

    if (wallet.status === "unavailable") {
      area.append(el("p", "notice notice-inline", t("wallet.noProvider")));
    } else if (wallet.status === "error" && wallet.errorKey) {
      area.append(
        el("p", "notice notice-warn narrow-notice", t(wallet.errorKey)),
      );
    } else {
      area.append(el("p", "hint", t("wallet.connectHint")));
    }
  }
}

function attachWalletEvents(provider) {
  if (!provider) return;
  if (typeof provider.on === "function" && !eventAttached.has(provider)) {
    eventAttached.add(provider);
    provider.on("accountsChanged", handleAccountsChanged);
    provider.on("chainChanged", handleChainChanged);
    provider.on("disconnect", handleProviderDisconnect);
  }
  walletListening = true;
}

async function refreshWalletChain(provider) {
  if (!provider || typeof provider.request !== "function") return;
  const gen = ++walletSyncGen;
  try {
    const chainIdRaw = await provider.request({ method: "eth_chainId" });
    if (gen !== walletSyncGen) return;
    if (!walletListening || state.wallet.status !== "connected") return;
    state.wallet = {
      ...state.wallet,
      chainId: normalizeChainId(chainIdRaw),
    };
    resetBalance();
    cancelPendingOrder();
    renderWallet();
    renderBalance();
    renderOrder();
  } catch (error) {
    // Later wallet events or an explicit retry can refresh the network.
  }
}

async function reconcileWallet(provider) {
  if (!provider || typeof provider.request !== "function") return;
  const gen = ++connectGen;
  walletSyncGen++;
  try {
    const accounts = await provider.request({ method: "eth_accounts" });
    if (gen !== connectGen) return;
    const account =
      Array.isArray(accounts) && typeof accounts[0] === "string"
        ? accounts[0]
        : null;
    if (!account) {
      clearWalletState();
      return;
    }
    const chainIdRaw = await provider.request({ method: "eth_chainId" });
    if (gen !== connectGen) return;
    if (!walletListening) return;
    state.wallet = {
      account,
      chainId: normalizeChainId(chainIdRaw),
      status: "connected",
      errorKey: null,
    };
    resetBalance();
    cancelPendingOrder();
    renderWallet();
    renderBalance();
    renderOrder();
  } catch (error) {
    if (gen !== connectGen) return;
    walletListening = false;
    state.wallet = { account: null, chainId: null, status: "idle", errorKey: null };
    resetBalance();
    cancelPendingOrder();
    renderWallet();
    renderBalance();
    renderOrder();
  }
}

async function connectWallet() {
  if (state.wallet.status === "connecting") return;
  const provider = window.ethereum;
  const gen = ++connectGen;
  walletSyncGen++;
  if (!provider || typeof provider.request !== "function") {
    walletListening = false;
    state.wallet = {
      account: null,
      chainId: null,
      status: "unavailable",
      errorKey: null,
    };
    resetBalance();
    cancelPendingOrder();
    renderWallet();
    renderBalance();
    renderOrder();
    return;
  }
  attachWalletEvents(provider);
  state.wallet = {
    account: null,
    chainId: null,
    status: "connecting",
    errorKey: null,
  };
  renderWallet();
  renderBalance();
  try {
    await provider.request({ method: "eth_requestAccounts" });
    if (gen !== connectGen) return;
    const chainIdRaw = await provider.request({ method: "eth_chainId" });
    if (gen !== connectGen) return;
    const accounts = await provider.request({ method: "eth_accounts" });
    if (gen !== connectGen) return;
    const account =
      Array.isArray(accounts) && typeof accounts[0] === "string"
        ? accounts[0]
        : null;
    const chainId = normalizeChainId(chainIdRaw);
    if (!account) {
      walletListening = false;
      state.wallet = {
        account: null,
        chainId,
        status: "error",
        errorKey: "wallet.noAccount",
      };
      resetBalance();
    } else {
      state.wallet = {
        account,
        chainId,
        status: "connected",
        errorKey: null,
      };
      resetBalance();
    }
    cancelPendingOrder();
  } catch (error) {
    if (gen !== connectGen) return;
    walletListening = false;
    state.wallet = {
      account: null,
      chainId: null,
      status: "error",
      errorKey: "wallet.connectError",
    };
    resetBalance();
    cancelPendingOrder();
  }
  renderWallet();
  renderBalance();
  renderOrder();
}

function clearWalletState() {
  walletListening = false;
  connectGen++;
  walletSyncGen++;
  state.wallet = { account: null, chainId: null, status: "idle", errorKey: null };
  resetBalance();
  cancelPendingOrder();
  renderWallet();
  renderBalance();
  renderOrder();
}

function handleAccountsChanged(accounts) {
  if (!walletListening) return;
  walletSyncGen++;
  const account =
    Array.isArray(accounts) && typeof accounts[0] === "string"
      ? accounts[0]
      : null;
  if (!account) {
    clearWalletState();
    return;
  }
  const wasConnecting = state.wallet.status === "connecting";
  if (wasConnecting) connectGen++;
  state.wallet = {
    ...state.wallet,
    account,
    status: "connected",
    errorKey: null,
  };
  resetBalance();
  cancelPendingOrder();
  renderWallet();
  renderBalance();
  renderOrder();
  if (state.wallet.chainId === null) {
    refreshWalletChain(window.ethereum);
  }
}

function handleChainChanged(chainIdRaw) {
  if (!walletListening) return;
  walletSyncGen++;
  const chainId = normalizeChainId(chainIdRaw);
  if (state.wallet.status === "connecting") {
    state.wallet = { ...state.wallet, chainId };
    reconcileWallet(window.ethereum);
    renderWallet();
    renderBalance();
    return;
  }
  state.wallet = { ...state.wallet, chainId };
  resetBalance();
  cancelPendingOrder();
  renderWallet();
  renderBalance();
  renderOrder();
}

function handleProviderDisconnect() {
  if (!walletListening) return;
  clearWalletState();
}

async function queryBalance(address) {
  const value = typeof address === "string" ? address.trim() : "";
  if (!ADDR_RE.test(value)) {
    balanceGen++;
    state.balance = {
      phase: "idle",
      address: null,
      value: null,
      formError: "wallet.invalidAddress",
    };
    renderBalance();
    return;
  }
  const gen = ++balanceGen;
  state.balance = {
    phase: "loading",
    address: value,
    value: null,
    formError: null,
  };
  renderBalance();
  try {
    const balance = await readBalance(value);
    if (gen !== balanceGen) return;
    if (!hasValue(balance)) throw new Error("Empty balance");
    state.balance = {
      phase: "ready",
      address: value,
      value: String(balance),
      formError: null,
    };
  } catch (error) {
    if (gen !== balanceGen) return;
    state.balance = {
      phase: "error",
      address: value,
      value: null,
      formError: null,
    };
  }
  renderBalance();
}

function renderBalance() {
  const balance = state.balance;
  const submit = $("balance-submit");
  const input = $("balance-address");
  const errorBox = $("balance-error");
  const output = $("balance-result");
  const accountButton = $("account-balance-btn");
  if (!submit || !input || !errorBox || !output) return;
  const loading = balance.phase === "loading";

  submit.disabled = loading;
  submit.textContent = loading
    ? t("wallet.balanceLoading")
    : t("wallet.balanceButton");
  if (accountButton) {
    accountButton.disabled = loading;
    accountButton.textContent = loading
      ? t("wallet.balanceLoading")
      : t("wallet.queryBalance");
  }

  if (balance.formError) {
    errorBox.hidden = false;
    errorBox.textContent = t(balance.formError);
    input.setAttribute("aria-invalid", "true");
  } else {
    errorBox.hidden = true;
    errorBox.textContent = "";
    input.removeAttribute("aria-invalid");
  }

  output.className = "result";
  output.replaceChildren();
  if (loading) {
    output.classList.add("result-pending");
    const row = el("div", "result-row");
    row.append(el("span", "spinner"));
    row.append(el("span", null, t("wallet.balanceLoading")));
    output.append(row);
  } else if (balance.phase === "ready") {
    output.classList.add("result-good-soft");
    output.append(el("span", "result-label", t("wallet.balanceLabel")));
    const valueRow = el("div", "balance-value");
    valueRow.append(el("span", "balance-amount", balance.value));
    valueRow.append(el("span", "unit", " tBNB"));
    output.append(valueRow);
    const address = el("code", "result-addr", balance.address);
    address.title = balance.address;
    output.append(address);
  } else if (balance.phase === "error") {
    output.classList.add("result-bad");
    output.append(el("strong", null, t("wallet.balanceError")));
    if (balance.address) {
      output.append(el("code", "result-addr", balance.address));
    }
  }
}

/* Deposit order lookup */
function codeNode(value) {
  const code = el("code", "addr", textValue(value));
  if (hasValue(value)) code.title = String(value);
  return code;
}

function addKv(list, labelKey, value) {
  const row = el("div", "kv-row");
  row.append(el("dt", null, t(labelKey)));
  const detail = el("dd");
  if (value && typeof value.nodeType === "number") {
    detail.append(value);
  } else {
    detail.textContent = textValue(value);
  }
  row.append(detail);
  list.append(row);
  return detail;
}

function renderOrderData(data, hash, container) {
  const statusNumber = Number(data.status);
  const statusKey =
    statusNumber === 1
      ? "order.status1"
      : statusNumber === 2
        ? "order.status2"
        : statusNumber === 3
          ? "order.status3"
          : null;
  const statusText = statusKey
    ? t(statusKey)
    : t("order.statusUnknown", { n: textValue(data.status) });

  const head = el("div", "order-head");
  const statusWrap = el("div", "status-wrap");
  statusWrap.append(el("span", "result-label", t("order.status")));
  statusWrap.append(
    el(
      "span",
      "pill status-pill status-" + (statusKey ? statusNumber : "x"),
      statusText,
    ),
  );
  head.append(statusWrap);
  const depositHref = explorerTx(hash);
  if (depositHref) {
    head.append(externalLink(t("order.explorer"), depositHref));
  }
  container.append(head);

  const list = el("dl", "kv-list");

  const tier = el("span", "tier");
  tier.append(el("span", "tier-amount", textValue(data.bucket)));
  tier.append(el("span", "unit", " tBNB"));
  addKv(list, "order.depositTier", tier);

  const tokenDetail = addKv(list, "order.token", codeNode(data.token));
  const tokenHref = explorerAddress(data.token);
  if (tokenHref) {
    tokenDetail.append(" ");
    tokenDetail.append(externalLink(t("order.addressLink"), tokenHref));
  }

  addKv(list, "order.commitId", codeNode(data.commitId));

  const payerDetail = addKv(list, "order.payer", codeNode(data.payer));
  const payerHref = explorerAddress(data.payer);
  if (payerHref) {
    payerDetail.append(" ");
    payerDetail.append(externalLink(t("order.addressLink"), payerHref));
  }

  const blockDetail = addKv(
    list,
    "order.block",
    el("span", null, textValue(data.block)),
  );
  const blockHref = explorerBlock(data.block);
  if (blockHref) {
    blockDetail.append(" ");
    blockDetail.append(
      externalLink(
        t("order.blockLink", { block: textValue(data.block) }),
        blockHref,
      ),
    );
  }

  addKv(list, "order.depositedAt", formatTime(data.depositedAt));
  addKv(list, "order.checkedAt", formatTime(data.checkedAt));

  const txDetail = addKv(list, "order.tx", codeNode(hash));
  if (depositHref) {
    txDetail.append(" ");
    txDetail.append(externalLink(t("order.addressLink"), depositHref));
  }

  container.append(list);
}

function renderOrder() {
  const order = state.order;
  const submit = $("order-submit");
  const input = $("order-input");
  const errorBox = $("order-error");
  const output = $("order-result");
  if (!submit || !input || !errorBox || !output) return;
  const loading = order.phase === "loading";

  submit.disabled = loading;
  submit.textContent = loading ? t("order.loading") : t("order.button");

  if (order.formError) {
    errorBox.hidden = false;
    errorBox.textContent = t(order.formError);
    input.setAttribute("aria-invalid", "true");
  } else {
    errorBox.hidden = true;
    errorBox.textContent = "";
    input.removeAttribute("aria-invalid");
  }

  output.className = "result";
  output.replaceChildren();
  if (loading) {
    output.classList.add("result-pending");
    const row = el("div", "result-row");
    row.append(el("span", "spinner"));
    row.append(el("span", null, t("order.loading")));
    output.append(row);
  } else if (order.phase === "notfound") {
    output.classList.add("result-neutral");
    output.append(el("strong", null, t("order.notFound")));
  } else if (order.phase === "error") {
    output.classList.add("result-bad");
    output.append(el("strong", null, t("order.error")));
    output.append(el("span", "result-note", t("order.errorHint")));
  } else if (order.phase === "ready" && order.data) {
    renderOrderData(order.data, order.hash, output);
  }
}

async function queryOrder(hash) {
  const value = typeof hash === "string" ? hash.trim() : "";
  if (!HASH_RE.test(value)) {
    orderGen++;
    state.order = {
      phase: "idle",
      hash: null,
      data: null,
      formError: "order.invalidHash",
    };
    renderOrder();
    return;
  }
  const gen = ++orderGen;
  state.order = {
    phase: "loading",
    hash: value,
    data: null,
    formError: null,
  };
  renderOrder();
  try {
    const result = await lookupOrder(value);
    if (gen !== orderGen) return;
    if (result && typeof result === "object") {
      state.order = {
        phase: "ready",
        hash: value,
        data: result,
        formError: null,
      };
    } else {
      state.order = {
        phase: "notfound",
        hash: value,
        data: null,
        formError: null,
      };
    }
  } catch (error) {
    if (gen !== orderGen) return;
    state.order = {
      phase: "error",
      hash: value,
      data: null,
      formError: null,
    };
  }
  renderOrder();
}

/* Wiring */
function renderAll() {
  applyStatic();
  renderMarket();
  renderOrder();
  renderWallet();
  renderBalance();
  renderPreset();
}

function init() {
  const langButton = $("lang-btn");
  if (langButton) {
    langButton.addEventListener("click", () => {
      lang = lang === "zh" ? "en" : "zh";
      updateUrlLang();
      renderAll();
    });
  }

  window.addEventListener("popstate", () => {
    const next = detectLang();
    if (next !== lang) {
      lang = next;
      renderAll();
    }
  });

  const refreshButton = $("market-refresh");
  if (refreshButton) refreshButton.addEventListener("click", loadMarket);

  const presetButton = $("preset-btn");
  if (presetButton) presetButton.addEventListener("click", verifyPreset);

  const orderForm = $("order-form");
  if (orderForm) {
    orderForm.addEventListener("submit", (event) => {
      event.preventDefault();
      const input = $("order-input");
      queryOrder(input ? input.value : "");
    });
  }
  const orderInput = $("order-input");
  if (orderInput) {
    orderInput.addEventListener("input", () => {
      orderGen++;
      state.order = {
        phase: "idle",
        hash: null,
        data: null,
        formError: null,
      };
      renderOrder();
    });
  }
  document.querySelectorAll("[data-order-sample]").forEach((button) => {
    button.addEventListener("click", () => {
      const hash = button.dataset.orderSample || "";
      const input = $("order-input");
      if (input) input.value = hash;
      queryOrder(hash);
    });
  });

  const balanceForm = $("balance-form");
  if (balanceForm) {
    balanceForm.addEventListener("submit", (event) => {
      event.preventDefault();
      const input = $("balance-address");
      queryBalance(input ? input.value : "");
    });
  }
  const balanceInput = $("balance-address");
  if (balanceInput) {
    balanceInput.addEventListener("input", () => {
      balanceGen++;
      state.balance = {
        phase: "idle",
        address: null,
        value: null,
        formError: null,
      };
      renderBalance();
    });
  }

  renderAll();
  loadMarket();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init, { once: true });
} else {
  init();
}
