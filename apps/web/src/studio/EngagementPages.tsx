import { fmt } from "../components/SpotShared";
import { Icon, type IconName } from "../components/UI";
import { marketStats } from "../lib/marketBoard";
import type { Snapshot } from "../lib/spot";
import { Debut } from "./Brand";
import "./engagement.css";

type Chapter = {
  slug: string;
  title: string;
  icon: IconName;
  summary: string;
  sections: [string, string][];
  action?: [string, string];
};

const chapters: Chapter[] = [
  {
    slug: "quickstart",
    title: "快速开始",
    icon: "wallet",
    summary: "先看行情，再准备你的第一个 BSC 钱包。",
    sections: [
      ["先逛市场", "无需连接钱包就能查看公开行情。打开「发现市场」，选择一枚代币，先看合约地址、最近成交和募资进度。看到「演示」标记时，价格和成交仅供体验。"],
      ["选对钱包和网络", "准备交易时，登录后在「我的资产」选择交易钱包。核对完整地址和 BNB Smart Chain 主网，再向该地址充值。首次使用新地址，建议先小额试转。"],
      ["留一点 BNB", "BSC 用原生 BNB 支付网络费。买入时别用完全部 BNB，之后授权、卖出和转账也可能需要网络费。发行代币前还要单独核对发行钱包的余额。"],
    ],
    action: ["去发现市场", "#/"],
  },
  {
    slug: "markets",
    title: "发现市场",
    icon: "search",
    summary: "用合约地址核对代币，读懂成交量和毕业进度。",
    sections: [
      ["缩小查找范围", "市场展示 0xcat 登记的发行。用名称、简称或完整合约地址搜索，也可以按 Classic、OpenFour 筛选发行引擎。点亮星标后，可以从自选再次打开代币。"],
      ["比较近期活跃度", "成交量按 BNB 计，笔数统计成交次数，两者都只覆盖页面标明的近期区块。近期涨跌取最近至多 32 笔成交的首尾价格，不代表 24 小时涨跌。成交太少时可能看不到涨跌。"],
      ["理解毕业进度", "进度反映已募集金额占毕业目标的比例。「即将毕业」可帮助你找到接近目标的代币。毕业后还要查看详情里的迁移状态，确认是否已有可用的 PancakeSwap V2 流动性池。"],
    ],
    action: ["打开市场", "#/"],
  },
  {
    slug: "launch",
    title: "发行代币",
    icon: "rocket",
    summary: "从选择发行钱包到确认交易，逐步核对支出；密封发射目前仅在隔离测试网开放。",
    sections: [
      ["确认公开发行地址", "在「发行代币」选择发行钱包。想把项目资金与日常交易分开，可以创建独立钱包。先核对预览中的公开发行地址，再为发行费、首购和网络费准备原生 BNB。"],
      ["选择发行方式", "无税发行可选 Classic 标准发行或 OpenFour 创作者激励。两者都需要网络费，平台与创作者费率以所选模板为准。有税发行使用 Classic，须核对买卖税率和税金分配。密封发射采用独立的 V3 测试网流程，不会把主网资金带入。"],
      ["密封发射的边界", "密封发射使用固定面额限时认购，窗口关闭后统一清算，参与不足或清算超时可按合约规则退款；认购金额、票数和清算结果仍然公开，隐私只覆盖凭证对应的领币断链。当前入口会明确显示 BSC Testnet，不代表主网已获得自定义模板许可。"],
      ["填写项目资料", "填写名称、简称和简介，上传不超过 5 MB 的 PNG、JPG 或 WebP 图片。选填官网、X、Telegram 和 DeBox 后，在预览中核对目标地址。链接将公开显示在代币详情页。"],
      ["先预览，再确认发行", "签名预览会核对参数并模拟发行。逐项检查首购、交易附带金额、预计网络费和预计总支出。核对过期或模板有变化时，重新预览后再确认主网发行。"],
      ["保存交易哈希", "广播后等待区块确认，可从「我的发行」查看记录。如果页面没匹配到发行事件，先在 BscScan 查看交易是否成功、是否已创建代币，避免重复发行。"],
    ],
    action: ["打开发行页", "#/issue"],
  },
  {
    slug: "trading",
    title: "交易与终端",
    icon: "chart-line",
    summary: "看懂报价、滑点、授权和成交状态。",
    sections: [
      ["核对方向和单位", "在代币详情确认合约地址和当前交易场所。买入时填写要支付的 BNB，卖出时填写代币数量。查看预计收到的数量，以及报价中已计入的项目税和协议费。未知税率仍可能影响到账。"],
      ["读懂滑点和价格影响", "滑点设置决定你愿意接受多大的价格偏差，价格影响反映这笔订单相对小额报价的差异。核对最多支付和报价下限。Classic 卖出的手续费前下限还要扣除费用。报价过期时先重新报价。"],
      ["留意卖出授权", "额度不足时，卖出流程可能先授权本次数量，再提交卖单。两笔操作都要预留 BNB。若仅看到授权记录，先核对卖单是否提交，未成交时授权可能仍然有效。"],
      ["确认成交结果", "使用内置钱包时，标有「点击即提交」的按钮会直接提交交易。提交后在「我的资产」查看交易活动，用交易哈希核对最终结果。确认中或待核对时不要重复下单。"],
    ],
    action: ["选择交易代币", "#/"],
  },
  {
    slug: "privacy",
    title: "资产与隐私",
    icon: "shield-check",
    summary: "分清公开转账与 Hinkal 隐私充值的可见范围。",
    sections: [
      ["核对正在使用的钱包", "在「我的资产」查看当前交易钱包的地址、余额和交易活动。发行页可以使用另一个钱包，充值前请确认目标地址。独立钱包有助于分开记账，两个钱包之间直接转账仍会留下公开关联。"],
      ["公开收款和转账", "普通转账的双方地址与金额在链上公开可见。收款二维码只包含地址，付款时仍需在转出平台选择 BNB Smart Chain，并核对完整地址、币种和金额。"],
      ["用 Hinkal 充值", "隐私充值仅支持 BSC 主网原生 BNB。用另一个地址的浏览器钱包付款，填写目标到账金额并签名获取报价。核对付款与收款地址、协议费和预计网络费，再确认付款。入池后需等待出款。"],
      ["理解隐私边界", "Hinkal 能看到双方地址，交易时间、金额和网络信息也可能暴露关联。订单号和进度保存在本机，请勿公开分享。未到账时用原付款钱包查询订单，先核实出款状态再决定下一步。"],
    ],
    action: ["查看我的资产", "#/wallet"],
  },
  {
    slug: "mcp-cli",
    title: "MCP 与 CLI",
    icon: "terminal",
    summary: "规划中 · 了解自动化工具的用途和授权风险。",
    sections: [
      ["目前尚未开放", "MCP 可让 AI 助手调用工具，CLI 则通过命令行操作。0xcat 的这两种入口都在规划中，目前没有可供安装的官方工具或可执行的接入命令。"],
      ["现在如何操作", "查行情可直接使用「发现市场」，准备发行资料可在发行页暂存草稿，已提交的公开交易可在「我的资产」核对。暂存的草稿仅保留在当前标签页，请在关闭前另存必要资料。"],
      ["识别冒充工具", "遇到自称能自动发币、代签交易的安装包或脚本，请先核实来源。不要向聊天窗口、命令行参数或陌生服务提供助记词、私钥、登录凭据或隐私订单号。"],
    ],
  },
  {
    slug: "security",
    title: "安全与威胁模型",
    icon: "lock-keyhole",
    summary: "识别仿冒代币、签名风险和设备上的敏感记录。",
    sections: [
      ["同名代币可能来自不同合约", "名称、简称和图片都能被仿冒。打开详情，复制完整合约地址，与可信来源逐位比对，再到 BscScan 查看合约。市场收录或毕业状态都无法保证项目安全。"],
      ["弄清每个请求的权限", "签名消息可能授权会话或订单。遇到授权交易，核对被授权的合约和可支配数量。遇到资金交易，核对网络、发送地址、目标合约和支出。看不懂请求或内容与页面不符时，直接取消。"],
      ["保护本机记录", "暂存草稿和开启本机记录后保存的交易资料均未加密。共用设备上避免开启保存，也不要公开分享含完整钱包地址和交易哈希的对账单。清除本机记录不会删除链上交易。"],
    ],
    action: ["了解资产与隐私", "#/docs/privacy"],
  },
  {
    slug: "faq",
    title: "常见问题 FAQ",
    icon: "circle-help",
    summary: "排查行情延迟、报价失败、交易待确认和充值未到账。",
    sections: [
      ["为什么找不到刚发行的代币？", "先从「我的发行」核对交易哈希和确认状态，确认创建成功后再用完整合约地址搜索。清空筛选条件，若行情正在延迟，等待同步后再查。"],
      ["为什么没有报价？", "检查输入是否大于零且小数不超过 18 位，再看交易场所是否可用。已毕业的代币仍需要有流动性的交易池。若只是报价过期，重新报价即可。"],
      ["页面关掉了，需要重新提交吗？", "先回到原钱包查看交易活动。有哈希时用 BscScan 查询，没拿到哈希也要先检查钱包是否已广播。只有确认原交易失败或未提交后，再考虑重试。"],
      ["隐私充值已扣款，为什么余额没变？", "入池与出款分两步完成。在原设备打开本机订单，必要时用原付款钱包签署查询会话，查看出款交易和目标地址。等待期间不要再次付款。"],
    ],
    action: ["核对资产和交易", "#/wallet"],
  },
];

function numberLabel(index: number) {
  return String(index + 1).padStart(2, "0");
}

export function DocsPage({ chapter }: { chapter?: string }) {
  const index = chapters.findIndex((item) => item.slug === chapter);
  const current = chapters[index];
  if (!current) {
    return (
      <div className="engagement-page docs-page">
        {chapter && <p className="guide-missing" role="status">未找到这个章节，请从文档目录中选择。</p>}
        <Debut
          issue={() => { window.location.hash = "#/issue"; }}
          privacy={() => { window.location.hash = "#/docs/privacy"; }}
        />
        <nav aria-label="文档目录">
          <div className="guide-heading">
            <h2>文档目录</h2>
            <a href="#/docs/quickstart">第一次来？从这里开始 <Icon name="arrow-right" /></a>
          </div>
          <div className="docs-grid">
            {chapters.map(({ slug, title, icon, summary }, i) => (
              <a className="doc-card" key={slug} href={`#/docs/${slug}`}>
                <span className="doc-icon"><Icon name={icon} size={21} /></span>
                <span className="doc-no">{numberLabel(i)}</span>
                <h3>{title}</h3>
                <p>{summary}</p>
                <span className="doc-arrow"><Icon name="arrow-up-right" /></span>
              </a>
            ))}
          </div>
        </nav>
      </div>
    );
  }

  const next = chapters[index + 1];
  return (
    <div className="engagement-page docs-page guide-reader">
      <a className="guide-back" href="#/docs"><Icon name="arrow-left" /> 返回文档目录</a>
      <article>
        <span className="page-kicker"><Icon name={current.icon} /> 0XCAT DOCS · {numberLabel(index)}</span>
        <h1>{current.title}</h1>
        <p>{current.summary}</p>
        {current.sections.map(([heading, body]) => (
          <section key={heading}>
            <h2>{heading}</h2>
            <p>{body}</p>
          </section>
        ))}
        <footer>
          {current.action && <a className="guide-action" href={current.action[1]}>{current.action[0]} <Icon name="arrow-up-right" /></a>}
          <a href={next ? `#/docs/${next.slug}` : "#/docs"}>
            {next ? `下一章 · ${next.title}` : "返回文档目录"} <Icon name="arrow-right" />
          </a>
        </footer>
      </article>
      <nav aria-label="章节导航">
        {chapters.map(({ slug, title }, i) => (
          <a href={`#/docs/${slug}`} key={slug} aria-current={slug === chapter ? "page" : undefined}>
            <span className="doc-no">{numberLabel(i)}</span>{title}
          </a>
        ))}
      </nav>
    </div>
  );
}

const wheelSteps: [IconName, string, string, string][] = [
  ["rocket", "发行", "选择发行方式和钱包，核对规则与费用后确认发行。", "launch"],
  ["search", "发现", "从已收录的代币中筛选，查看合约和募资进度。", "markets"],
  ["chart-line", "交易", "在终端查看报价和价格影响，按需提交买卖。", "trading"],
  ["activity", "观察", "近期成交更新市场数据，帮助下一位用户了解活跃度。", "quickstart"],
];

export function FlywheelPage({ snapshot, incomplete, demo }: {
  snapshot?: Snapshot;
  incomplete: boolean;
  demo: boolean;
}) {
  const stats = snapshot && !incomplete ? marketStats(snapshot) : undefined;
  return (
    <div className="engagement-page flywheel-page">
      <header className="engagement-header">
        <span className="page-kicker"><Icon name="refresh-cw" /> 0XCAT FLYWHEEL</span>
        <h1>市场<em>飞轮</em></h1>
        <p>从发行到成交，看看 0xcat 市场最近有多活跃。</p>
      </header>
      <section aria-label="近期市场统计">
        <div className="wheel-window">
          <b><Icon name={demo ? "layers" : "bnb"} /> {demo ? "演示数据 · 仅供体验" : "BSC 主网 · 近期市场"}</b>
          {snapshot && stats && (
            <span>近 {(snapshot.to - snapshot.from + 1).toLocaleString()} 个区块 · #{snapshot.from} – #{snapshot.to}</span>
          )}
        </div>
        {stats ? (
          <div className="flywheel-stats">
            <article><small>收录代币</small><strong>{stats.launches.toLocaleString()}</strong><span>当前市场列表</span></article>
            <article><small>已毕业</small><strong>{stats.graduated.toLocaleString()}</strong><span>收录代币中已毕业</span></article>
            <article><small>近期成交笔数</small><strong>{stats.trades.toLocaleString()}</strong><span>区块窗口内买卖合计</span></article>
            <article><small>近期成交量</small><strong>{fmt(stats.volume, 7)}</strong><span>区块窗口内合计 · BNB</span></article>
          </div>
        ) : (
          <p className="wheel-status" role="status">
            {incomplete || snapshot ? "行情延迟或数据不完整，暂停展示统计，等待同步。" : "正在读取近期市场数据…"}
          </p>
        )}
      </section>
      <section className="flywheel-flow">
        <header>
          <div><h2>市场如何运转</h2><p>选择任一步骤，查看对应指南。</p></div>
          <a href="#/">发现市场 <Icon name="arrow-right" /></a>
        </header>
        <div className="flywheel-steps">
          {wheelSteps.map(([icon, title, body, slug], i) => (
            <a className="flywheel-step" href={`#/docs/${slug}`} key={slug}>
              <span className="step-index">{numberLabel(i)}</span>
              <span className="step-icon"><Icon name={icon} size={21} /></span>
              <h3>{title}</h3>
              <p>{body}</p>
              {i < wheelSteps.length - 1 && <span className="step-arrow"><Icon name="arrow-right" size={17} /></span>}
            </a>
          ))}
        </div>
      </section>
      <div className="flywheel-lower">
        <section className="boundary-card">
          <h2>如何读这些数字</h2>
          <p>收录与毕业数量反映当前列表状态。笔数和成交量只统计上述区块内的成交，窗口滚动时可能下降。成交量包含买入和卖出，不能用来推算平台收入或个人收益。</p>
        </section>
        <section className="boundary-card wheel-plan">
          <h2>生态激励 · 规划中</h2>
          <p>社区奖励、回购与流动性激励仍在讨论中，尚无可领取的奖励。发行、交易或持有代币均不代表获得分红或未来收益。</p>
        </section>
      </div>
    </div>
  );
}
