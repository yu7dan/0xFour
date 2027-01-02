import { Action } from "./Controls";
import { Wordmark } from "./metal/Wordmark";
import { Icon } from "../components/UI";
import onyx from "./metal/onyx.webp";
import silver from "./metal/silver.webp";
import enamel from "./metal/enamel.webp";
import navA from "./metal/onyx-nav.webp";
import navB from "./metal/silver-nav.webp";
import navC from "./metal/enamel-nav.webp";
import rocket from "./metal/launch.webp";

const marks = [
  ["黑铬", onyx, navA],
  ["液态银", silver, navB],
  ["珐琅", enamel, navC],
] as const;
export function Brand({ variant, home }: { variant: number; home: () => void }) {
  return (
    <button className="brand" aria-label="0xcat 首页" onClick={home}>
      <span>
        <img src={marks[variant]![2]} alt="" />
      </span>
      <Wordmark />
    </button>
  );
}
export function Specimen({ variant, choose }: { variant: number; choose: (i: number) => void }) {
  return (
    <div className="specimen">
      <div className="marks">
        {marks.map(([title, src], i) => (
          <button key={title} onClick={() => choose(i)} aria-pressed={variant === i}>
            <img src={src} alt={title} />
            <span>
              {"ABC"[i]} · {title}
            </span>
          </button>
        ))}
      </div>
      <div className="lockups">
        {["light", "dark"].map((mode) => (
          <div key={mode} className={mode}>
            <img src={marks[variant]![2]} alt="" />
            <Wordmark />
          </div>
        ))}
      </div>
      <p>点击徽标应用到导航栏。选择会保存在本机。</p>
    </div>
  );
}
export function Debut({ issue, privacy }: { issue: () => void; privacy: () => void }) {
  return (
    <div className="debut">
      <div className="launch-art">
        <img src={rocket} alt="骑着火箭出发的黑铬猫" />
      </div>
      <div className="debut-copy">
        <div className="eyebrow">
          <Icon name="bnb" /> BNB SMART CHAIN
        </div>
        <h1>
          让你的第一只猫
          <br />
          <em>出发！</em>
        </h1>
        <p>从准备独立钱包开始，选择发行方式，核对链上费用，完成首次发行。</p>
        <div className="line">
          <Action onClick={issue}>
            <Icon name="rocket" /> 开始发行
          </Action>
          <button onClick={privacy}>
            <Icon name="shield-check" />
            了解隐私充值
          </button>
        </div>
      </div>
      <section className="steps">
        {[
          ["wallet", "准备独立钱包", "将发行资金与日常资产分开，可选隐私充值。"],
          ["image", "设计你的代币", "上传头像，设置名称、符号和发行规则。"],
          ["rocket", "确认发行", "核对费用并签名，确认成功后等待登记与行情同步。"],
        ].map(([icon, title, body], i) => (
          <article key={title}>
            <span className="line">
              <Icon name={icon as "wallet" | "image" | "rocket"} size={23} />0{i + 1}
            </span>
            <h3>{title}</h3>
            <p>{body}</p>
          </article>
        ))}
      </section>
    </div>
  );
}
