import React, { useEffect, useId, useRef, useState } from "react";
import icons from "../lib/icons.json";
import { fmtCountdown, shortAddr, type TokenItem } from "../lib/marketApi.js";
import { CopyImpact } from "./ControlMotion.js";

export type IconName = keyof typeof icons;

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  const id = useId().replace(/[^a-z0-9]/gi, "") + "-";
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
  const [broken, setBroken] = useState(false);
  const src = token.metadata?.image;
  useEffect(() => setBroken(false), [src]);
  return (
    <span className="avatar" style={{ width: size, height: size }}>
      {src && !broken ? (
        <img
          className="avatarImg"
          src={src}
          alt={token.symbol}
          referrerPolicy="no-referrer"
          onError={() => setBroken(true)}
        />
      ) : (
        (token.symbol || "0x").slice(0, 2).toUpperCase()
      )}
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

export function KV({ label, children }: { label: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="kv">
      <span>{label}</span>
      <b>{children}</b>
    </div>
  );
}

export function Stat({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="stat">
      <small>{label}</small>
      <b>{children}</b>
    </div>
  );
}

export function Copy({ value, iconOnly = false, label = "复制地址", onCopied }: {
  value: string;
  iconOnly?: boolean;
  label?: string;
  onCopied?: () => void;
}) {
  const [copied, setCopied] = useState(0);
  const sequence = useRef(0);
  useEffect(() => {
    setCopied(0);
    return () => { sequence.current++; };
  }, [value]);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(0), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <button
      type="button"
      className={iconOnly ? "cat-copy" : "gray mini cat-copy"}
      aria-label={copied ? "已复制" : iconOnly ? label : `${label} ${shortAddr(value)}`}
      title={value}
      onClick={async (e) => {
        e.stopPropagation();
        const attempt = ++sequence.current;
        try {
          await navigator.clipboard.writeText(value);
        } catch {
          if (attempt === sequence.current) {
            setCopied(0);
            window.prompt("请手动复制地址", value);
          }
          return;
        }
        if (attempt !== sequence.current) return;
        setCopied(attempt);
        onCopied?.();
      }}
    >
      {!iconOnly && shortAddr(value)}
      <span key={copied} className={copied ? "cat-copy-mark is-copied" : "cat-copy-mark"}>
        <Icon name={copied ? "check" : "copy"} size={iconOnly ? 16 : 13} />
        {!!copied && <CopyImpact />}
      </span>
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
    const dlg = ref.current;
    if (dlg && !dlg.open) dlg.showModal();
    return () => {
      if (dlg?.open) dlg.close();
    };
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
          <button type="button" aria-label="Close" className="ico" onClick={close}>
            <Icon name="x" />
          </button>
        </div>
        <div className="section">{children}</div>
      </div>
    </dialog>
  );
}

export function Bar({ value }: { value: number }) {
  return (
    <div className="bar">
      <i style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
    </div>
  );
}

export function Spark({ prices }: { prices?: number[] }) {
  if (!prices || prices.length < 2) {
    return (
      <svg className="spark" viewBox="0 0 96 36" aria-hidden>
        <line x1="4" y1="22" x2="92" y2="22" stroke="var(--line)" strokeWidth="2" strokeDasharray="3 4" />
      </svg>
    );
  }
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  const span = max - min || 1;
  const pts = prices
    .map((p, idx) => {
      const x = (idx / (prices.length - 1)) * 92 + 2;
      const y = 32 - ((p - min) / span) * 26;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  const up = prices[prices.length - 1]! >= prices[0]!;
  return (
    <svg className="spark" viewBox="0 0 96 36" aria-hidden>
      <polyline fill="none" stroke={up ? "var(--good)" : "var(--bad)"} strokeWidth="2.2" points={pts} />
    </svg>
  );
}

/**
 * V3 Launch lifecycle groups:
 * 0 = Private Launch (Open / Upcoming / Full / AwaitingSettlement / Settling)
 * 1 = Trading (Settled on OpenFour bonding curve)
 * 2 = Graduated (Migrated to PancakeSwap V2)
 * 3 = Cancelled (< 3 participants, refund only)
 */
export function group(a: TokenItem): 0 | 1 | 2 | 3 {
  if (a.launch.status === "Cancelled") return 3;
  if (a.graduated || a.vaultPhase === "Migrated") return 2;
  if (a.launch.status === "Settled") return 1;
  return 0;
}

export function stage(n: number, zh: boolean): string {
  return (
    zh
      ? ["隐私发射", "内盘交易", "已毕业", "已取消"]
      : ["Private Launch", "Trading", "Graduated", "Cancelled"]
  )[n] ?? "";
}

export function progress(a: TokenItem): number {
  const g = group(a);
  if (g === 2) return 100;
  if (g === 3) return 0;
  if (g === 1) {
    const raise = Number(a.raiseAmount);
    const raised = Number(a.totalRaised);
    return raise > 0 ? Math.min(100, (raised / raise) * 100) : 0;
  }
  const minP = Math.max(a.launch.minParticipants || 3, 1);
  return Math.min(100, (a.launch.participantCount / minP) * 100);
}

export function pct(v: number): string {
  return `${Math.round(Math.max(0, Math.min(100, v)))}%`;
}

export function deadline(a: TokenItem): number {
  return a.launch.endTime || 0;
}

export function price(a: TokenItem): number | null {
  const g = group(a);
  if (g === 2) return a.poolPrice ?? (Number(a.lastPrice) > 0 ? Number(a.lastPrice) : null);
  if (g === 1) return Number(a.lastPrice) > 0 ? Number(a.lastPrice) : Number(a.initialPrice) || null;
  return null; // During V3 Private Launch, price is uniform-determined at settlement (never fake fixed price!)
}

export function Change({ value }: { value?: number | null }) {
  return value == null ? (
    <span>—</span>
  ) : (
    <span className={value >= 0 ? "up" : "down"}>
      {value > 0 ? "+" : ""}
      {Number(value).toFixed(2)}%
    </span>
  );
}

export function Badge({ token, zh }: { token: TokenItem; zh: boolean }) {
  const g = group(token);
  if (g === 3) {
    return (
      <span className="pill amber">
        <Icon name="x" size={12} />
        {zh ? "已取消 · 退款" : "Cancelled"}
      </span>
    );
  }
  if (g === 2) {
    return (
      <span className="pill live">
        <Icon name="pcs" size={14} />
        {zh ? "已毕业 PCS" : "Graduated"}
      </span>
    );
  }
  if (g === 1) {
    return (
      <span className="pill live">
        <i className="dot" />
        {zh ? "交易中 · 可领币" : "Trading · Claim"}
      </span>
    );
  }
  const st = token.launch.status;
  return (
    <span className="pill sealed">
      <Icon name="lock-keyhole" size={13} />
      {st === "AwaitingSettlement" || st === "Settling"
        ? zh
          ? "待结算"
          : "Settling"
        : st === "Full"
          ? zh
            ? "已满额"
            : "Full"
          : zh
            ? "隐私认购中"
            : "Open Launch"}
    </span>
  );
}

export function Countdown({ token, ts, zh }: { token: TokenItem; ts: number; zh: boolean }) {
  const left = (token.launch.endTime || 0) - ts;
  if (token.launch.status === "AwaitingSettlement" || token.launch.status === "Settling") {
    return <span>{zh ? "待自动结算" : "Settling"}</span>;
  }
  return <span>{fmtCountdown(left, zh)}</span>;
}
