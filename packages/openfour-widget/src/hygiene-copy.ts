import type { WidgetLocale } from "./i18n.js";

/**
 * Consumer-safe localization for privacy-hygiene output.
 *
 * The SDK returns stable machine codes (`hygiene.reasons`, `hygiene.unknown`,
 * `hygiene.coverage`). Hosts MUST NOT print those codes verbatim in consumer
 * flows: they are developer vocabulary and several of them are explicitly listed
 * in the product's forbidden-term rules for the main user journey.
 *
 * Every helper here degrades safely: an unrecognized code never leaks raw text
 * into the UI, it maps to a generic sentence and the caller can still surface
 * the raw code in a collapsed "technical detail" affordance.
 */

type Dict = Record<string, string>;

const REASONS: Record<WidgetLocale, Dict> = {
  "zh-CN": {
    invalid_recipient: "收币地址格式无效",
    zero_address: "不能填写零地址",
    dangerous_protocol_address: "收币地址属于协议或系统合约地址，存在锁死风险",
    recipient_is_depositor: "该地址曾参与本场认购，使用它会直接暴露资金关联",
    recipient_already_used_in_launch: "该地址已在本场领币中被使用过",
    direct_funding_edge_with_depositor: "检查区间内发现该地址与认购地址存在直接转账记录",
    recipient_nonzero_nonce: "该地址已有链上交易记录，建议更换空白新地址",
    recipient_nonzero_native_balance: "该地址已有 BNB 余额（含陌生尘埃转账），建议换用新地址或知情继续",
    recipient_is_contract: "目标地址是合约地址，建议改用普通空白账户",
    recipient_erc20_balance_or_history: "该地址存在代币余额或历史转账记录",
    shared_funding_source_observed: "观测到与认购地址存在相同资金来源特征",
    small_anonymity_set: "本场参与规模较小，隐私保护强度有限",
    single_ticket_no_anonymity: "唯一对应，无匿名性",
    settled_under_600s:
      "距离结算完成不足 10 分钟，立即领币可能引入时间相关性，建议错峰领取；等待不会增加已封存的参与人数",
    connected_wallet_disconnect_recommended:
      "当前浏览器正连接着该新地址，请先断开该新账户对站点的授权，避免在当前会话绑定",
    recipient_exposed_in_session: "该地址已在当前浏览器会话中暴露",
    incomplete_or_degraded_data: "部分链上数据缺失、过期或双节点返回不一致，当前结果未覆盖全部历史",
  },
  en: {
    invalid_recipient: "Invalid recipient address format",
    zero_address: "Zero address is not allowed",
    dangerous_protocol_address: "Recipient is a protocol or system contract address",
    recipient_is_depositor: "This address deposited in this launch and directly links funds",
    recipient_already_used_in_launch: "This address was already used for another claim in this launch",
    direct_funding_edge_with_depositor: "Direct transfer observed between a depositor and this address",
    recipient_nonzero_nonce: "Address already has prior outgoing transactions",
    recipient_nonzero_native_balance: "Address already holds BNB (including stranger dust)",
    recipient_is_contract: "Address contains contract code; use a fresh standard account",
    recipient_erc20_balance_or_history: "Address has token balance or transfer history",
    shared_funding_source_observed: "Shared funding source detected with a depositor address",
    small_anonymity_set: "Participant set is small; privacy protection is limited",
    single_ticket_no_anonymity: "Unique 1-to-1 match; no anonymity",
    settled_under_600s:
      "Settled less than 10 minutes ago; claiming immediately may introduce timing correlation (waiting does not increase the sealed participant count)",
    connected_wallet_disconnect_recommended:
      "This fresh address is currently connected to the site — disconnect it from this session rather than linking it",
    recipient_exposed_in_session: "This address was already exposed in the current browser session",
    incomplete_or_degraded_data: "Some on-chain data is missing, stale, or conflicting across nodes",
  },
};

const UNKNOWN: Record<WidgetLocale, Dict> = {
  "zh-CN": {
    launch_not_settled: "本场尚未完成结算",
    rpc_block_hash_conflict: "两个节点对同一区块返回了不同哈希",
    single_rpc_degraded: "仅有一个节点可用，无法交叉核对",
    rpc_all_unavailable: "所有节点暂时不可用",
    snapshot_stale: "链上快照已过期",
    recipient_state_unavailable: "无法读取收币地址的余额、交易数或代码",
    settled_block_timestamp_unavailable: "无法读取结算区块时间",
    native_transfer_scan_incomplete: "原生转账扫描未完整覆盖检查区间",
    native_transfer_scan_failed: "原生转账扫描失败",
    native_transfer_scan_unavailable_for_range:
      "检查区间过长，无法在不依赖外部索引器的前提下扫描全部原生转账",
    "erc20_logs_incomplete": "代币 {arg} 的转账日志未完整覆盖检查区间",
    "erc20_check_failed": "代币 {arg} 的余额或转账检查失败",
    "missing_joined_logs": "认购事件日志存在缺失区间 {arg}",
    "missing_claimed_logs": "领币事件日志存在缺失区间 {arg}",
    "degraded": "数据源降级：{arg}",
  },
  en: {
    launch_not_settled: "This launch has not settled yet",
    rpc_block_hash_conflict: "Two nodes returned different hashes for the same block",
    single_rpc_degraded: "Only one node is reachable, so no cross-check is possible",
    rpc_all_unavailable: "All nodes are temporarily unavailable",
    snapshot_stale: "The on-chain snapshot is stale",
    recipient_state_unavailable: "Could not read the recipient balance, nonce, or code",
    settled_block_timestamp_unavailable: "Could not read the settlement block timestamp",
    native_transfer_scan_incomplete: "Native transfer scan did not fully cover the checked range",
    native_transfer_scan_failed: "Native transfer scan failed",
    native_transfer_scan_unavailable_for_range:
      "The checked range is too long to scan all native transfers without an external indexer",
    "erc20_logs_incomplete": "Transfer logs for token {arg} do not fully cover the checked range",
    "erc20_check_failed": "Balance or transfer check failed for token {arg}",
    "missing_joined_logs": "Join event logs are missing for ranges {arg}",
    "missing_claimed_logs": "Claim event logs are missing for ranges {arg}",
    "degraded": "Degraded data source: {arg}",
  },
};

const COVERAGE: Record<WidgetLocale, Dict> = {
  "zh-CN": {
    launch_events: "本场认购、结算、退款与领币事件",
    "recipient_state(balance,nonce,code)": "收币地址的余额、交易数与合约代码",
    top_level_native_transfers: "顶层原生转账",
    native_value_transfers_provably_none:
      "原生资金转账可证明为零（交易数 0 且余额 0，覆盖全部链上历史）",
    "uncovered:internal_call_transfers": "未覆盖：合约内部调用产生的转账",
    "uncovered:zero_value_transactions": "未覆盖：0 金额交易（不转移任何资金）",
    "erc20": "代币 {arg} 的余额与转账记录",
    "blocks": "检查区块 #{arg}",
    pool_events: "资金池事件（认购、结算、取消、退款、领币）",
    core_events: "内盘事件（成交、毕业迁移）",
    merkle_root_reconstruction: "由公开认购事件重建票据树根",
    ledger_conservation_0wei: "资金与代币守恒（0 wei 误差）",
  },
  en: {
    launch_events: "Join, settlement, refund, and claim events for this launch",
    "recipient_state(balance,nonce,code)": "Recipient balance, nonce, and contract code",
    top_level_native_transfers: "Top-level native transfers",
    native_value_transfers_provably_none:
      "Native value transfers provably none (nonce 0 and balance 0, over full chain history)",
    "uncovered:internal_call_transfers": "Not covered: transfers produced by internal contract calls",
    "uncovered:zero_value_transactions": "Not covered: zero-value transactions (they move no funds)",
    "erc20": "Balance and transfer history for token {arg}",
    "blocks": "Checked blocks #{arg}",
    pool_events: "Pool events (join, settle, cancel, refund, claim)",
    core_events: "Core events (trades, graduation migration)",
    merkle_root_reconstruction: "Ticket tree root rebuilt from public join events",
    ledger_conservation_0wei: "Fund and token conservation (0 wei error)",
  },
};

const FALLBACK: Record<WidgetLocale, string> = {
  "zh-CN": "其他链上检查项（详见技术细节）",
  en: "Other on-chain check (see technical detail)",
};

function shortAddr(value: string): string {
  return /^0x[0-9a-fA-F]{40}$/.test(value) ? `${value.slice(0, 6)}…${value.slice(-4)}` : value;
}

function resolve(dict: Dict, code: string, locale: WidgetLocale): string | undefined {
  const exact = dict[code];
  if (exact !== undefined) return exact;

  // Dynamic codes are shaped `prefix:argument` (e.g. `erc20_logs_incomplete:0x…`).
  const sep = code.indexOf(":");
  if (sep > 0) {
    const prefix = code.slice(0, sep);
    const arg = code.slice(sep + 1);
    const tpl = dict[prefix];
    if (tpl !== undefined) {
      return tpl.replace("{arg}", shortAddr(arg));
    }
  }

  // Coverage codes such as `native_value_transfers_provably_none(nonce=0,…)`.
  const paren = code.indexOf("(");
  if (paren > 0) {
    const tpl = dict[code.slice(0, paren)];
    if (tpl !== undefined) return tpl;
  }

  return undefined;
}

export function hygieneReasonText(code: string, locale: WidgetLocale): string {
  return resolve(REASONS[locale], code, locale) ?? FALLBACK[locale];
}

export function hygieneUnknownText(code: string, locale: WidgetLocale): string {
  return resolve(UNKNOWN[locale], code, locale) ?? FALLBACK[locale];
}

export function hygieneCoverageText(code: string, locale: WidgetLocale): string {
  return resolve(COVERAGE[locale], code, locale) ?? FALLBACK[locale];
}

/**
 * True when the code has a dedicated human translation, so callers can decide
 * whether to also expose the raw code as a technical detail.
 */
export function isHygieneCodeTranslated(code: string, locale: WidgetLocale): boolean {
  return (
    resolve(REASONS[locale], code, locale) !== undefined ||
    resolve(UNKNOWN[locale], code, locale) !== undefined ||
    resolve(COVERAGE[locale], code, locale) !== undefined
  );
}
