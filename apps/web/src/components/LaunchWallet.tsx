import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Address } from "viem";
import { draftKey } from "../lib/issueDraft.ts";
import { readHistory } from "../lib/history.ts";
import type { Session } from "../lib/orders.ts";
import { reviewMode } from "../lib/review.ts";
import { CreatorAccount, useTradingAccount } from "./TradingAccount.js";
import { short } from "./SpotShared.js";
import { Icon } from "./UI.js";

const pinKey = "0xcat.issue.creator.tab.v1";
function readPin() {
  try { return sessionStorage.getItem(pinKey); } catch { return null; }
}
function rememberPin(key: string | null) {
  try {
    if (key) sessionStorage.setItem(pinKey, key);
    else sessionStorage.removeItem(pinKey);
  } catch {
    // The active creator stays pinned in memory even if tab storage is unavailable.
  }
}

export interface CreatorSelection {
  address?: Address;
  shared: boolean;
  busy: boolean;
  controls: (disabled: boolean) => ReactNode;
}

export function LaunchWallet({ active, openLogin, children }: {
  active: boolean;
  openLogin?: () => void;
  children: (selection: CreatorSelection) => ReactNode;
}) {
  const { member, session, accountWallets = [], creatorWallets, signing } = useTradingAccount();
  const [pin, setPin] = useState(readPin);
  const [attempt, retry] = useState(0);
  const [connected, setConnected] = useState<Session>();
  const [working, wait] = useState(false);
  const [creating, create] = useState(false);
  const [fresh, setFresh] = useState<Address>();
  const [error, warn] = useState("");
  const previousMember = useRef(member);
  const choices = useMemo(() => accountWallets.filter((w) => !w.hidden).map((w) => ({
    ...w, key: draftKey(w.address),
    pending: active && readHistory(w.address).rows.some((a) => a.action === "create" &&
      (a.status === "pending" || a.status === "unverified" || a.status === "review")),
  })), [accountWallets, active, pin]);
  const trader = session?.kind === "embedded" ? session.account : undefined;
  const selected = pin ? choices.find((w) => w.key === pin)?.address : trader;
  const shared = !!selected && selected === trader;
  const independent = member && !shared && connected?.account === selected ? connected : undefined;
  const address = shared ? trader : independent?.account;
  const busy = working || creating;
  const disconnect = useCallback(() => {
    setConnected(undefined);
    warn("发行钱包或网络已变化，已停止操作。请重新选择发行钱包。");
  }, []);
  function select(key: string) {
    if (busy || signing) return;
    warn("");
    setPin(key);
    rememberPin(key);
    retry((n) => n + 1);
    setConnected(undefined);
  }
  useEffect(() => {
    if (member && !pin && trader && choices.some((w) => w.address === trader)) {
      // A later change in the trading toolbar must never silently replace this creator.
      setPin(draftKey(trader));
      rememberPin(draftKey(trader));
    }
    if (previousMember.current && !member) {
      setPin(null);
      rememberPin(null);
      setFresh(undefined);
      warn("");
    }
    previousMember.current = member;
  }, [member, trader, choices, pin]);
  useEffect(() => {
    setConnected(undefined);
    wait(false);
    if (!member || !selected || shared || !creatorWallets || reviewMode) return;
    let live = true;
    wait(true);
    creatorWallets.connect(selected).then((next) => {
      if (!live) return;
      setConnected(next);
      warn("");
    }).catch(() => {
      if (live) warn("发行钱包尚未就绪。请核对 BSC 网络，点击对应钱包重新连接。");
    }).finally(() => { if (live) wait(false); });
    return () => { live = false; };
  }, [member, selected, shared, creatorWallets, attempt]);
  async function add() {
    if (!creatorWallets || busy || signing) return;
    create(true);
    warn("");
    try {
      setFresh(await creatorWallets.create());
    } catch {
      warn("创建已取消或尚未完成，请先核对钱包列表，避免重复创建。");
    } finally {
      create(false);
    }
  }
  function controls(disabled: boolean) {
    const locked = disabled || busy || signing;
    return (
      <section className="cat-panel cat-launch-identity" aria-label="发行钱包">
        <div className="cat-line">
          <h2><Icon name="wallet" size={19} />发行钱包</h2>
          {member ? (
            <button className="launch-create" disabled={locked || !creatorWallets} onClick={() => void add()}>
              <Icon name="plus" />{creating ? "正在创建…" : "创建独立钱包"}
            </button>
          ) : openLogin && <button className="launch-create" onClick={openLogin}>登录并选择钱包 <Icon name="arrow-right" /></button>}
        </div>
        {member ? (
          <>
            <div className="cat-wallet-choice" role="group" aria-label="选择发行钱包">
              {choices.map((w) => (
                <button key={w.address} type="button" aria-pressed={address === w.address}
                  disabled={locked || address === w.address || (w.address !== trader && !creatorWallets)} onClick={() => select(w.key)}>
                  <bdi>{w.alias}</bdi>
                  <small>{short(w.address)}{trader === w.address && " · 交易钱包"}{fresh === w.address && " · 新建"}</small>
                  {w.pending && address !== w.address && <small className="cat-launch-boundary">有发行待核对</small>}
                </button>
              ))}
            </div>
            {fresh && address !== fresh && <small role="status">已创建 {short(fresh)}。请在列表中选用，当前发行身份保持不变。</small>}
            {working && <small role="status">正在连接发行钱包…</small>}
            {error && <small role="alert">{error}</small>}
            {!selected && !working && <small>请选用可见的内置钱包。已隐藏的钱包可在「我的资产」恢复显示。</small>}
            {shared && <p className="cat-launch-boundary">与交易钱包共用地址，发行与交易历史可被公开关联。建议创建独立钱包。</p>}
            <small>选择只对发行生效，不改变交易钱包或登录首选。Privy 可能知道同一账户下的钱包关联。</small>
          </>
        ) : <p>可先填写资料。登录后可创建专用的内置钱包，用独立地址发行。</p>}
        <small>创建者地址、首购、代币资料与后续交易公开可查。隐私充值仅减少直接资金关联，不提供匿名发行。</small>
      </section>
    );
  }
  const body = children({ address, shared, busy, controls });
  return independent ? (
    <CreatorAccount key={independent.account} wallet={independent} disconnect={disconnect}>{body}</CreatorAccount>
  ) : body;
}
