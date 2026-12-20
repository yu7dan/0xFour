import React, { useEffect, useId, useRef } from "react";
import icons from "@/lib/icons.json";
import {
  TokenItem,
  fmtPrice,
  fmtCompactNum,
  fmtCountdown,
  shortAddr,
} from "@/lib/api";
export function Icon({
  name,
  size = 16,
}: {
  name: keyof typeof icons;
  size?: number;
}) {
  const id = useId().replace(/[^a-z0-9]/gi, "") + "-";
  // Only local, bundled SVGs enter this path.
  const svg = icons[name].replace(/(id="|url\(#|href="#)/g, "$1" + id);
  return (
    <span
      className={"icon i-" + name}
      style={{ width: size, height: size }}
      aria-hidden
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
export function Bnb({ children }: { children?: React.ReactNode }) {
  return (
    <span className="inline">
      <Icon name="bnb" size={16} />
      {children} BNB
    </span>
  );
}
export function Avatar({
  token,
  size = 38,
  chain = false,
}: {
  token: Pick<TokenItem, "symbol" | "metadata">;
  size?: number;
  chain?: boolean;
}) {
  const i = ({ OBSD: 0, SHDW: 3, VEIL: 15, ORBT: 1 } as Record<string, number>)[
      token.symbol
    ],
    src = token.metadata?.image;
  return (
    <span
      className="avatar"
      style={{
        width: size,
        height: size,
        ...(!src && i != null
          ? {
              backgroundImage: "url(/examples.png)",
              backgroundSize: "408% 408%",
              backgroundPosition:
                ((i % 4) * 100) / 3 +
                "% " +
                (Math.floor(i / 4) * 100) / 3 +
                "%",
            }
          : {}),
      }}
    >
      {src ? (
        <img
          className="avatarImg"
          src={src}
          alt=""
          referrerPolicy="no-referrer"
        />
      ) : i == null ? (
        token.symbol.slice(0, 2)
      ) : null}
      {chain && <Icon name="bnb" size={size > 40 ? 16 : 13} />}
    </span>
  );
}
export function Coin({ token }: { token: TokenItem }) {
  return (
    <span className="asset">
      <Avatar token={token} chain />
      <span className="resize">
        <b className="cut">{token.symbol}</b>
        <small className="cut">{token.name}</small>
      </span>
    </span>
  );
}
export function KV({
  label,
  children,
}: {
  label: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="kv">
      <span>{label}</span>
      <b>{children}</b>
    </div>
  );
}
export function Stat({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="stat">
      <small>{label}</small>
      <b>{children}</b>
    </div>
  );
}
export function Copy({ value }: { value: string }) {
  const [copied, set] = React.useState(false);
  return (
    <button
      className="gray mini"
      title={value}
      onClick={async (e) => {
        e.stopPropagation();
        await navigator.clipboard.writeText(value);
        set(true);
        setTimeout(() => set(false), 1500);
      }}
    >
      {shortAddr(value)} <Icon name={copied ? "check" : "copy"} size={13} />
    </button>
  );
}
export function Dialog({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dlg = ref.current!;
    dlg.showModal();
    return () => dlg.close();
  }, []);
  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <div>
        <div className="between">
          <h2>{title}</h2>
          <button aria-label="Close" className="ico" onClick={close}>
            <Icon name="x" />
          </button>
        </div>
        <div className="section">{children}</div>
      </div>
    </dialog>
  );
}
export const group = (a: TokenItem) =>
  Math.max(0, (a.privacy?.lifecyclePhase ?? 2) - 1);
export const progress = (a: TokenItem) =>
  Math.min(100, (+a.totalRaised / +a.raiseAmount) * 100);
export function deadline(a: TokenItem) {
  return a.privacy?.lifecyclePhase === 1
    ? a.privacy.revealEnd
    : a.privacy?.commitEnd || 0;
}
export function stage(n: number, zh: boolean) {
  return (
    zh ? ["密封认购", "交易中", "已毕业"] : ["Sealed", "Trading", "Graduated"]
  )[n];
}
export function price(a: TokenItem) {
  return group(a) === 2
    ? a.poolPrice
    : group(a) === 1
      ? +a.lastPrice
      : +a.initialPrice;
}
export function Change({ value }: { value?: number | null }) {
  return value == null ? (
    "—"
  ) : (
    <span className={value >= 0 ? "up" : "down"}>
      {value > 0 ? "+" : ""}
      {Number(value).toFixed(2)}%
    </span>
  );
}
export function Badge({ token, zh }: { token: TokenItem; zh: boolean }) {
  const n = group(token);
  return (
    <span className={"pill " + ["sealed", "live", ""][n]}>
      {n === 1 ? (
        <i className="dot" />
      ) : (
        <Icon name={n ? "pcs" : "lock-keyhole"} size={14} />
      )}
      {stage(n, zh)}
    </span>
  );
}
export function Bar({ value }: { value: number }) {
  return (
    <div className="bar">
      <i style={{ width: value + "%" }} />
    </div>
  );
}
export function pct(n: number) {
  return +n.toFixed(2) + "%";
}
export function Countdown({
  token,
  ts,
  zh,
}: {
  token: TokenItem;
  ts: number;
  zh: boolean;
}) {
  return (
    <>
      <span className="violet">{fmtCountdown(deadline(token), ts)}</span>
      <br />
      <small>
        {token.privacy?.lifecyclePhase === 1
          ? zh
            ? "揭晓截止"
            : "Reveal closes"
          : zh
            ? "认购截止"
            : "Orders close"}
      </small>
    </>
  );
}
export function Allocation({
  supply,
  sale,
  fixed,
  zh,
}: {
  supply: number;
  sale: number;
  fixed: number;
  zh: boolean;
}) {
  const lines = [fixed, sale - fixed, supply - sale],
    colors = ["#7259ed", "#22b797", "#f3b442"];
  if (!(supply > sale && sale > fixed && fixed > 0)) return null;
  return (
    <>
      <KV label={zh ? "发行总量" : "Total supply"}>{fmtCompactNum(supply)}</KV>
      <div className="allocation">
        {lines.map((n, i) => (
          <span
            key={i}
            style={{ background: colors[i], width: (n / supply) * 100 + "%" }}
          />
        ))}
      </div>
      {lines.map((n, i) => (
        <KV
          key={i}
          label={
            <>
              <i className="dot" style={{ color: colors[i] }} />{" "}
              {
                (zh
                  ? ["固定价认购", "递增曲线", "组池预留"]
                  : ["Fixed price", "Rising curve", "Pool reserve"])[i]
              }
            </>
          }
        >
          {fmtCompactNum(n)} · {pct((n / supply) * 100)}
        </KV>
      ))}
    </>
  );
}
export function Spark({ prices }: { prices?: number[] }) {
  const v = prices?.slice(-60).map(Number).filter(Number.isFinite) ?? [];
  if (v.length < 2) return null;
  const low = Math.min(...v),
    range = Math.max(...v) - low;
  return (
    <svg
      viewBox="0 0 120 40"
      className={"spark " + (v[v.length - 1] >= v[0] ? "up" : "down")}
    >
      <polyline
        points={v
          .map(
            (p, i) =>
              (i * 120) / (v.length - 1) +
              "," +
              (range ? 37 - ((p - low) * 33) / range : 20),
          )
          .join(" ")}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
      />
    </svg>
  );
}
