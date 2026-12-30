// Deterministic privacy hygiene & self-linkage risk analyzer for 0xcat.
// Operates strictly on local session state and on-chain readings; never uploads addresses or logs linkages.
import { formatGwei, isAddress, isAddressEqual, type Address } from "viem";
import { core, manager, router } from "./bsc.ts";
import { pool as hinkalPool } from "./hinkal.ts";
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

const KNOWN_CONTRACTS: { address: Address; label: string }[] = [
  { address: manager, label: "Four.meme Classic 交易合约" },
  { address: core, label: "OpenFour Core 交易合约" },
  { address: router, label: "PancakeSwap V2 路由合约" },
  { address: hinkalPool, label: "Hinkal 入池合约（请通过隐私转账流程交互）" },
];

export function checkTransferLinkage(params: {
  sender: Address;
  recipientInput: string;
  siblingWallets?: AccountWalletInfo[];
  externalWallet?: Address | null;
}): LinkageWarning | null {
  const raw = params.recipientInput.trim();
  if (!isAddress(raw)) return null;

  if (isAddressEqual(raw, params.sender)) {
    return {
      severity: "info",
      code: "self_transfer",
      title: "收款地址与当前发送钱包相同",
      detail: "向自己公开转账不会移动资金，只会消耗 BNB 网络费。",
      suggestPrivateSend: false,
    };
  }

  const contract = KNOWN_CONTRACTS.find((c) => isAddressEqual(c.address, raw));
  if (contract) {
    return {
      severity: "critical",
      code: "protocol_contract",
      title: "目标地址是已知协议合约",
      detail: `该地址是 ${contract.label}，直接公开转账极可能导致资产无法找回。`,
      suggestPrivateSend: false,
    };
  }

  const sibling = params.siblingWallets?.find(
    (w) => !isAddressEqual(w.address, params.sender) && isAddressEqual(w.address, raw),
  );
  if (sibling) {
    return {
      severity: "critical",
      code: "sibling_wallet_link",
      title: `同账户钱包直转风险（${sibling.alias}）`,
      detail: `该地址是您同账户内的「${sibling.alias}」。公开直转会在 BSC 链上永久建立两个交易身份的直接关联；如需保持地址隔离，请改用「隐私提现」。`,
      suggestPrivateSend: true,
      matchedAlias: sibling.alias,
    };
  }

  if (params.externalWallet && isAddressEqual(params.externalWallet, raw)) {
    return {
      severity: "high",
      code: "external_wallet_link",
      title: "公开转出至浏览器外部钱包",
      detail:
        "该地址与当前浏览器连接的外部钱包一致。公开转出会在链上暴露主钱包与交易钱包的直接关系；如需减少关联，请改用「隐私提现」。",
      suggestPrivateSend: true,
    };
  }

  return null;
}

export function checkTaxRecipientPrivacy(params: {
  recipientInput: string;
  currentWallet?: Address;
  siblingWallets?: AccountWalletInfo[];
}): { severity: "high" | "info"; message: string } | null {
  const raw = params.recipientInput.trim();
  if (!isAddress(raw)) return null;

  if (params.currentWallet && isAddressEqual(raw, params.currentWallet)) {
    return {
      severity: "info",
      message: "收款钱包与当前公开发行地址一致：该地址将写入链上模板参数并永久公开。",
    };
  }

  const sibling = params.siblingWallets?.find((w) => isAddressEqual(w.address, raw));
  if (sibling) {
    return {
      severity: "high",
      message: `该收款地址属于同账户内的「${sibling.alias}」：将其设为公开分税地址会把发币钱包与「${sibling.alias}」永久关联在链上。`,
    };
  }

  return null;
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
  const unverifiedCount = params.activities.filter((a) => a.status === "unverified").length;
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
      detail: "存在未匹配预期事件的交易，请先在下方活动列表核对 BscScan 回执，切勿盲目重试。",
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
