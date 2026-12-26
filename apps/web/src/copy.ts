export type AppLocale = "zh-CN" | "en";
export type AppTheme = "dark" | "light";

/**
 * Consumer-facing copy for the 4 main routes (/, /create, /launch/:token, /my).
 * Strictly audited against PRD §5.4: ZERO forbidden developer terms allowed!
 */
export const MAIN_COPY = {
  "zh-CN": {
    navPlaza: "发射广场",
    navCreate: "发起发射",
    navMy: "我的凭证",
    connectWallet: "连接钱包",
    disconnectWallet: "断开",
    wrongNetwork: "请切至 BSC 测试网",
    themeDark: "深色",
    themeLight: "浅色",
    provenanceBanner:
      "BSC 测试网 · 当前为项目自有测试网部署，复用官方 OpenFour 实现并验证自定义发射方案，非官方已上线状态。",
    heroTitle: "发射期隐私公平发射层",
    heroSub:
      "认购期链上锁盘防直买抢跑，统一固定面额单笔均价批买，结算后支持空白新地址免 Gas 隐身领币；清盘后立即移交公开内盘与自动毕业。",
    heroCta: "发起隐私发射",
    heroMyCta: "查看我的凭证",
    jumpLabel: "按代币地址直达发射房间",
    jumpPlaceholder: "输入 0x 开头的代币合约地址",
    jumpBtn: "进入房间",
    jumpInvalid: "请输入有效的代币合约地址",
    plazaTitle: "实时发射列表",
    plazaRefresh: "刷新列表",
    plazaEmpty:
      "当前部署下暂无已确认的隐私发射场次。您可以点击上方「发起隐私发射」创建首场测试网发射，或在上方输入已有代币地址进入房间。",
    plazaOpenRoom: "进入发射房间",
    promise1Title: "隐身断链领币",
    promise1Body:
      "链上公开总人数与固定面额，但在领币时隐藏消耗的原始认购票，可将代币直接领至全新免 Gas 地址。",
    promise2Title: "防抢跑与绝对均价",
    promise2Body:
      "认购期禁止外部直接买卖，关窗后以单笔原子交易买入内盘，所有合格票成交价完全一致；不足 3 票自动取消并原路全退。",
    promise3Title: "诚实边界声明",
    promise3Body:
      "仅保护发射期领币断链，不提供外盘交易终端，不隐藏总参与人数，也不承诺网络层匿名；切勿用原认购钱包给新收币地址转 Gas。",
    launchVerifyLink: "查看链上隐私证明 →",
    myTitle: "我的凭证与跨设备恢复",
    mySubtitle:
      "连接原认购钱包仅用于查询公开参与记录与退款状态；本网站与钱包均不保存一次性恢复码，签名也无法找回丢失的恢复码。",
    myPublicSection: "已找到公开记录（可查退款）",
    myConnectHint: "请先连接您的原认购钱包以扫描公开参与记录。",
    myNoTickets: "暂未在当前部署中扫描到该钱包的公开参与记录。",
    myRefundDue: "待领取退款",
    myRefunded: "已退款",
    myTriggerRefund: "领取退款到原地址",
    myRecoverSection: "跨设备 / 清缓存恢复（无需连接原钱包）",
    myTokenLabel: "代币合约地址",
    myCodeLabel: "一次性恢复码",
    myCodePlaceholder: "粘贴以 0x4-v1- 开头的恢复码",
    myUnlockBtn: "本地校验并解锁状态",
    myUnlockedReady: "已输入恢复码解锁（可隐身领币）",
    myUnlockedSpent: "该恢复码对应的代币已完成领取",
    myGoClaimBtn: "前往房间发起免 Gas 领币",
    myInvalidRecover: "恢复码无效、与该代币不匹配，或链上数据暂未确认。",
    footerNote: "0xFour V3 · 面向 Four.meme 与 BNB Chain 生态的发射期隐私公平发射层（仅限测试网演示）",
  },
  en: {
    navPlaza: "Launch Plaza",
    navCreate: "Create Launch",
    navMy: "My Tickets",
    connectWallet: "Connect Wallet",
    disconnectWallet: "Disconnect",
    wrongNetwork: "Switch to BSC Testnet",
    themeDark: "Dark",
    themeLight: "Light",
    provenanceBanner:
      "BSC Testnet · Developer-owned testnet deployment reusing official OpenFour implementations to validate a custom preset — not an official Four.meme listing.",
    heroTitle: "Launch-Only Private Fair Launch",
    heroSub:
      "Locked against pre-launch sniping with fixed ticket sizes, one atomic equal-price batch buy, and gasless private claim to a fresh address before handing off to the public market.",
    heroCta: "Create Private Launch",
    heroMyCta: "View My Tickets",
    jumpLabel: "Open a launch room directly by token address",
    jumpPlaceholder: "Enter 0x token contract address",
    jumpBtn: "Open Room",
    jumpInvalid: "Please enter a valid token contract address",
    plazaTitle: "Live Private Launches",
    plazaRefresh: "Refresh",
    plazaEmpty:
      "No confirmed launches found on this deployment yet. Create a new private fair launch above or open an existing token address directly.",
    plazaOpenRoom: "Open Launch Room",
    promise1Title: "Unlinked Gasless Claim",
    promise1Body:
      "Ticket count and fixed size are public, while claiming hides which ticket is spent and delivers tokens directly to a fresh zero-BNB address.",
    promise2Title: "Anti-Snipe Equal Price",
    promise2Body:
      "Direct buying stays locked until settlement. One atomic buy gives every participant the exact same unit price; fewer than 3 tickets cancel with 100% refunds.",
    promise3Title: "Honest Privacy Scope",
    promise3Body:
      "Launch-only protection — no post-launch DEX terminal, no hidden participant count, and no network-layer anonymity claims. Never send gas to your fresh address from your deposit wallet.",
    launchVerifyLink: "View On-Chain Verification →",
    myTitle: "My Tickets & Cross-Device Recovery",
    mySubtitle:
      "Connecting your deposit wallet only scans public participation and refund records. Neither this site nor your wallet stores recovery codes, and signing cannot recover a lost code.",
    myPublicSection: "Public Records Found (Refunds Inspectable)",
    myConnectHint: "Connect your original deposit wallet to scan public participation records.",
    myNoTickets: "No public participation records found for this wallet on the current deployment.",
    myRefundDue: "Refund Due",
    myRefunded: "Refunded",
    myTriggerRefund: "Claim Refund to Original Wallet",
    myRecoverSection: "Cross-Device / Fresh-Browser Recovery (No Original Wallet Needed)",
    myTokenLabel: "Token Contract Address",
    myCodeLabel: "One-Time Recovery Code",
    myCodePlaceholder: "Paste saved 0x4-v1-... recovery code",
    myUnlockBtn: "Verify & Unlock Locally",
    myUnlockedReady: "Unlocked with Recovery Code (Ready for Private Claim)",
    myUnlockedSpent: "This recovery code has already been claimed",
    myGoClaimBtn: "Open Room to Claim Gaslessly",
    myInvalidRecover: "Recovery code is invalid, does not match this token, or chain data is stale.",
    footerNote: "0xFour V3 · Launch-Only Private Fair Launch for Four.meme & BNB Chain (Testnet Prototype)",
  },
} as const;

/**
 * Technical verifier copy ONLY used on `/verify/:token` (permitted by PRD §5.4).
 */
export const VERIFY_COPY = {
  "zh-CN": {
    title: "链上隐私与规则验证台",
    subtitle:
      "本页独立重算链上事件与守恒账本，用于审计与评委复验。绝不生成或公开展示出资地址与收币地址的配对对照表。",
    backToLaunch: "← 返回发射房间",
    runAudit: "重新独立核验",
    blockChecked: "检查确认区块",
    anonymityUpperBound: "匿名集理论上界 k（公开同类票数）",
    coverageTitle: "数据覆盖范围与已知盲区",
    checksTitle: "自动化链上断言",
    ledgerTitle: "资金与代币 0 wei 守恒账本",
    groth16Title: "Groth16 证明与公开信号完整性说明",
    groth16Body:
      "每笔领币均在本地 Web Worker 中校验 WASM / zkey / Verification Key 的 SHA-256，并对 7 项有序公开信号 [finalRoot, D_L, nullifier, tier, recipient, relayerPacked, bind] 生成零知识证明；篡改任一信号均会被链上 ClaimVerifier 拒绝。",
    noPairingNotice: "隐私保护约束：本验证台仅输出聚合统计、独立集合与守恒方程，禁止生成充值地址与领取地址的配对表。",
    failedLoad: "暂无法读取该代币的链上验证数据（请确认代币地址及当前测试网配置）。",
  },
  en: {
    title: "On-Chain Privacy & Rule Verifier",
    subtitle:
      "Independently recomputes events, Merkle root, and zero-wei conservation ledgers. Never constructs or displays depositor-to-recipient pairing tables.",
    backToLaunch: "← Back to Launch Room",
    runAudit: "Re-run Independent Audit",
    blockChecked: "Confirmed Block Checked",
    anonymityUpperBound: "Anonymity Set Upper Bound k (public equal tickets)",
    coverageTitle: "Checked Scope & Disclosed Gaps",
    checksTitle: "Automated On-Chain Checks",
    ledgerTitle: "Zero-Wei Conservation Ledger",
    groth16Title: "Groth16 Proof & Public Signal Integrity",
    groth16Body:
      "Each claim verifies SHA-256 of WASM, zkey, and Verification Key locally inside a Web Worker and proves 7 ordered public signals [finalRoot, D_L, nullifier, tier, recipient, relayerPacked, bind]; mutating any single signal is rejected by ClaimVerifier.",
    noPairingNotice:
      "Privacy invariant: this verifier only reports aggregate invariants and independent checks — never a depositor-to-recipient pairing table.",
    failedLoad: "Unable to load on-chain audit data for this token on the active testnet deployment.",
  },
} as const;
