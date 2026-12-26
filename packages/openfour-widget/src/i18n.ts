import type { ErrorCode, PoolStatus, Stage, State, VaultPhase } from "@0xfour/sdk";

export type WidgetLocale = "zh-CN" | "en";

/**
 * Consumer-safe localized copy for @0xfour/openfour-widget.
 * Strictly zero matches against PRD §5.4 forbidden developer terms.
 */
export const COPY = {
  "zh-CN": {
    createTitle: "发起隐私公平发射",
    createLede: "认购期锁盘防抢跑、统一均价批买，结算后支持空白新地址免 Gas 隐私领币。",
    iconLabel: "代币图标链接（https:// 或 ipfs://）",
    iconPlaceholder: "https://example.com/token.png",
    nameLabel: "代币名称",
    namePlaceholder: "输入代币名称",
    symbolLabel: "代币代码",
    symbolPlaceholder: "输入代币代码（如 MEME）",
    planLabel: "发射方案（锁定单票面额与窗口时长）",
    capLabel: "结算预算上限（BNB）",
    capPlaceholder: "输入含费预算上限",
    planSummary: (d: string, maxP: number, cap: string) =>
      `单票固定 ${d} BNB · 最低成团 3 票 · 满仓上限 ${maxP} 票 · 预算上限 ${cap} BNB`,
    createDisclosureTitle: "签名前规则与公开边界说明",
    createDisclosureBody:
      "代币名称、代码、图标、单票面额与参与人数均会公开上链；认购窗口结束并结算前禁止直接买卖。已连接正确网络时仅需 1 笔钱包交易。",
    createButton: "发起隐私发射（1 笔交易）",
    creating: "正在创建发射...",
    launchTitle: "隐私公平发射房间",
    ticketSize: "单票固定面额",
    participants: "当前有效票数",
    minParticipantsHint: "满 3 票后可在关窗时结算，不足 3 票则关窗后发起取消并逐笔全退",
    budgetCap: "结算预算上限",
    perTicketTokens: "每票应得代币",
    perTicketRefund: "每票超募/取消退款",
    staleBanner: "链上数据暂时过期或双节点未完全确认，已暂停盲目写入，请稍后刷新。",
    pausedBanner: "该代币当前已暂停，新认购已关闭，既有退出与退款权限不受影响。",
    joinSectionTitle: "阶段 1 · 隐私认购",
    generateCodeBtn: "生成隐私领币凭证",
    recoveryWarning:
      "持有此一次性恢复码即可领走本票代币。服务器与钱包均不保存该恢复码；丢失将无法隐私领币，但不影响原地址退款。",
    copyCodeBtn: "复制恢复码",
    copiedCodeBtn: "已复制",
    downloadReceiptBtn: "下载 .txt 收据",
    confirmCodeLabel: "请从已保存的副本粘贴恢复码进行核对（单独勾选无法放行）",
    confirmCodePlaceholder: "粘贴以 0x4-v1- 开头的恢复码",
    confirmCodeBtn: "核对恢复码",
    backupVerified: "恢复码已核对通过，现可发起固定面额认购。",
    joinBtn: "确认认购（1 笔交易）",
    releaseBtn: "清空本地临时凭证",
    settlementSectionTitle: "结算与兜底操作",
    finalizeBtn: "帮全场完成结算",
    cancelExpiredBtn: "超时触发取消全退",
    refundInputLabel: "原认购地址（触发原路退款，含 WBNB 自动兜底）",
    refundBtn: "触发退款到原地址",
    claimSectionTitle: "阶段 2 · 空白新地址免 Gas 隐私领币（无需连接原钱包）",
    freshAddressGuideTitle: "如何 10 秒获得空白新地址",
    freshAddressGuideBody:
      "在 MetaMask 左上角点击账户选择器 → 添加账户 → 新建账户 → 复制新地址粘贴到下方。请确认助记词已备份并记下账户编号；切勿从原认购钱包向新地址转入 Gas。",
    claimCodeLabel: "输入一次性恢复码",
    claimCodePlaceholder: "粘贴保存的 0x4-v1-... 恢复码",
    recipientLabel: "空白新收币地址",
    recipientPlaceholder: "0x...",
    checkHygieneBtn: "隐私体检",
    checkingHygiene: "正在检查链上状态...",
    hygieneRedTitle: "红灯 · 已阻断默认隐私领币",
    hygieneAmberTitle: "黄灯 · 发现关联或环境风险提示",
    hygieneGreenTitle: "绿灯 · 检查范围内未见直接关联",
    acknowledgeRiskLabel: "我已阅读上述风险说明，仍确认继续领币",
    proveAndRelayBtn: "一键免 Gas 隐私领币",
    directSelfPayBtn: "中继不可用时：知情自付 Gas 领币",
    cancelOpBtn: "取消当前生成",
    claimSuccess: "领币已完成，代币已发放到目标新地址。",
    routeFourBtn: "前往经核验的内盘页面",
    routePcsBtn: "前往 PancakeSwap V2 交易",
    txSuccess: "链上交易已确认",
    stageLabels: {
      loading: "正在校验并加载本地验证资源...",
      proving: "正在本地浏览器生成隐私凭证（可随时取消）...",
      signing: "请在钱包中确认交易...",
      queued: "正在提交至免 Gas 中继队列...",
      broadcast: "交易已广播至网络...",
      confirming: "正在等待 3 个区块确认...",
      done: "已完成",
    } satisfies Record<Stage, string>,
    badges: {
      upcoming: "即将开始",
      open: "进行中（可参与）",
      full: "已满额",
      awaitingSettlement: "待结算",
      claimOrRefund: "可领币 / 可退款",
      cancelled: "已取消（全额退款）",
      trading: "内盘交易中",
      migrating: "毕业迁移中",
      migrated: "已毕业（PCS V2）",
      pausedOrStale: "暂停 / 数据过期",
    },
    hygieneReasons: {
      invalid_recipient: "收币地址格式无效",
      zero_address: "不能填写零地址",
      dangerous_protocol_address: "收币地址属于协议或合约地址，存在锁死风险",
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
      settled_under_600s: "距离结算完成不足 10 分钟，立即领币可能引入时间相关性，建议错峰领取；等待不会增加已封存的参与人数",
      connected_wallet_disconnect_recommended: "当前浏览器正连接着该新地址，请先断开该新账户对站点的授权，避免在当前会话绑定",
      recipient_exposed_in_session: "该地址已在当前浏览器会话中暴露",
      incomplete_or_degraded_data: "部分链上数据缺失、过期或双节点返回不一致，当前结果未覆盖全部历史",
    } as Record<string, string>,
    errors: {
      wrongChain: "钱包当前网络与目标测试网不一致，请先切换网络。",
      accountChanged: "检测到钱包账户已切换，请重新核对恢复码后再操作。",
      walletRequired: "当前操作需要连接钱包，请先连接后重试。",
      rejected: "您已取消钱包签名请求。",
      unsupportedPreset: "当前发射方案未通过安全校验。",
      invalidInput: "填写参数无效或超出允许范围，请检查后重试。",
      backupRequired: "请先完成恢复码保存并回填核对，才能发起认购。",
      invalidRecovery: "恢复码格式错误、校验不通过或与本场记录不匹配。",
      notOpen: "当前不在认购开放时间内。",
      full: "本场认购人数已满。",
      alreadyJoined: "当前钱包已参与过本场认购，每地址每场限购 1 票。",
      notEligible: "当前钱包不符合本场参与条件。",
      notReady: "当前阶段尚未满足该操作的链上条件。",
      paused: "当前发射处于暂停状态。",
      stale: "链上读取数据暂时过期或节点存在分歧，请稍后重试。",
      rpcUnavailable: "链上节点暂时不可用，请稍后重试。",
      pendingUnknown: "交易已发送但暂未查询到回执，请先在区块浏览器核对再决定是否重试。",
      reorg: "检测到链上短重组，正在等待最新确认状态。",
      reverted: "链上执行未通过，请确认条件后重试。",
      assetMismatch: "本地隐私验证资源完整性校验未通过，已自动拦截。",
      proof: "本地隐私凭证生成失败，请重试。",
      cancelled: "当前操作已取消。",
      alreadySpent: "该恢复码对应的代币已被领取。",
      unsafeRecipient: "目标收币地址未通过隐私体检或未勾选风险确认。",
      relayUnavailable: "免 Gas 中继服务暂不可用，请稍后重试或切换知情自付模式。",
      rateLimited: "当前请求过于频繁，请稍后再试。",
      noRefund: "当前地址暂无可领取的退款。",
      priceLimit: "当前成交价格超出设定保护上限。",
    } satisfies Record<ErrorCode, string>,
  },
  en: {
    createTitle: "Create Private Fair Launch",
    createLede:
      "Locked against pre-launch sniping with equal-price batch execution and gasless claim to a fresh address.",
    iconLabel: "Token Icon URL (https:// or ipfs://)",
    iconPlaceholder: "https://example.com/token.png",
    nameLabel: "Token Name",
    namePlaceholder: "Enter token name",
    symbolLabel: "Token Symbol",
    symbolPlaceholder: "Enter symbol (e.g. MEME)",
    planLabel: "Launch Plan (fixed ticket size & window)",
    capLabel: "Settlement Budget Cap (BNB)",
    capPlaceholder: "Enter all-in settlement cap",
    planSummary: (d: string, maxP: number, cap: string) =>
      `Fixed ${d} BNB / ticket · Min 3 tickets · Max ${maxP} tickets · Cap ${cap} BNB`,
    createDisclosureTitle: "Pre-sign Rules & Public Scope",
    createDisclosureBody:
      "Token name, symbol, icon, ticket size, and participant count are public on-chain. Direct buying/selling stays locked until settlement. Only 1 wallet transaction is needed on the right network.",
    createButton: "Launch Now (1 Transaction)",
    creating: "Creating launch...",
    launchTitle: "Private Fair Launch Room",
    ticketSize: "Fixed Ticket Size",
    participants: "Joined Tickets",
    minParticipantsHint:
      "Needs at least 3 tickets to settle after close; under 3 tickets triggers full per-address refund.",
    budgetCap: "Settlement Budget Cap",
    perTicketTokens: "Tokens per Ticket",
    perTicketRefund: "Refund per Ticket",
    staleBanner:
      "On-chain snapshot is stale or dual-node confirmation is degraded. Writes are paused until data refreshes.",
    pausedBanner:
      "This token is currently paused. New joins are halted while existing exit and refund rights remain intact.",
    joinSectionTitle: "Stage 1 · Private Join",
    generateCodeBtn: "Generate Recovery Code",
    recoveryWarning:
      "Anyone holding this one-time recovery code can claim this ticket's tokens. Neither the site nor your wallet stores it; losing it forfeits private claim while leaving refunds to your original wallet intact.",
    copyCodeBtn: "Copy Recovery Code",
    copiedCodeBtn: "Copied",
    downloadReceiptBtn: "Download .txt Receipt",
    confirmCodeLabel: "Paste the saved recovery code below to confirm backup (a checkbox alone is not accepted)",
    confirmCodePlaceholder: "Paste 0x4-v1-... recovery code",
    confirmCodeBtn: "Verify Saved Code",
    backupVerified: "Recovery code verified. You can now submit your fixed-size join transaction.",
    joinBtn: "Join Launch (1 Transaction)",
    releaseBtn: "Clear Local Session Secret",
    settlementSectionTitle: "Settlement & Permissionless Fallbacks",
    finalizeBtn: "Finalize Launch",
    cancelExpiredBtn: "Cancel Expired Launch",
    refundInputLabel: "Original Depositor Address (refunds with automatic WBNB fallback)",
    refundBtn: "Trigger Refund to Depositor",
    claimSectionTitle: "Stage 2 · Gasless Claim to Fresh Address (No Original Wallet Needed)",
    freshAddressGuideTitle: "Get a Fresh Address in 10 Seconds",
    freshAddressGuideBody:
      "In MetaMask, open the account selector → Add account → Create a new account → copy and paste the new address below. Make sure your seed phrase is backed up and never send gas from your deposit wallet.",
    claimCodeLabel: "One-Time Recovery Code",
    claimCodePlaceholder: "Paste saved 0x4-v1-... recovery code",
    recipientLabel: "Fresh Recipient Address",
    recipientPlaceholder: "0x...",
    checkHygieneBtn: "Run Privacy Check",
    checkingHygiene: "Checking on-chain status...",
    hygieneRedTitle: "Red · Default Private Claim Blocked",
    hygieneAmberTitle: "Amber · Linkability or Data Warning",
    hygieneGreenTitle: "Green · No Direct Link Found in Checked Scope",
    acknowledgeRiskLabel: "I understand the risks above and choose to proceed",
    proveAndRelayBtn: "Gasless Private Claim",
    directSelfPayBtn: "Relay Fallback: Self-Pay Gas Claim",
    cancelOpBtn: "Cancel Generation",
    claimSuccess: "Claim confirmed. Tokens have been delivered to the fresh recipient address.",
    routeFourBtn: "Open Verified Market Page",
    routePcsBtn: "Trade on PancakeSwap V2",
    txSuccess: "Transaction confirmed",
    stageLabels: {
      loading: "Verifying and loading local privacy assets...",
      proving: "Generating private claim credentials in browser (cancel anytime)...",
      signing: "Please confirm transaction in your wallet...",
      queued: "Submitting to gasless relay queue...",
      broadcast: "Transaction broadcast to network...",
      confirming: "Waiting for 3 block confirmations...",
      done: "Done",
    } satisfies Record<Stage, string>,
    badges: {
      upcoming: "Upcoming",
      open: "Open",
      full: "Full",
      awaitingSettlement: "Awaiting Settlement",
      claimOrRefund: "Ready to Claim / Refund",
      cancelled: "Cancelled (Full Refund)",
      trading: "Bonding Curve Live",
      migrating: "Graduating",
      migrated: "Graduated (PCS V2)",
      pausedOrStale: "Paused / Stale Data",
    },
    hygieneReasons: {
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
      incomplete_or_degraded_data:
        "Some on-chain data is missing, stale, or conflicting across nodes",
    } as Record<string, string>,
    errors: {
      wrongChain: "Wallet is connected to the wrong network. Please switch networks first.",
      accountChanged: "Wallet account changed. Please verify your recovery code again.",
      walletRequired: "Please connect a wallet to perform this action.",
      rejected: "Transaction signing was cancelled in your wallet.",
      unsupportedPreset: "This launch configuration failed security validation.",
      invalidInput: "One or more inputs are invalid or out of bounds.",
      backupRequired: "Please save and verify your recovery code before joining.",
      invalidRecovery: "Recovery code is invalid or does not match this launch.",
      notOpen: "This launch is not currently open for joining.",
      full: "This launch has reached its ticket limit.",
      alreadyJoined: "This wallet has already joined (1 ticket per address per launch).",
      notEligible: "This wallet is not eligible for this launch.",
      notReady: "This action is not available in the current launch stage.",
      paused: "This launch is currently paused.",
      stale: "Chain data is stale or degraded. Please refresh and try again.",
      rpcUnavailable: "Network node is temporarily unavailable. Please retry shortly.",
      pendingUnknown: "Transaction status is unknown. Check the block explorer before retrying.",
      reorg: "Short chain reorganization detected. Waiting for updated confirmation.",
      reverted: "On-chain transaction reverted. Check conditions and try again.",
      assetMismatch: "Local privacy asset integrity check failed. Claim blocked for safety.",
      proof: "Failed to generate local privacy claim credentials. Please retry.",
      cancelled: "Operation cancelled.",
      alreadySpent: "This recovery code has already been claimed.",
      unsafeRecipient: "Recipient address failed privacy check or risk confirmation was not checked.",
      relayUnavailable: "Gasless relay is currently unavailable. Retry or use self-pay fallback.",
      rateLimited: "Too many requests. Please wait a moment and try again.",
      noRefund: "No refund is currently due for this address.",
      priceLimit: "Execution price exceeded the configured safety limit.",
    } satisfies Record<ErrorCode, string>,
  },
} as const;

export function getStatusBadges(
  state: Pick<State, "poolStatus" | "vaultPhase" | "paused" | "stale">,
  locale: WidgetLocale
): { label: string; tone: "brand" | "warn" | "danger" | "success" | "neutral" }[] {
  const t = COPY[locale].badges;
  const out: { label: string; tone: "brand" | "warn" | "danger" | "success" | "neutral" }[] = [];

  if (state.paused || state.stale) {
    out.push({ label: t.pausedOrStale, tone: "warn" });
  }

  switch (state.poolStatus as PoolStatus) {
    case "Upcoming":
      out.push({ label: t.upcoming, tone: "neutral" });
      break;
    case "Open":
      out.push({ label: t.open, tone: "brand" });
      break;
    case "Full":
      out.push({ label: t.full, tone: "warn" });
      break;
    case "AwaitingSettlement":
    case "Settling":
      out.push({ label: t.awaitingSettlement, tone: "warn" });
      break;
    case "Cancelled":
      out.push({ label: t.cancelled, tone: "danger" });
      // NEVER label Cancelled as handed over to Trading/Migrated!
      return out;
    case "Settled":
      out.push({ label: t.claimOrRefund, tone: "success" });
      break;
  }

  if (state.poolStatus === "Settled") {
    switch (state.vaultPhase as VaultPhase) {
      case "Trading":
        out.push({ label: t.trading, tone: "brand" });
        break;
      case "MigratePending":
      case "SoldOut":
        out.push({ label: t.migrating, tone: "warn" });
        break;
      case "Migrated":
        out.push({ label: t.migrated, tone: "success" });
        break;
      default:
        break;
    }
  }

  return out;
}
