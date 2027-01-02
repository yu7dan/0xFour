import {
  createElement,
  useEffect,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from "react";
import { Icon } from "../components/UI";
import type { Listing } from "../lib/spot";
import { short } from "../components/SpotShared";
import { clearRecent, rememberSearch, useRecent } from "../lib/recent";
import { getAddress, isAddress, type Address } from "viem";

declare global {
  interface Window {
    SakugaFX: {
      setMotion(value: string): void;
      starNova(x: number, y: number, options: { r: number }): void;
      liquidBurst(x: number, y: number, options: { halfW: number }): void;
      placeCanvas(parent: HTMLElement): void;
    };
  }
}
export function Action({
  children,
  onClick,
}: {
  children: ReactNode;
  onClick: () => void;
}) {
  return createElement("sakuga-button", { onClick }, children);
}
export function Theme({
  dark,
  switchTo,
}: {
  dark: boolean;
  switchTo: (v: boolean) => void;
}) {
  return (
    <div className="theme">
      <Icon name={dark ? "moon" : "sun"} size={18} />
      {createElement("sakuga-toggle", {
        label: "深色主题",
        checked: dark,
        onchange: (e: Event) =>
          switchTo((e.target as HTMLInputElement).checked),
      })}
    </div>
  );
}
export function Tabs({
  names,
  select,
}: {
  names: string[];
  select: (i: number) => void;
}) {
  return createElement("sakuga-segmented", {
    options: names.join(","),
    onchange: (e: CustomEvent) => select(e.detail.index),
  });
}
export function Meter({ pct }: { pct: number }) {
  return createElement("sakuga-progress", {
    compact: "",
    label: "毕业进度",
    value: pct / 100,
  });
}
export function Panel({
  title,
  children,
  close,
  wide = false,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    window.SakugaFX.placeCanvas(dialog);
    return () => {
      window.SakugaFX.placeCanvas(document.body);
      dialog.close();
    };
  }, []);
  return (
    <dialog
      className={wide ? "wide-panel" : undefined}
      ref={ref}
      aria-label={title}
      onCancel={close}
      onKeyDown={(event) => {
        // A search field otherwise consumes Escape to clear its text first.
        if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing) return;
        event.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <section className="sheet">
        <header>
          <h2>{title}</h2>
          <button aria-label="关闭" onClick={close}>
            <Icon name="x" size={20} />
          </button>
        </header>
        {children}
      </section>
    </dialog>
  );
}
interface Palette extends HTMLElement {
  items: { id: string; label: string; activeText: string }[];
  direct?: (raw: string) => Palette["items"][number] | undefined;
  inp: HTMLInputElement;
  cutIn(): void;
}
export function Finder({
  rows,
  pick, demo,
}: {
  rows: Listing[];
  pick: (address: Address) => void;
  demo: boolean;
}) {
  const command = useRef<Palette>(null);
  const recent = useRecent();
  useEffect(() => {
    const el = command.current!;
    el.direct = demo ? undefined : (raw) => isAddress(raw) ? {
      id: getAddress(raw), label: `按合约地址查询 · ${short(raw)}（未收录）`, activeText: "查询合约",
    } : undefined;
    el.items = rows.map((row) => ({
      id: row.address,
      label: `${row.symbol} · ${row.name}   ${short(row.address)}`,
      activeText: row.symbol,
    }));
    el.inp.dispatchEvent(new Event("input"));
  }, [rows, demo]);
  useEffect(() => command.current!.cutIn(), []);
  return (
    <>
      {createElement("sakuga-command", {
        ref: command,
        onexecute: (e: CustomEvent) => {
          rememberSearch(command.current!.inp.value);
          pick(getAddress(e.detail.item.id));
        },
      })}
      <div className="history">
        {recent.visits.map((v) => (
          <button
            key={v.address}
            onClick={() => pick(v.address)}
          >
            {v.symbol}
          </button>
        ))}
        {recent.searches.map((q) => <button key={q} onClick={() => {
          const { inp } = command.current!;
          inp.value = q;
          inp.dispatchEvent(new Event("input"));
          inp.focus();
        }}><bdi>{q}</bdi></button>)}
        <button onClick={() => clearRecent(!recent.enabled)}>{recent.enabled ? "关闭记录" : "开启记录"}</button>
        {(recent.visits.length > 0 || recent.searches.length > 0) && (
          <button onClick={() => clearRecent()}>清空浏览和搜索</button>
        )}
      </div>
      <p className="hint">{demo ? "仅搜索演示场景" : "支持完整合约地址直查"} · ↑ ↓ 选择，回车打开，Esc 关闭</p>
    </>
  );
}
