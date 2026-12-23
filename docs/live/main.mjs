import { readMarket, readBalance } from "./chain.mjs";
import { readProject, pilotToken } from "./project.mjs";
import { lookupOrder } from "./order.mjs";
import { registration, checkRegistration } from "../verify-testnet.mjs";

const ADDR_RE = /^0x[0-9a-fA-F]{40}$/;
const HASH_RE = /^0x[0-9a-fA-F]{64}$/;
const EXPLORER = "https://testnet.bscscan.com";
const RPC_URL = "https://bsc-testnet-dataseed.bnbchain.org";
const PROJECT_STAGES = new Set(["commit", "reveal", "curve", "pool"]);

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
    "market.viewProject": "View project",
    "market.blockLink": "Block {block} ↗",
    "project.title": "Project details",
    "project.subtitle":
      "Look up a 0xFour contract to see its sale progress and trading stage.",
    "project.readOnly": "Read-only · Testnet",
    "project.refresh": "Refresh",
    "project.refreshing": "Refreshing…",
    "project.addressLabel": "Token address",
    "project.addressPlaceholder": "0x… (40 hex characters)",
    "project.view": "View token",
    "project.note":
      "All figures are from the same block. Refresh for the latest data.",
    "project.loading": "Loading token launch from public RPC…",
    "project.errorTitle": "Could not load this token.",
    "project.errorBody":
      "The public RPC did not respond, or this address is not a supported launch. Check the address and retry.",
    "project.retry": "Retry",
    "project.stale":
      "Refresh failed. Showing the previous snapshot, which may be out of date.",
    "project.invalidLinkTitle": "Invalid project link.",
    "project.invalidLinkBody":
      "Direct links must use #project= followed by a 0x address with exactly 40 hex characters.",
    "project.invalidAddress":
      "Enter a valid 0x token address with 40 hex characters.",
    "project.viewPilot": "View ORBIT97 test launch",
    "project.testLaunch": "Test project",
    "project.bscscan": "BscScan ↗",
    "project.stageCommit": "Commit",
    "project.stageReveal": "Reveal",
    "project.stageCurve": "Curve",
    "project.stagePool": "Pool",
    "project.windowLabel": "Stage",
    "project.windowCommit": "Commit ends {time}",
    "project.windowReveal": "Reveal ends {time}",
    "project.windowCurve": "Liquidity moves to the pool at sellout",
    "project.windowPool": "Migrated to PancakeSwap V2",
    "project.endsIn": "Ends in {duration}",
    "project.endingNow": "Ending now",
    "project.durationDays": "{n}d",
    "project.durationHours": "{n}h",
    "project.durationMinutes": "{n}m",
    "project.durationSeconds": "{n}s",
    "project.blockLabel": "Live block",
    "project.progressTitle": "Sale progress",
    "project.percentSold": "{percent} sold",
    "project.saleAmount": "Sale amount",
    "project.remaining": "Remaining",
    "project.raisedTarget": "Raised / target",
    "project.reveals": "Reveals",
    "project.trades": "Curve trades",
    "project.cap": "Allocation cap",
    "project.gated": "Per identity",
    "project.open": "Per wallet",
    "project.directLink": "Direct link",
    "project.copy": "Copy link",
    "project.copied": "Direct link copied.",
    "project.copyFailed":
      "Could not copy. Select the link and copy manually.",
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
    "market.viewProject": "查看项目",
    "market.blockLink": "区块 {block} ↗",
    "project.title": "项目详情",
    "project.subtitle":
      "输入 0xFour 代币地址，查看发行进度和交易阶段。",
    "project.readOnly": "只读 · 测试网",
    "project.refresh": "刷新",
    "project.refreshing": "刷新中…",
    "project.addressLabel": "代币地址",
    "project.addressPlaceholder": "0x…（40 位十六进制字符）",
    "project.view": "查看代币",
    "project.note":
      "根据同一区块的合约数据计算。刷新后可查看最新进度。",
    "project.loading": "正在通过公共 RPC 读取代币发射数据…",
    "project.errorTitle": "无法读取该代币。",
    "project.errorBody":
      "公共 RPC 未响应，或该地址不是受支持的发射项目。请检查地址后重试。",
    "project.retry": "重试",
    "project.stale": "刷新失败。当前显示上一次快照，可能已过期。",
    "project.invalidLinkTitle": "项目链接无效。",
    "project.invalidLinkBody":
      "项目链接必须使用 #project=，后接恰好 40 位十六进制字符的 0x 地址。",
    "project.invalidAddress": "请输入有效的 0x 代币地址（40 位十六进制字符）。",
    "project.viewPilot": "查看 ORBIT97 测试项目",
    "project.testLaunch": "测试项目",
    "project.bscscan": "BscScan ↗",
    "project.stageCommit": "密封认购",
    "project.stageReveal": "密封认购 · 揭晓中",
    "project.stageCurve": "曲线交易",
    "project.stagePool": "已毕业",
    "project.windowLabel": "阶段说明",
    "project.windowCommit": "认购截止 {time}",
    "project.windowReveal": "揭晓截止 {time}",
    "project.windowCurve": "公售代币售罄后自动建池",
    "project.windowPool": "已迁移至 PancakeSwap V2 流动性池",
    "project.endsIn": "剩余 {duration}",
    "project.endingNow": "即将结束",
    "project.durationDays": "{n}天",
    "project.durationHours": "{n}小时",
    "project.durationMinutes": "{n}分钟",
    "project.durationSeconds": "{n}秒",
    "project.blockLabel": "实时区块",
    "project.progressTitle": "已售比例",
    "project.percentSold": "已售 {percent}",
    "project.saleAmount": "公售总量",
    "project.remaining": "剩余",
    "project.raisedTarget": "已筹 / 目标",
    "project.reveals": "揭晓数",
    "project.trades": "曲线成交笔数",
    "project.cap": "认购上限",
    "project.gated": "每个身份",
    "project.open": "每个钱包",
    "project.directLink": "项目链接",
    "project.copy": "复制链接",
    "project.copied": "已复制项目链接。",
    "project.copyFailed": "复制失败，请手动选中链接复制。",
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
      "只读面板。无需签名。地址查询和交易查询均通过测试网公共节点完成。",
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
  project: {
    requested: null,
    data: null,
    phase: "idle",
    errorKey: null,
    stale: false,
    formError: null,
  },
};

let lang = detectLang();
let marketGen = 0;
let presetGen = 0;
let connectGen = 0;
let walletSyncGen = 0;
let balanceGen = 0;
let orderGen = 0;
let projectGen = 0;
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

/* Project details */
function defaultProjectAddress() {
  return ADDR_RE.test(pilotToken) ? pilotToken : null;
}

function isPilotAddress(address) {
  return (
    typeof address === "string" &&
    ADDR_RE.test(pilotToken) &&
    address.toLowerCase() === pilotToken.toLowerCase()
  );
}

function formatDecimalString(value) {
  const [integer, fraction] = value.split(".");
  return BigInt(integer).toLocaleString("en-US") + (fraction ? "." + fraction : "");
}

function formatSoldPercent(soldBps) {
  const numeric = Number(soldBps);
  const bps = Number.isFinite(numeric)
    ? Math.max(0, Math.min(10000, Math.round(numeric)))
    : 0;
  const whole = Math.floor(bps / 100);
  const fraction = bps % 100;
  if (!fraction) return `${whole}%`;
  const fractionText = String(fraction).padStart(2, "0").replace(/0+$/, "");
  return `${whole}.${fractionText}%`;
}

function formatDuration(seconds) {
  const numeric = Number(seconds);
  if (!Number.isFinite(numeric)) return "";
  const total = Math.max(0, Math.floor(numeric));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const parts = [];
  if (days > 0) parts.push(t("project.durationDays", { n: days }));
  if (hours > 0) parts.push(t("project.durationHours", { n: hours }));
  if (parts.length < 2 && minutes > 0) {
    parts.push(t("project.durationMinutes", { n: minutes }));
  }
  if (parts.length === 0) parts.push(t("project.durationSeconds", { n: secs }));
  return parts.join(" ");
}

function stageWindowText(data) {
  const now = Number(data.timestamp);
  const relative = (end) => {
    const diff = Number(end) - now;
    if (!Number.isFinite(diff)) return "";
    if (diff <= 0) return t("project.endingNow");
    return t("project.endsIn", { duration: formatDuration(diff) });
  };
  if (data.stage === "commit") {
    return `${t("project.windowCommit", {
      time: formatTime(data.commitEnd),
    })} · ${relative(data.commitEnd)}`;
  }
  if (data.stage === "reveal") {
    return `${t("project.windowReveal", {
      time: formatTime(data.revealEnd),
    })} · ${relative(data.revealEnd)}`;
  }
  if (data.stage === "curve") return t("project.windowCurve");
  return t("project.windowPool");
}

function stagePill(stage) {
  const map = {
    commit: ["pill-violet", "project.stageCommit"],
    reveal: ["pill-warn", "project.stageReveal"],
    curve: ["pill-lime", "project.stageCurve"],
    pool: ["pill-neutral", "project.stagePool"],
  };
  const entry = map[stage] || ["pill-neutral", null];
  return el(
    "span",
    `pill ${entry[0]}`,
    entry[1] ? t(entry[1]) : textValue(stage),
  );
}

function projectAvatar(data, pilot) {
  if (pilot) {
    const img = document.createElement("img");
    img.className = "project-avatar";
    img.src = "../cat.png";
    img.alt = "";
    img.width = 46;
    img.height = 46;
    return img;
  }
  const initial =
    String(data.symbol || data.name || "?")
      .trim()
      .charAt(0)
      .toUpperCase() || "?";
  const badge = el("span", "project-avatar project-avatar-fallback", initial);
  badge.setAttribute("aria-hidden", "true");
  return badge;
}

function validProjectData(data, requested) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return false;
  if (typeof data.address !== "string" || !ADDR_RE.test(data.address)) {
    return false;
  }
  if (
    typeof requested === "string" &&
    ADDR_RE.test(requested) &&
    data.address.toLowerCase() !== requested.toLowerCase()
  ) {
    return false;
  }
  if (typeof data.name !== "string" || typeof data.symbol !== "string") {
    return false;
  }
  if (!PROJECT_STAGES.has(data.stage)) return false;
  if (typeof data.gated !== "boolean") return false;
  for (const key of [
    "block",
    "timestamp",
    "commitEnd",
    "revealEnd",
    "soldBps",
  ]) {
    if (typeof data[key] !== "number" || !Number.isFinite(data[key])) {
      return false;
    }
  }
  if (data.soldBps < 0 || data.soldBps > 10000) return false;
  for (const key of ["sale", "remaining", "raised", "target", "cap"]) {
    if (typeof data[key] !== "string" || !/^\d+(?:\.\d+)?$/.test(data[key])) {
      return false;
    }
  }
  for (const key of ["reveals", "trades"]) {
    if (typeof data[key] !== "string" || !/^\d+$/.test(data[key])) return false;
  }
  return true;
}

function directLinkFor(address) {
  if (!ADDR_RE.test(address)) return "";
  try {
    const url = new URL(window.location.href);
    url.hash = `project=${address}`;
    return url.href;
  } catch (error) {
    return `#project=${address}`;
  }
}

async function copyProjectLink(url, statusNode) {
  let copied = false;
  try {
    if (
      navigator.clipboard &&
      typeof navigator.clipboard.writeText === "function"
    ) {
      await navigator.clipboard.writeText(url);
      copied = true;
    }
  } catch (error) {
    copied = false;
  }
  if (!copied) {
    const input = $("project-link");
    if (input) {
      try {
        input.focus();
        input.select();
        if (typeof input.setSelectionRange === "function") {
          input.setSelectionRange(0, input.value.length);
        }
        copied =
          typeof document.execCommand === "function" &&
          document.execCommand("copy");
      } catch (error) {
        copied = false;
      }
    }
  }
  if (statusNode && statusNode.isConnected) {
    statusNode.classList.toggle("is-error", !copied);
    statusNode.textContent = copied
      ? t("project.copied")
      : t("project.copyFailed");
  }
}

function captionItem(labelKey, value) {
  const item = el("span", "progress-caption-item");
  item.append(el("span", null, `${t(labelKey)} `));
  item.append(el("strong", null, value));
  return item;
}

function buildTokenView(data) {
  const view = el("div", "project-view");
  const pilot = isPilotAddress(data.address);
  const symbol = hasValue(data.symbol) ? String(data.symbol) : "—";

  const top = el("div", "project-top");
  top.append(projectAvatar(data, pilot));

  const id = el("div", "project-id");
  const nameRow = el("div", "project-name-row");
  nameRow.append(el("h3", "project-name", textValue(data.name)));
  nameRow.append(el("span", "project-symbol", textValue(data.symbol)));
  nameRow.append(stagePill(data.stage));
  if (pilot) {
    nameRow.append(el("span", "pill pill-warn", t("project.testLaunch")));
  }
  id.append(nameRow);

  const metaRow = el("div", "project-meta-row");
  const shortAddr = el(
    "code",
    "project-addr",
    `${data.address.slice(0, 6)}…${data.address.slice(-4)}`,
  );
  shortAddr.title = data.address;
  metaRow.append(shortAddr);
  const explorerHref = explorerAddress(data.address);
  if (explorerHref) {
    metaRow.append(externalLink(t("project.bscscan"), explorerHref));
  }
  id.append(metaRow);
  top.append(id);
  view.append(top);

  const timeline = el("div", "project-window");
  const windowMain = el("div", "project-window-main");
  windowMain.append(
    el("span", "project-timeline-label", t("project.windowLabel")),
  );
  windowMain.append(el("span", "project-timeline-value", stageWindowText(data)));
  timeline.append(windowMain);

  const blockWrap = el("div", "project-block");
  const blockText = String(data.block);
  const blockHref = explorerBlock(data.block);
  if (blockHref) {
    blockWrap.append(
      externalLink(t("market.blockLink", { block: blockText }), blockHref),
    );
  }
  timeline.append(blockWrap);
  view.append(timeline);

  const percentText = formatSoldPercent(data.soldBps);
  const progress = el("div", "project-progress");
  const progressHead = el("div", "progress-head");
  progressHead.append(el("span", "progress-title", t("project.progressTitle")));
  progressHead.append(el("span", "progress-percent", percentText));
  progress.append(progressHead);

  const bar = document.createElement("progress");
  bar.className = "progress-bar";
  bar.max = 100;
  const numericPct = Number(data.soldBps) / 100;
  bar.value = Number.isFinite(numericPct)
    ? Math.max(0, Math.min(100, numericPct))
    : 0;
  bar.setAttribute("aria-label", t("project.progressTitle"));
  bar.setAttribute(
    "aria-valuetext",
    t("project.percentSold", { percent: percentText }),
  );
  progress.append(bar);

  const caption = el("div", "progress-caption");
  caption.append(
    captionItem(
      "project.saleAmount",
      `${formatDecimalString(data.sale)} ${symbol}`,
    ),
    captionItem(
      "project.remaining",
      `${formatDecimalString(data.remaining)} ${symbol}`,
    ),
  );
  progress.append(caption);
  view.append(progress);

  const stats = el("div", "project-stats");
  const raised = statBox("project.raisedTarget", formatDecimalString(data.raised), false);
  raised.append(el("span", "stat-extra", "/ " + formatDecimalString(data.target) + " tBNB"));
  stats.append(
    raised,
    statBox("project.reveals", formatDecimalString(data.reveals), false),
    statBox("project.trades", formatDecimalString(data.trades), false),
  );
  const capBox = el("div", "stat");
  capBox.append(el("span", "stat-label", t("project.cap")));
  capBox.append(
    el("span", "stat-value", `${formatDecimalString(data.cap)} ${symbol}`),
  );
  capBox.append(
    el(
      "span",
      "stat-extra",
      data.gated ? t("project.gated") : t("project.open"),
    ),
  );
  stats.append(capBox);
  view.append(stats);

  const linkBox = el("div", "project-link-box");
  const linkLabel = el(
    "label",
    "field-label project-link-label",
    t("project.directLink"),
  );
  linkLabel.htmlFor = "project-link";
  linkBox.append(linkLabel);
  const linkRow = el("div", "project-link-row");
  const linkInput = document.createElement("input");
  linkInput.id = "project-link";
  linkInput.type = "text";
  linkInput.readOnly = true;
  linkInput.className = "project-link-field";
  linkInput.value = directLinkFor(data.address);
  linkInput.addEventListener("focus", () => linkInput.select());
  linkRow.append(linkInput);
  const copyButton = el(
    "button",
    "btn btn-secondary btn-small",
    t("project.copy"),
  );
  copyButton.type = "button";
  copyButton.id = "project-copy";
  const copyStatus = el("span", "copy-status");
  copyStatus.id = "project-copy-status";
  copyStatus.setAttribute("role", "status");
  copyStatus.setAttribute("aria-live", "polite");
  copyButton.addEventListener("click", () => {
    copyProjectLink(linkInput.value, copyStatus);
  });
  linkRow.append(copyButton);
  linkBox.append(linkRow);
  linkBox.append(copyStatus);
  view.append(linkBox);

  return view;
}

function renderTokenFormError() {
  const errorBox = $("project-error");
  const input = $("project-input");
  if (!errorBox || !input) return;
  const key = state.project.formError;
  if (key) {
    errorBox.hidden = false;
    errorBox.textContent = t(key);
    input.setAttribute("aria-invalid", "true");
  } else {
    errorBox.hidden = true;
    errorBox.textContent = "";
    input.removeAttribute("aria-invalid");
  }
}

function renderTokenCard() {
  const refreshButton = $("project-refresh");
  const refreshLabel = $("project-refresh-label");
  const body = $("project-body");
  if (!refreshButton || !body) return;
  const project = state.project;
  const loading = project.phase === "loading";
  const canRefresh = ADDR_RE.test(project.requested || "");
  refreshButton.disabled = loading || !canRefresh;
  refreshButton.classList.toggle("is-loading", loading);
  if (refreshLabel) {
    refreshLabel.textContent = loading
      ? t("project.refreshing")
      : t("project.refresh");
  }
  renderTokenFormError();

  body.setAttribute("aria-busy", loading ? "true" : "false");
  body.replaceChildren();

  if (project.phase === "invalid") {
    const invalid = el("div", "state state-error");
    invalid.append(el("strong", null, t("project.invalidLinkTitle")));
    invalid.append(el("p", null, t("project.invalidLinkBody")));
    const pilotAddress = defaultProjectAddress();
    if (pilotAddress) {
      const button = el(
        "button",
        "btn btn-primary btn-small",
        t("project.viewPilot"),
      );
      button.type = "button";
      button.addEventListener("click", () => navigateToProject(pilotAddress));
      invalid.append(button);
    }
    body.append(invalid);
    return;
  }

  if (project.phase === "loading" && !project.data) {
    const loadingBox = el("div", "state state-loading");
    loadingBox.append(el("span", "spinner"));
    loadingBox.append(el("p", null, t("project.loading")));
    body.append(loadingBox);
    return;
  }

  if (project.phase === "error" && !project.data) {
    const failure = el("div", "state state-error");
    failure.append(el("strong", null, t("project.errorTitle")));
    failure.append(el("p", null, t("project.errorBody")));
    const retry = el("button", "btn btn-primary btn-small", t("project.retry"));
    retry.type = "button";
    retry.disabled = loading;
    if (canRefresh) {
      retry.addEventListener("click", () => loadTokenProject(project.requested));
    }
    failure.append(retry);
    body.append(failure);
    return;
  }

  if (!project.data) return;

  if (project.phase === "error" || project.stale) {
    const staleBox = el("div", "notice notice-warn");
    staleBox.append(el("span", null, t("project.stale")));
    const retry = el("button", "btn btn-small btn-warn", t("project.retry"));
    retry.type = "button";
    retry.disabled = loading;
    if (canRefresh) {
      retry.addEventListener("click", () => loadTokenProject(project.requested));
    }
    staleBox.append(retry);
    body.append(staleBox);
  }
  body.append(buildTokenView(project.data));
}

function showInvalidProjectLink() {
  projectGen++;
  state.project = {
    requested: null,
    data: null,
    phase: "invalid",
    errorKey: null,
    stale: false,
    formError: null,
  };
  renderTokenCard();
}

async function loadTokenProject(address) {
  const value = typeof address === "string" ? address : "";
  if (!ADDR_RE.test(value)) {
    showInvalidProjectLink();
    return;
  }
  const gen = ++projectGen;
  const previous = state.project;
  const keepsData = Boolean(
    previous.data &&
      ADDR_RE.test(previous.data.address || "") &&
      previous.data.address.toLowerCase() === value.toLowerCase(),
  );
  state.project = {
    requested: value,
    data: keepsData ? previous.data : null,
    phase: "loading",
    errorKey: null,
    stale: false,
    formError: null,
  };
  renderTokenCard();
  try {
    const data = await readProject(value);
    if (gen !== projectGen) return;
    if (!validProjectData(data, value)) {
      throw new Error("Invalid project response");
    }
    state.project = {
      requested: value,
      data,
      phase: "ready",
      errorKey: null,
      stale: false,
      formError: null,
    };
  } catch (error) {
    if (gen !== projectGen) return;
    const previousData = keepsData ? previous.data : null;
    state.project = {
      requested: value,
      data: previousData,
      phase: "error",
      errorKey: "project.errorTitle",
      stale: Boolean(previousData),
      formError: null,
    };
  }
  renderTokenCard();
}

function projectFromHash() {
  const raw =
    typeof window.location.hash === "string"
      ? window.location.hash.replace(/^#/, "")
      : "";
  if (!raw) return { present: false, value: null };
  let params;
  try {
    params = new URLSearchParams(raw);
  } catch (error) {
    return { present: false, value: null };
  }
  if (!params.has("project")) return { present: false, value: null };
  return { present: true, value: params.get("project") || "" };
}

function navigateToProject(address) {
  if (!ADDR_RE.test(address)) return;
  const current = projectFromHash();
  if (
    current.present &&
    typeof current.value === "string" &&
    current.value.toLowerCase() === address.toLowerCase()
  ) {
    const input = $("project-input");
    if (input) input.value = address;
    loadTokenProject(address);
    return;
  }
  window.location.hash = `project=${address}`;
}

function applyProjectRoute() {
  const route = projectFromHash();
  const input = $("project-input");
  if (!route.present) {
    const pilotAddress = defaultProjectAddress();
    if (!pilotAddress) {
      showInvalidProjectLink();
      return;
    }
    if (input) input.value = pilotAddress;
    const current = state.project.requested;
    if (
      current &&
      current.toLowerCase() === pilotAddress.toLowerCase() &&
      state.project.phase !== "idle"
    ) {
      return;
    }
    loadTokenProject(pilotAddress);
    return;
  }
  const value = typeof route.value === "string" ? route.value : "";
  if (input) input.value = value;
  if (!ADDR_RE.test(value)) {
    showInvalidProjectLink();
    return;
  }
  const current = state.project.requested;
  if (
    current &&
    current.toLowerCase() === value.toLowerCase() &&
    state.project.phase !== "idle"
  ) {
    return;
  }
  loadTokenProject(value);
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
  const token = project && project.token;
  if (typeof token === "string" && ADDR_RE.test(token)) {
    const viewButton = el(
      "button",
      "mini-link mini-btn",
      t("market.viewProject"),
    );
    viewButton.type = "button";
    viewButton.addEventListener("click", () => {
      navigateToProject(token);
      $("project-input")?.focus();
    });
    links.append(viewButton);
  }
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
  renderTokenCard();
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
    applyProjectRoute();
  });
  window.addEventListener("hashchange", applyProjectRoute);

  const projectRefresh = $("project-refresh");
  if (projectRefresh) {
    projectRefresh.addEventListener("click", () => {
      const requested = state.project.requested;
      const target = ADDR_RE.test(requested || "")
        ? requested
        : defaultProjectAddress();
      if (target) loadTokenProject(target);
    });
  }

  const projectForm = $("project-form");
  if (projectForm) {
    projectForm.addEventListener("submit", (event) => {
      event.preventDefault();
      const input = $("project-input");
      const value = input ? input.value.trim() : "";
      if (!ADDR_RE.test(value)) {
        state.project = { ...state.project, formError: "project.invalidAddress" };
        renderTokenFormError();
        return;
      }
      if (input) input.value = value;
      state.project = { ...state.project, formError: null };
      renderTokenFormError();
      navigateToProject(value);
    });
  }
  const projectInput = $("project-input");
  if (projectInput) {
    projectInput.addEventListener("input", () => {
      if (state.project.formError) {
        state.project = { ...state.project, formError: null };
        renderTokenFormError();
      }
    });
  }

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
  applyProjectRoute();
  loadMarket();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init, { once: true });
} else {
  init();
}
