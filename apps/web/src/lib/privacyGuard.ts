// Deterministic privacy hygiene & self-linkage risk analyzer for 0xcat.
// Operates strictly on local session state and on-chain readings; never uploads addresses or logs linkages.
import { formatGwei, getAddress, isAddress, isAddressEqual, zeroAddress, type Address } from "viem";
import { core, factory, helper, manager, router, tools, wbnb } from "./bsc.ts";
import type { Activity } from "./history.ts";

export interface AccountWalletInfo {
  address: Address;
  alias: string;
  index: number;
  hidden?: boolean;
}

export interface LinkageWarning {
  severity: "critical" | "high" | "info";
  code: "self_transfer" | "sibling_wallet_link" | "external_wallet_link" | "protocol_contract";
  title: string;
  detail: string;
  suggestPrivateSend: boolean;
  matchedAlias?: string;
}

export const pool = getAddress("0x7cb60446d7635C68EDf1c568cac74A1f98c1Cfa4");
export const usdt = getAddress("0x55d398326f99059ff775485246999027b3197955");
export const usdc = getAddress("0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d");
const contracts = new Map([
  [manager.toLowerCase(), "Four.meme Classic 交易合约"],
  [helper.toLowerCase(), "Four.meme 查询合约"],
  [core.toLowerCase(), "OpenFour Core 交易合约"],
  [tools.toLowerCase(), "OpenFour Tools 查询合约"],
  [router.toLowerCase(), "PancakeSwap V2 路由合约"],
  [factory.toLowerCase(), "PancakeSwap V2 工厂合约"],
  [pool.toLowerCase(), "Hinkal 入池合约"],
  [wbnb.toLowerCase(), "WBNB 合约"],
  [usdt.toLowerCase(), "USDT 合约"],
  [usdc.toLowerCase(), "USDC 合约"],
]);

export function protocolDestination(address: string) {
  return contracts.get(address.toLowerCase());
}

interface Recipient {
  recipientInput: string;
  siblingWallets?: readonly AccountWalletInfo[];
  externalWallets?: readonly Address[];
}

export function checkTransferLinkage(
  params: Recipient & { sender?: Address; token?: Address },
): LinkageWarning | null {
  const raw = params.recipientInput.trim();
  if (!isAddress(raw)) return null;

  const contract =
    protocolDestination(raw) ??
    (params.token && params.token !== zeroAddress && isAddressEqual(raw, params.token) ? "当前代币合约" : null);
  if (contract) {
    return {
      severity: "critical",
      code: "protocol_contract",
      title: "目标地址是已知协议合约",
      detail: `该地址是 ${contract}，已阻止直接转账，以免资产无法找回。`,
      suggestPrivateSend: false,
    };
  }

  if (params.sender && isAddressEqual(raw, params.sender)) {
    return {
      severity: "info",
      code: "self_transfer",
      title: "收款地址与当前发送钱包相同",
      detail: "不能转给当前发送钱包，请更换收款地址。",
      suggestPrivateSend: false,
    };
  }

  const sibling = params.siblingWallets?.find((w) => isAddressEqual(w.address, raw));
  if (sibling) {
    const alias = sibling.hidden ? "已隐藏的钱包" : sibling.alias;
    return {
      severity: "critical",
      code: "sibling_wallet_link",
      title: `同账户钱包直转风险（${alias}）`,
      detail: "公开直转会在 BSC 链上永久关联这两个交易钱包。",
      suggestPrivateSend: !params.token || params.token === zeroAddress,
      matchedAlias: alias,
    };
  }

  if (params.externalWallets?.some((wallet) => isAddressEqual(wallet, raw))) {
    return {
      severity: "high",
      code: "external_wallet_link",
      title: "公开转出至浏览器外部钱包",
      detail: "该地址与浏览器连接的外部钱包一致。公开转出会在链上永久关联外部钱包与交易钱包。",
      suggestPrivateSend: !params.token || params.token === zeroAddress,
    };
  }

  return null;
}

export function checkTaxRecipientPrivacy(params: Recipient & { currentWallet?: Address }) {
  const match = checkTransferLinkage({ ...params, sender: params.currentWallet });
  if (!match) return null;
  let message: string;
  switch (match.code) {
    case "protocol_contract":
      message = "不能将协议合约设为分税收款钱包，税款可能无法找回。";
      break;
    case "self_transfer":
      message = "收款钱包与当前发行地址一致，该地址将作为分税钱包永久公开。";
      break;
    case "sibling_wallet_link":
      message = `公开分税会在链上永久关联发行钱包和同账户内的「${match.matchedAlias}」。`;
      break;
    case "external_wallet_link":
      message = "收款地址与浏览器连接的外部钱包一致。公开分税会在链上永久关联发行钱包与外部钱包。";
  }
  return {
    code: match.code,
    severity: match.code === "sibling_wallet_link" ? ("high" as const) : match.severity,
    message,
  };
}

export interface ExternalAccounts {
  available: boolean;
  addresses: readonly Address[];
}

// A failed or malformed read must never turn an already detected link into a clean result.
export function externalAccounts(value: unknown, previous?: ExternalAccounts): ExternalAccounts {
  const addresses: Address[] = [];
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === "string" && isAddress(item, { strict: false })) addresses.push(getAddress(item));
    }
    if (addresses.length === value.length) return { available: true, addresses };
  }
  return { available: false, addresses: [...new Set([...addresses, ...(previous?.addresses ?? [])])] };
}

export function publicDestination(
  sender: Address,
  kind: Address | "tax",
  recipientInput: string,
  siblingWallets: readonly AccountWalletInfo[],
  external?: ExternalAccounts,
) {
  const params = { recipientInput, siblingWallets, externalWallets: external?.addresses };
  const linkage = kind === "tax" ? null : checkTransferLinkage({ ...params, sender, token: kind });
  const taxNotice = kind === "tax" ? checkTaxRecipientPrivacy({ ...params, currentWallet: sender }) : null;
  const code = linkage?.code ?? taxNotice?.code;
  const blocked = code === "protocol_contract" || linkage?.code === "self_transfer";
  const requiresConsent = !!code && !blocked;
  const key = [sender, kind, recipientInput.trim().toLowerCase(), code, external?.available,
    external?.addresses.join(",")].join(":");
  return { key, blocked, requiresConsent, linkage, taxNotice };
}

export interface HygieneCheck {
  id: string;
  status: "ok" | "warn" | "risk";
  label: string;
  detail: string;
}

export interface WalletHygieneReport {
  gasStatus: "empty" | "tight" | "ready";
  gasGwei: string | null;
  estimatedSwaps: number;
  pendingCount: number;
  unverifiedCount: number;
  confirmedApprovalCount: number;
  localFootprint: {
    historyMode: "device" | "tab";
    activityCount: number;
    privateOrderCount: number;
    hasIssueDraft: boolean;
  };
  checks: HygieneCheck[];
}

// Conservative standard BSC swap gas envelope (~220k gas).
const SWAP_GAS_UNITS = 220_000n;
const FALLBACK_GAS_PRICE = 1_000_000_000n; // 1 Gwei fallback when live gasPrice is still loading.

export function assessWalletHygiene(params: {
  balanceWei?: bigint;
  gasPriceWei?: bigint;
  activities: Activity[];
  historySaved: boolean;
  privateOrderCount: number;
  hasIssueDraft: boolean;
  siblingCount: number;
}): WalletHygieneReport {
  const gasPrice = params.gasPriceWei && params.gasPriceWei > 0n ? params.gasPriceWei : FALLBACK_GAS_PRICE;
  const perSwapCost = SWAP_GAS_UNITS * gasPrice;
  const balance = params.balanceWei ?? 0n;
  const estimatedSwaps = perSwapCost > 0n ? Number(balance / perSwapCost) : 0;

  let gasStatus: WalletHygieneReport["gasStatus"] = "ready";
  if (params.balanceWei === undefined || balance === 0n) gasStatus = "empty";
  else if (estimatedSwaps < 3) gasStatus = "tight";

  const pendingCount = params.activities.filter((a) => a.status === "pending").length;
  const unverifiedCount = params.activities.filter(
    (a) => a.status === "unverified" || a.status === "review",
  ).length;
  const confirmedApprovalCount = params.activities.filter(
    (a) => a.action === "approve" && a.status === "confirmed",
  ).length;

  const checks: HygieneCheck[] = [];

  if (gasStatus === "empty") {
    checks.push({
      id: "gas",
      status: "risk",
      label: "BNB 燃料余额为空",
      detail: "当前内置钱包尚无 BNB。建议经由「隐私充值」从独立外部钱包注入原生 BNB，减少链上直接关联。",
    });
  } else if (gasStatus === "tight") {
    checks.push({
      id: "gas",
      status: "warn",
      label: `BNB 燃料偏紧（约可覆盖 ${estimatedSwaps} 次标准操作）`,
      detail: "授权 + 卖出需要连续两笔交易燃料，建议预留充足原生 BNB 以防中途停在授权阶段。",
    });
  } else {
    checks.push({
      id: "gas",
      status: "ok",
      label: `BNB 燃料充足（约可覆盖 ${Math.min(estimatedSwaps, 999)}${estimatedSwaps > 999 ? "+" : ""} 次标准操作）`,
      detail: params.gasPriceWei
        ? `按当前 BSC 实时 Gas ≈ ${Number(formatGwei(params.gasPriceWei)).toFixed(2)} Gwei 估算。`
        : "可用于买卖、精确授权、撤销授权与发币。",
    });
  }

  if (unverifiedCount > 0) {
    checks.push({
      id: "unverified",
      status: "risk",
      label: `${unverifiedCount} 条链上记录待人工核对`,
      detail: "部分交易的链上结果尚未核实，请先在下方活动列表核对 BscScan 回执，切勿盲目重试。",
    });
  } else if (pendingCount > 0) {
    checks.push({
      id: "pending",
      status: "warn",
      label: `${pendingCount} 笔交易正在等待 3 次区块确认`,
      detail: "请等待确认完成或核对哈希后再提交新交易。",
    });
  } else {
    checks.push({
      id: "txs",
      status: "ok",
      label: "无挂起或异常未核对交易",
      detail: "所有已知活动均已结算或处于清洁状态。",
    });
  }

  checks.push({
    id: "storage",
    status: params.historySaved ? "warn" : "ok",
    label: params.historySaved ? "本机持久化已开启（未加密）" : "交易记录仅限当前标签页",
    detail: params.historySaved
      ? "普通交易哈希已保存在本浏览器 localStorage；共用设备请在使用后点击「清除记录」。"
      : "关闭标签页后普通交易历史自动释放；如需保留跨会话持仓成本可在上方主动开启。",
  });

  checks.push({
    id: "private",
    status: "ok",
    label: `隐私转账本机引用：${params.privateOrderCount} 条`,
    detail: "本机仅存订单编号与阶段，不保存付款地址、收款地址、金额或交易哈希；请勿向他人泄露订单号。",
  });

  if (params.siblingCount > 1) {
    checks.push({
      id: "siblings",
      status: "ok",
      label: `账户隔离身份：${params.siblingCount} 个内置钱包`,
      detail: "同账户钱包间请勿直接公开互转，以免在链上合并身份；转账时系统将自动检测并拦截提醒。",
    });
  }

  return {
    gasStatus,
    gasGwei: params.gasPriceWei ? Number(formatGwei(params.gasPriceWei)).toFixed(2) : null,
    estimatedSwaps,
    pendingCount,
    unverifiedCount,
    confirmedApprovalCount,
    localFootprint: {
      historyMode: params.historySaved ? "device" : "tab",
      activityCount: params.activities.length,
      privateOrderCount: params.privateOrderCount,
      hasIssueDraft: params.hasIssueDraft,
    },
    checks,
  };
}
