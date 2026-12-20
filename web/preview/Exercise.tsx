import React, { useState, useEffect } from "react";
import { formatEther } from "ethers/utils";
import { launchRules, projectLinkInput } from "@/lib/launchRules";
import { fmtPrice } from "@/lib/api";
import { Allocation, Avatar, Bar, Bnb, Icon, KV, Copy } from "@/components/UI";
import {
  buy,
  decimal,
  fee,
  launch,
  next,
  quote,
  seal,
  spot,
  initialLiquidity,
  poolQuote,
  tiers,
  type Book,
  type Fill,
  type Action,
  type Curve,
} from "./engine";

const initial = {
  name: "Orbit Bloom",
  symbol: "BLOOM",
  desc: "",
  website: "",
  twitter: "",
  telegram: "",
  maxSupply: "1000000",
  saleAmount: "800000",
  raiseAmount: "1",
  fairPrice: "0.000001",
  sealedPct: "40",
  maxPerUserPct: "50",
  gated: false,
  window: 0,
};
const f = (x: bigint) => formatEther(x).replace(/\.0$/, "");
const qty = (x: bigint) =>
  Number(f(x)).toLocaleString("en-US", { maximumFractionDigits: 6 });
const readable = (x: bigint) => {
  const raw = f(x);
  if (!raw.includes(".") || raw.split(".")[1].length <= 8) return raw;
  return (
    "≈ " +
    Number(raw).toLocaleString("en-US", {
      maximumSignificantDigits: 7,
      maximumFractionDigits: 18,
    })
  );
};
const coin = (x: bigint) => (
  <span title={f(x)}>
    <Bnb>{readable(x)}</Bnb>
  </span>
);
const text = (zh: boolean) => (en: string, cn: string) => (zh ? cn : en);

function CurvePlot({ c, sold, zh }: { c: Curve; sold: bigint; zh: boolean }) {
  const x = (n: bigint) => 12 + (576 * Number(n)) / Number(c.sale);
  const y = (n: bigint) =>
    144 - (122 * Number(spot(c, n) - c.floor)) / Number(c.end - c.floor);
  const l = text(zh);
  return (
    <div className="lab-plot">
      <div className="between">
        <b>{l("Price curve", "价格曲线")}</b>
        <small>BNB / {l("token", "枚")}</small>
      </div>
      <svg
        viewBox="0 0 600 172"
        role="img"
        aria-label={l(
          "Fixed price then rising price",
          "先固定价，再沿曲线递增",
        )}
      >
        <rect
          x="12"
          y="18"
          width={x(c.fixed) - 12}
          height="135"
          fill="var(--tint)"
        />
        {[22, 62, 103, 144].map((a) => (
          <path
            key={a}
            d={"M12 " + a + " H588"}
            stroke="var(--line)"
            strokeDasharray="4 5"
          />
        ))}
        <path
          d={"M12 144 H" + x(c.fixed) + " L588 22"}
          stroke="var(--accent)"
          strokeWidth="4"
          fill="none"
          strokeLinejoin="round"
        />
        <path
          d={"M" + x(c.fixed) + " 18 V154"}
          stroke="var(--accent)"
          strokeDasharray="4 5"
        />
        <circle
          cx={x(sold)}
          cy={y(sold)}
          r="8"
          stroke="var(--card)"
          strokeWidth="3"
          fill="var(--good)"
        />
      </svg>
      <div className="between">
        <small>
          {l("Floor", "固定价")} {fmtPrice(f(c.floor))}
        </small>
        <small>
          {l("End", "终点")} <span title={f(c.end)}>{readable(c.end)}</span>
        </small>
      </div>
    </div>
  );
}

const poolPrice = (bnb: bigint, tokens: bigint) => (bnb * 10n ** 18n) / tokens;
function PracticePool({
  book,
  label,
  zh,
  act,
}: {
  book: Book;
  label: string;
  zh: boolean;
  act: (a: Action) => void;
}) {
  const l = text(zh);
  const [sell, side] = useState(false),
    [value, enter] = useState("0.01");
  const pool = book.pool!;
  const available = sell ? book.holding : book.balance;
  const input = decimal(value);
  const q = poolQuote(pool, sell, input);
  const last = book.fills[0];
  const canSwap = !!q && input <= available;
  const unit = sell ? label : "BNB";
  const current = poolPrice(pool.bnb, pool.tokens);
  const initial = poolPrice(book.raised, initialLiquidity);
  const delta =
    initial > 0n ? Number(((current - initial) * 10000n) / initial) / 100 : 0;
  return (
    <>
      <div className="between pool-head">
        <h2>
          <Icon name="pcs" size={24} />
          {l("Graduated", "已毕业")} · PancakeSwap V2
        </h2>
        <span className="pill">{l("Practice pool", "模拟池")}</span>
      </div>
      <div className="pool-prices">
        <div>
          <small>
            {l("Pool price", "池内现价")} · BNB / {label}
          </small>
          <strong title={f(current)}>{readable(current)}</strong>
        </div>
        <div>
          <small>{l("Since migration", "较组池时")}</small>
          <strong
            style={{
              color:
                delta > 0
                  ? "var(--good)"
                  : delta < 0
                    ? "var(--bad)"
                    : "var(--ink)",
            }}
          >
            {delta > 0 ? "+" : ""}
            {delta.toFixed(2)}%
          </strong>
        </div>
      </div>
      <p className="hint">
        {l(
          "Curve sale closed. Simulated swaps move pool reserves. No real token or pair was created.",
          "曲线已售罄。下方兑换会改变模拟池的储备和价格，不会创建真实代币或交易对。",
        )}
      </p>
      <div className="lab-choice">
        {[false, true].map((v) => (
          <button
            key={String(v)}
            aria-pressed={sell === v}
            onClick={() => {
              side(v);
              enter(v ? f(book.holding) : "0.01");
            }}
          >
            {v ? l("Sell", "卖出") : l("Buy", "买入")}
          </button>
        ))}
      </div>
      <label>
        <span className="between">
          <span>
            {l("You pay", "支付")} · {unit}
          </span>
          <small>
            {l("Available", "可用")}{" "}
            {sell ? qty(available) : readable(available)}
          </small>
        </span>
        <input
          inputMode="decimal"
          autoComplete="off"
          maxLength={40}
          value={value}
          onChange={(e) => enter(e.target.value)}
        />
      </label>
      <div className="pool-pct">
        {[10, 25, 50, 100].map((p) => (
          <button
            key={p}
            className="gray mini"
            disabled={!available}
            onClick={() => enter(f((available * BigInt(p)) / 100n))}
          >
            {p === 100 ? l("Max", "全部") : p + "%"}
          </button>
        ))}
      </div>
      <section className="note">
        <KV label={l("You receive", "预计获得")}>
          {q ? (
            sell ? (
              coin(q.output)
            ) : (
              <span title={f(q.output)}>
                {readable(q.output)} {label}
              </span>
            )
          ) : (
            "—"
          )}
        </KV>
        <KV label={l("Price after swap", "兑换后池价")}>
          {q ? coin(poolPrice(q.after.bnb, q.after.tokens)) : "—"}
        </KV>
        <KV label={l("Fee included", "已含模拟手续费")}>0.2%</KV>
      </section>
      {value && !canSwap && (
        <small role="status">
          {input > available
            ? l("Insufficient practice balance.", "模拟余额不足。")
            : l(
                "Enter a positive amount with nonzero output.",
                "请输入可以获得代币或 BNB 的有效数量。",
              )}
        </small>
      )}
      <button
        className="primary wide"
        disabled={!canSwap}
        onClick={() => {
          if (canSwap) {
            act({ kind: "swap", sell, input, expected: q.output });
            enter("");
          }
        }}
      >
        {sell
          ? l("Simulate pool sale", "模拟池内卖出")
          : l("Simulate pool buy", "模拟池内买入")}
      </button>
      {(last?.kind === "poolBuy" || last?.kind === "poolSell") && (
        <div className="notice" role="status">
          <Icon name="circle-check" />{" "}
          {last.kind === "poolSell"
            ? l("Last sale", "上笔卖出")
            : l("Last buy", "上笔买入")}{" "}
          · {qty(last.tokens)} {label} · {coin(last.paid)}
        </div>
      )}
      <a href="#OBSD" className="btn gray wide">
        {l("Inspect a fork migration", "查看分叉迁移凭证")}
        <Icon name="arrow-right" />
      </a>
    </>
  );
}

export function Exercise({ zh }: { zh: boolean }) {
  const l = text(zh);
  const [draft, edit] = useState(initial);
  const [book, save] = useState<Book | null>(null);
  const [review, confirm] = useState(false),
    [reset, askReset] = useState(false);
  const [budget, changeBudget] = useState("0.037"),
    [min, changeMin] = useState("35000");
  const [sell, setSell] = useState(false),
    [size, changeSize] = useState("0.05");
  const [publicOnly, showPublic] = useState(false),
    [fail, error] = useState(false);
  const [logo, setLogo] = useState(""),
    [badFile, fileError] = useState(false);
  useEffect(
    () => () => {
      if (logo) URL.revokeObjectURL(logo);
    },
    [logo],
  );
  const rules = launchRules(draft, zh);
  const c: Curve = {
    sale: decimal(draft.saleAmount),
    fixed: decimal(rules.sealedSupply),
    floor: decimal(draft.fairPrice),
    end: decimal(rules.endPrice),
    cap: decimal(rules.maxPerParticipant),
  };
  const dates = zh
    ? ["10 分钟 / 5 分钟", "1 小时 / 15 分钟", "24 小时 / 2 小时"]
    : ["10 min / 5 min", "1 hr / 15 min", "24 hr / 2 hr"];
  const label = draft.symbol || "TOKEN";
  let links: string[] = [],
    problem = rules.error;
  try {
    links = [
      projectLinkInput(draft.website, ""),
      projectLinkInput(draft.twitter, "x.com/"),
      projectLinkInput(draft.telegram, "t.me/"),
    ].filter(Boolean);
  } catch {
    problem = l(
      "Check the website and social handles.",
      "请检查官网及社交账号。",
    );
  }
  if (!draft.name.trim() || !draft.symbol)
    problem = l("Name and symbol required.", "请填写名称和代号。");
  const input = (
    key: Exclude<keyof typeof initial, "gated" | "window">,
    title: string,
    placeholder = "",
    digits = false,
  ) => (
    <label>
      {title}
      <input
        autoComplete="off"
        maxLength={
          digits ? 21 : key === "symbol" ? 10 : key === "name" ? 40 : 160
        }
        inputMode={digits ? "decimal" : "text"}
        placeholder={placeholder}
        value={draft[key]}
        onChange={(e) =>
          edit({
            ...draft,
            [key]:
              key === "symbol"
                ? e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "")
                : e.target.value,
          })
        }
      />
    </label>
  );
  const phase = book?.phase;
  const o = book?.order;
  const step = !book
    ? 0
    : phase === "graduated"
      ? 4
      : phase === "trading"
        ? 3
        : phase === "commit" || phase === "sealed"
          ? 1
          : 2;
  const amount = decimal(budget),
    minimum = decimal(min);
  const deposit = tiers.find((t) => t >= amount);
  const est = phase === "commit" ? buy(c, 0n, amount, true) : null;
  const canCommit =
    !!est &&
    !!deposit &&
    minimum > 0n &&
    minimum <= est.tokens &&
    book?.eligible;
  function move() {
    window.scrollTo({ top: 0, behavior: "instant" });
  }
  function act(action: Action) {
    if (!book) return;
    try {
      const after = next(c, book, action);
      save(after);
      error(false);
      if (after.phase === "settled" || after.phase === "trading")
        showPublic(false);
      if (after.phase !== book.phase) move();
    } catch {
      error(true);
    }
  }
  const sizeWei = decimal(size);
  const purchase =
    phase === "trading" ? buy(c, book!.sold, sizeWei, false) : null;
  const sale =
    book &&
    phase === "trading" &&
    sell &&
    sizeWei > 0n &&
    sizeWei <= book.holding
      ? quote(c, book.sold - sizeWei, book.sold, false)
      : 0n;
  const canTrade = sell
    ? sale > 0n
    : !!purchase && purchase.paid <= (book?.balance || 0n);
  const fill = book?.fills.find((x): x is Fill => x.kind === "reveal");
  const feeLost = o ? (o.bucket * 200n) / 10000n : 0n;
  const steps = zh
    ? ["发币", "认购", "揭晓", "交易", "毕业"]
    : ["Create", "Seal", "Reveal", "Trade", "Pool"];
  const button = (
    title: string,
    action: Action,
    disabled = false,
    secondary = false,
  ) => (
    <button
      className={(secondary ? "gray" : "primary") + " wide"}
      disabled={disabled}
      onClick={() => act(action)}
    >
      {title}
    </button>
  );
  const access = draft.gated
    ? l("ZK allowlist · simulated", "ZK 白名单 · 模拟")
    : l("Public", "公开");
  const summary = (
    <>
      <div className="asset">
        <Avatar
          token={{ symbol: label, metadata: { image: logo } }}
          size={50}
          chain
        />
        <div className="resize">
          <h2 className="cut">{draft.name || label}</h2>
          <small>
            {label} · {access}
          </small>
        </div>
      </div>
      {book && step <= 2 && (
        <KV label={l("Order / reveal window", "认购 / 揭晓时长")}>
          {dates[draft.window]}
        </KV>
      )}
      {draft.desc && <p>{draft.desc}</p>}
      {links.map((url, i) => (
        <small key={i}>{url}</small>
      ))}
    </>
  );
  return (
    <div className="exercise stack">
      <div className="between">
        <a href="#" className="btn gray">
          <Icon name="arrow-left" />
          {l("Markets", "市场")}
        </a>
        <span className="pill">
          <Icon name="layers" />
          {l("Simulation", "模拟演练")}
        </span>
        <button className="gray" onClick={() => askReset(!reset)}>
          {l("Reset", "重置")}
        </button>
      </div>
      {reset && (
        <div className="notice between">
          <span>{l("Discard this run?", "清除此轮演练？")}</span>
          <button
            className="primary"
            onClick={() => {
              edit(initial);
              save(null);
              changeBudget("0.037");
              changeMin("35000");
              changeSize("0.05");
              setSell(false);
              confirm(false);
              askReset(false);
              setLogo("");
              fileError(false);
              showPublic(false);
              error(false);
            }}
          >
            {l("Start over", "重新开始")}
          </button>
        </div>
      )}
      <div className="lab-steps">
        {steps.map((name, i) => (
          <span
            key={i}
            aria-current={i === step ? "step" : undefined}
            className={i < step ? "done" : ""}
          >
            <b>{i < step ? "✓" : i + 1}</b>
            {name}
          </span>
        ))}
      </div>
      <small>
        {l(
          "Browser simulation · Fictional balances, simulated eligibility and manual clock. No uploads or signing. Refresh clears the run.",
          "浏览器模拟 · 虚拟余额、模拟资格、手动推进时间。不上传资料，不请求签名。刷新会清空演练。",
        )}
      </small>
      <div className="grid">
        <div className="stack">
          {!book && !review && (
            <>
              <section className="panel stack">
                <div className="between">
                  <h2>{l("Create a token", "创建代币")}</h2>
                  <span className="pill">
                    <Icon name="bnb" />
                    BNB Chain
                  </span>
                </div>
                <div className="lab-project">
                  <label className="lab-logo">
                    <Avatar
                      token={{ symbol: label, metadata: { image: logo } }}
                      size={52}
                    />
                    <small>{l("Logo", "图标")} ↑</small>
                    <input
                      hidden
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        if (
                          !/^image\/(png|jpeg|webp)$/.test(file.type) ||
                          file.size > 2097152
                        ) {
                          fileError(true);
                          return;
                        }
                        fileError(false);
                        setLogo(URL.createObjectURL(file));
                      }}
                    />
                  </label>
                  {input("name", l("Token name", "代币名称"))}
                  {input("symbol", l("Symbol", "代号"))}
                </div>
                {badFile && (
                  <small role="alert">PNG · JPEG · WebP ≤ 2 MB</small>
                )}
                <label>
                  {l("Description", "项目简介")}
                  <textarea
                    rows={2}
                    maxLength={240}
                    value={draft.desc}
                    placeholder={l("What is this token for?", "介绍你的项目")}
                    onChange={(e) => edit({ ...draft, desc: e.target.value })}
                  />
                </label>
                <div className="lab-links">
                  {input("website", l("Website", "官网"), "example.org")}
                  {input("twitter", "X", "@project")}
                  {input("telegram", "Telegram", "@channel")}
                </div>
              </section>
              <section className="panel stack">
                <h3>{l("Launch rules", "发行规则")}</h3>
                <div className="lab-choice">
                  {[false, true].map((g) => (
                    <button
                      key={String(g)}
                      aria-pressed={draft.gated === g}
                      onClick={() => edit({ ...draft, gated: g })}
                    >
                      <Icon name={g ? "shield-check" : "globe"} />
                      {g ? l("ZK allowlist", "ZK 白名单") : l("Public", "公开")}
                    </button>
                  ))}
                </div>
                <small>
                  {draft.gated
                    ? l(
                        "The exercise simulates an eligible identity. In the app, a membership proof is required to reveal.",
                        "演练使用模拟成员。完整应用在揭晓时验证成员证明。",
                      )
                    : l(
                        "Any wallet can join. The limit applies to each paying wallet.",
                        "任何钱包均可参与。按付款钱包累计限额。",
                      )}
                </small>
                <div className="lab-fields">
                  <label>
                    {l("Order / reveal window", "认购 / 揭晓时长")}
                    <select
                      value={draft.window}
                      onChange={(e) =>
                        edit({ ...draft, window: +e.target.value })
                      }
                    >
                      {dates.map((t, i) => (
                        <option key={i} value={i}>
                          {t}
                        </option>
                      ))}
                    </select>
                  </label>
                  {input(
                    "raiseAmount",
                    l("Graduation target · BNB", "毕业目标 · BNB"),
                    "",
                    true,
                  )}
                  {input(
                    "sealedPct",
                    l("Fixed share of sale · %", "固定价占公售比例 · %"),
                    "",
                    true,
                  )}
                  {input(
                    "maxPerUserPct",
                    l("Cap as % of fixed supply", "个人上限占固定价额度 · %"),
                    "",
                    true,
                  )}
                </div>
                <small>
                  {l(
                    "This exercise uses 1M tokens, 800K for sale and a 0.000001 BNB floor. Edit all three in the local app.",
                    "演练总量为 100 万枚，公售 80 万枚，起价 0.000001 BNB。完整应用可调整这三项。",
                  )}
                </small>
              </section>
            </>
          )}
          {review && !book && (
            <section className="panel stack">
              <h2>{l("Review launch", "核对发射")}</h2>
              {summary}
              <KV label={l("Order / reveal", "认购 / 揭晓")}>
                {dates[draft.window]}
              </KV>
              <KV label={l("Graduation target", "毕业目标")}>
                <Bnb>{draft.raiseAmount}</Bnb>
              </KV>
              <KV label={l("Creator pre-buy", "创建者预购")}>0 BNB</KV>
              <p className="notice">
                {l(
                  "Orders fill in reveal order. The price rises after the fixed tranche. This example uses a 0.5% curve fee, 0.2% pool fee, 2% timeout fee and no gas.",
                  "按揭晓顺序成交。固定额度用完后价格上涨。演练按 0.5% 曲线交易费、0.2% 池内交易费和 2% 逾期费计算，忽略网络费。",
                )}
              </p>
              <div className="between">
                <button className="gray" onClick={() => confirm(false)}>
                  {l("Edit", "修改")}
                </button>
                <button
                  className="primary"
                  disabled={!!problem}
                  onClick={() => {
                    save(launch(draft.gated));
                    move();
                  }}
                >
                  {l("Simulate launch", "模拟发射")}
                </button>
              </div>
            </section>
          )}
          {book && (
            <section className="panel stack">
              {summary}
              {phase === "commit" && (
                <>
                  <h3>{l("Seal a budget", "密封认购")}</h3>
                  {!book.eligible && (
                    <div className="stack notice">
                      <span>
                        {l(
                          "Only an eligible member can reveal. This step simulates membership.",
                          "只有符合资格的成员可揭晓。本步骤模拟白名单资格。",
                        )}
                      </span>
                      {button(l("Use sample member", "使用模拟成员"), {
                        kind: "admit",
                      })}
                    </div>
                  )}
                  <div className="lab-fields">
                    <label>
                      {l("Budget · test BNB", "预算 · 测试 BNB")}
                      <input
                        inputMode="decimal"
                        value={budget}
                        onChange={(e) => changeBudget(e.target.value)}
                      />
                    </label>
                    <label>
                      {l("Minimum tokens", "最低获得量")}
                      <input
                        inputMode="decimal"
                        value={min}
                        onChange={(e) => changeMin(e.target.value)}
                      />
                    </label>
                  </div>
                  <KV label={l("Visible deposit", "公开押金")}>
                    {amount && deposit ? coin(deposit) : "—"}
                  </KV>
                  <KV
                    label={l(
                      "Estimated tokens · 0.5% fee",
                      "预计获得 · 含 0.5% 手续费",
                    )}
                  >
                    {est ? qty(est.tokens) + " " + label : "—"}
                  </KV>
                  {(!est ||
                    !deposit ||
                    minimum <= 0n ||
                    minimum > est.tokens) && (
                    <p role="status">
                      {l(
                        "Use up to 2 BNB and set a positive minimum within the estimated fill.",
                        "最多使用 2 BNB，最低获得量需大于零且不高于预计成交量。",
                      )}
                    </p>
                  )}
                  <button
                    className="wide primary"
                    disabled={!canCommit}
                    onClick={() =>
                      act({
                        kind: "seal",
                        order: seal(book.token, amount, minimum),
                      })
                    }
                  >
                    {l("Seal order", "提交密封订单")}
                  </button>
                </>
              )}
              {o && step < 3 && (
                <>
                  <h3>
                    {
                      (
                        {
                          sealed: l("Order sealed", "认购已密封"),
                          reveal: l("Reveal window", "揭晓窗口"),
                          settled: l("Order filled", "揭晓成交"),
                          expired: l("Missed reveal", "已错过揭晓"),
                          refunded: l("Refund received", "退款已到账"),
                        } as Record<string, string>
                      )[book.phase]
                    }
                  </h3>
                  {phase !== "settled" && (
                    <div className="lab-choice">
                      <button
                        aria-pressed={!publicOnly}
                        onClick={() => showPublic(false)}
                      >
                        {l("Your receipt", "本人凭证")}
                      </button>
                      <button
                        aria-pressed={publicOnly}
                        onClick={() => showPublic(true)}
                      >
                        {l("Public view", "公开视角")}
                      </button>
                    </div>
                  )}
                  <KV
                    label={l("Project address · simulated", "项目地址 · 模拟")}
                  >
                    <Copy value={book.token} />
                  </KV>
                  <KV label={l("Commitment", "承诺哈希")}>
                    <Copy value={o.commitment} />
                  </KV>
                  <KV label={l("Deposit", "押金")}>{coin(o.bucket)}</KV>
                  {!publicOnly && (
                    <>
                      <KV label={l("Budget", "预算")}>{coin(o.budget)}</KV>
                      <KV label={l("Minimum", "最低获得量")}>
                        {qty(o.minimum)} {label}
                      </KV>
                      <KV label={l("Recipient", "接收地址")}>
                        <Copy value={o.recipient} />
                      </KV>
                    </>
                  )}
                  {publicOnly &&
                    phase !== "refunded" &&
                    phase !== "expired" && (
                      <p className="notice">
                        {l(
                          "The payer, time, deposit tier and commitment are visible. The budget and recipient stay hidden until reveal.",
                          "付款人、时间、押金档位与承诺哈希公开。揭晓前不显示预算与接收地址。",
                        )}
                      </p>
                    )}
                  {phase === "sealed" &&
                    button(l("Advance to reveal", "推进到揭晓期"), {
                      kind: "advance",
                    })}
                  {phase === "reveal" && (
                    <>
                      {button(l("Verify and reveal", "核对并揭晓"), {
                        kind: "reveal",
                      })}
                      {button(
                        l("Skip to expiry", "跳过揭晓，体验逾期"),
                        { kind: "expire" },
                        false,
                        true,
                      )}
                    </>
                  )}
                  {phase === "settled" && fill && (
                    <>
                      <KV label={l("Trading fee", "交易费")}>
                        {coin(fill.fee)}
                      </KV>
                      <KV label={l("Spent including fee", "实际支出（含费）")}>
                        {coin(fill.paid)}
                      </KV>
                      <KV label={l("Tokens received", "实际获得")}>
                        {f(fill.tokens)} {label}
                      </KV>
                      <KV label={l("Change returned", "已退找零")}>
                        {coin(o.bucket - fill.paid)}
                      </KV>
                      <p className="notice">
                        {l(
                          "Commitment matched. The budget and recipient are now public. Trading opens after the reveal window.",
                          "承诺核对通过。预算和接收地址现已公开。揭晓期结束后开放交易。",
                        )}
                      </p>
                    </>
                  )}
                  {(phase === "expired" || phase === "refunded") && (
                    <>
                      <p className="notice">
                        {l(
                          "No reveal was published. The refund does not disclose the budget or recipient.",
                          "这笔订单未揭晓，退款不会公开预算和接收地址。",
                        )}
                      </p>
                      <KV label={l("Timeout fee · 2%", "逾期扣费 · 2%")}>
                        {coin(feeLost)}
                      </KV>
                      <KV label={l("Refund", "退回押金")}>
                        {coin(o.bucket - feeLost)}
                      </KV>
                      {phase === "expired" &&
                        button(l("Claim refund", "领取退款"), {
                          kind: "refund",
                        })}
                    </>
                  )}
                  {(phase === "settled" || phase === "refunded") &&
                    button(l("Open curve trading", "进入曲线交易"), {
                      kind: "open",
                    })}
                </>
              )}
              {phase === "trading" && (
                <>
                  <div className="between">
                    <h3>{l("Curve trading", "曲线交易")}</h3>
                    <small>{l("Fee", "交易费")} 0.5%</small>
                  </div>
                  <div className="lab-choice">
                    {[false, true].map((v) => (
                      <button
                        key={String(v)}
                        aria-pressed={sell === v}
                        onClick={() => {
                          setSell(v);
                          changeSize(v ? f(book.holding) : "0.05");
                        }}
                      >
                        {v ? l("Sell", "卖出") : l("Buy", "买入")}
                      </button>
                    ))}
                  </div>
                  <label>
                    {sell
                      ? l("Tokens to sell", "卖出数量")
                      : l("Budget · test BNB", "预算 · 测试 BNB")}
                    <input
                      inputMode="decimal"
                      value={size}
                      onChange={(e) => changeSize(e.target.value)}
                    />
                  </label>
                  <KV label={l("You receive", "预计获得")}>
                    {sell
                      ? coin(sale - fee(sale))
                      : purchase
                        ? qty(purchase.tokens) + " " + label
                        : "—"}
                  </KV>
                  {!canTrade && (
                    <small role="status">
                      {l(
                        "Check balance, size and the 100-token minimum buy.",
                        "请检查余额、数量及最低买入量 100 枚。",
                      )}
                    </small>
                  )}
                  {sell
                    ? button(
                        l("Simulate sale", "模拟卖出"),
                        { kind: "sell", tokens: sizeWei },
                        !canTrade,
                      )
                    : button(
                        l("Simulate buy", "模拟买入"),
                        { kind: "buy", budget: sizeWei },
                        !canTrade,
                      )}
                  {button(
                    l(
                      "Simulate others buying the remaining supply",
                      "模拟其他人买完剩余额度",
                    ),
                    { kind: "community" },
                    false,
                    true,
                  )}
                </>
              )}
              {phase === "graduated" && book.pool && (
                <PracticePool book={book} label={label} zh={zh} act={act} />
              )}
              {fail && (
                <p role="alert">
                  {l(
                    "Action could not be verified. Check the current step.",
                    "操作核验失败，请检查当前步骤。",
                  )}
                </p>
              )}
            </section>
          )}
          {book && step >= 3 && (
            <section className="panel stack">
              <h3>{l("Simulated fills", "模拟成交")}</h3>
              {!book.fills.length && (
                <small>{l("No fills yet", "暂无成交")}</small>
              )}
              {book.fills.map((x, i) => (
                <KV
                  key={i}
                  label={
                    {
                      poolBuy: l("Pool buy", "池内买入"),
                      poolSell: l("Pool sale", "池内卖出"),
                      community: l("Other buyers", "其他买家"),
                      buy: l("Buy", "买入"),
                      sell: l("Sell", "卖出"),
                      reveal: l("Reveal", "揭晓"),
                    }[x.kind]
                  }
                >
                  {qty(x.tokens)} {label} · {coin(x.paid)}
                </KV>
              ))}
            </section>
          )}
        </div>
        <aside className="stack">
          {book && (
            <section className="panel stack">
              <h3>{l("Practice wallet", "模拟钱包")}</h3>
              <KV label={l("Available", "可用余额")}>{coin(book.balance)}</KV>
              <KV label={l("Holdings", "持仓")}>
                {qty(book.holding)} {label}
              </KV>
              <KV
                label={
                  book.pool
                    ? l("Raised on curve", "曲线募集")
                    : l("Raised", "已募集")
                }
              >
                {coin(book.raised)}
              </KV>
              <KV label={l("Sold", "售出比例")}>
                {((100 * Number(book.sold)) / Number(c.sale)).toFixed(2)}%
              </KV>
              <Bar value={(100 * Number(book.sold)) / Number(c.sale)} />
            </section>
          )}
          <section className="panel stack">
            {!book && !review && summary}
            {book?.pool ? (
              <>
                <h3>{l("Pool reserves", "池内储备")}</h3>
                <KV label={l("Tokens", "代币")}>
                  {qty(book.pool.tokens)} {label}
                </KV>
                <KV label="BNB">{coin(book.pool.bnb)}</KV>
                <KV label={l("Initial pool price", "池内起价")}>
                  {coin(poolPrice(book.raised, initialLiquidity))}
                </KV>
                <details>
                  <summary>{l("Exact reserves", "查看精确储备")}</summary>
                  <p>
                    {f(book.pool.tokens)} {label}
                  </p>
                  <p>{f(book.pool.bnb)} BNB</p>
                </details>
              </>
            ) : problem ? (
              <p className="notice" role="status">
                {problem}
              </p>
            ) : (
              <>
                <CurvePlot c={c} sold={book?.sold || 0n} zh={zh} />
                <Allocation
                  supply={1000000}
                  sale={800000}
                  fixed={+rules.sealedSupply}
                  zh={zh}
                />
                <KV label={l("Participant cap", "个人上限")}>
                  {qty(c.cap)} {label}
                </KV>
              </>
            )}
            {!book && !review && (
              <button
                className="primary wide"
                disabled={!!problem || badFile}
                onClick={() => {
                  confirm(true);
                  move();
                }}
              >
                {l("Review launch", "核对发射")}
              </button>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
