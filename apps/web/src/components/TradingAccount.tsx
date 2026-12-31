import { reviewMode } from "../lib/review.js";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { isAddressEqual, type Address, type Hash } from "viem";
import { settledFill } from "../lib/portfolio.ts";
import { issuedToken } from "../lib/issue.js";
import { issuedOpenToken } from "../lib/openIssue.js";
import {
  executeTrade,
  reader,
  type CreationReview,
  sendReviewed,
  type Review,
  type Session,
} from "../lib/orders.js";
import { sendTransfer, transferId, verifiedTransfer, type TransferReview } from "../lib/funds.js";
import { sendRevoke, type RevokeReview } from "../lib/revoke.ts";
import type { AccountWalletInfo } from "../lib/privacyGuard.ts";
import type { ToastItem, ToastTone } from "./Toast.js";

import {
  changeHistory,
  readHistory,
  emptyHistory,
  historyKey,
  actionLabel,
  stateLabel,
  type Activity,
  type Change,
  type History,
} from "../lib/history.ts";
export { actionLabel, stateLabel, type Activity } from "../lib/history.ts";

type CreatorWallets = {
  create: () => Promise<Address>;
  connect: (address: Address) => Promise<Session>;
};
type Exclusive = <T>(fn: () => Promise<T>) => Promise<T>;

type TradingContext = {
  session: Session | null;
  choose: (s: Session | null) => void;
  member: boolean;
  setMember: (value: boolean) => void;
  accountWallets: AccountWalletInfo[];
  walletBalances: Record<string, bigint>;
  setWalletBalances: (balances: Record<string, bigint>) => void;
  setAccountWallets: (list: AccountWalletInfo[]) => void;
  switchAccountWallet?: (index: number) => Promise<void>;
  registerWalletSwitcher?: (fn: ((index: number) => Promise<void>) | undefined) => void;
  creatorWallets?: CreatorWallets;
  registerCreatorWallets: (actions?: CreatorWallets) => void;
  exclusive: Exclusive;
  toasts: ToastItem[];
  pushToast: (text: string, tone?: ToastTone) => void;
  dismissToast: (id: number) => void;
  message: string;
  activities: Activity[];
  history: History;
  editHistory: (s: Session, change: Change) => Promise<void>;
  signing: boolean;
  withWallet: <T>(s: Session, fn: () => Promise<T>) => Promise<T>;
  sign: (
    s: Session,
    r: Review | CreationReview | TransferReview | RevokeReview,
    signal: AbortSignal,
    beforeSign?: () => Promise<void>,
  ) => Promise<Hash | void>;
};
const Context = createContext<TradingContext | null>(null);
export function useTradingAccount() {
  const value = useContext(Context);
  if (!value) throw new Error("Trading context missing");
  return value;
}
export function TradingAccount({ children }: { children: ReactNode }) {
  const [member, setMember] = useState(false);
  const [accountWallets, setAccountWallets] = useState<AccountWalletInfo[]>([]);
  const [walletBalances, setWalletBalances] = useState<Record<string, bigint>>({});
  const [creatorWallets, registerCreatorWallets] = useState<CreatorWallets>();
  const walletSwitcherRef = useRef<((index: number) => Promise<void>) | undefined>(undefined);
  const registerWalletSwitcher = useCallback((fn: ((index: number) => Promise<void>) | undefined) => {
    walletSwitcherRef.current = fn;
  }, []);
  const switchAccountWallet = useCallback(async (index: number) => {
    await walletSwitcherRef.current?.(index);
  }, []);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastSeq = useRef(0);
  const toastTimers = useRef(new Map<number, number>());
  useEffect(() => {
    const timers = toastTimers.current;
    return () => {
      for (const id of timers.values()) clearTimeout(id);
      timers.clear();
    };
  }, []);
  const dismissToast = useCallback((id: number) => {
    const timer = toastTimers.current.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      toastTimers.current.delete(id);
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);
  const pushToast = useCallback(
    (text: string, tone: ToastTone = "info") => {
      const id = ++toastSeq.current;
      setToasts((prev) => [...prev.slice(-2), { id, text, tone }]);
      const timer = window.setTimeout(() => {
        toastTimers.current.delete(id);
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 4200);
      toastTimers.current.set(id, timer);
    },
    [],
  );
  const [signing, setSigning] = useState(false);
  const inWallet = useRef(false);
  async function exclusive<T>(fn: () => Promise<T>) {
    if (reviewMode) throw Error("预览期间无法签名或发送交易");
    if (inWallet.current) throw Error();
    inWallet.current = true;
    setSigning(true);
    try {
      return await fn();
    } finally {
      inWallet.current = false;
      setSigning(false);
    }
  }
  const resetTrading = useCallback(() => {
    setToasts([]);
    setWalletBalances({});
  }, []);
  const trading = useWalletSession(null, signing, exclusive, pushToast, resetTrading);
  return (
    <Context.Provider
      value={{
        ...trading,
        member,
        setMember,
        accountWallets,
        walletBalances,
        setWalletBalances,
        setAccountWallets,
        switchAccountWallet,
        registerWalletSwitcher,
        creatorWallets,
        registerCreatorWallets,
        exclusive,
        toasts,
        pushToast,
        dismissToast,
        signing,
      }}
    >
      {children}
    </Context.Provider>
  );
}

// Separate receipt stream, same single-flight wallet lock. Never change the trading preference.
export function CreatorAccount({ wallet, disconnect, children }: {
  wallet: Session; disconnect: () => void; children: ReactNode;
}) {
  const parent = useTradingAccount();
  const creator = useWalletSession(wallet, parent.signing, parent.exclusive, parent.pushToast, disconnect);
  if (!creator.session) return null;
  return <Context.Provider value={{ ...parent, ...creator }}>{children}</Context.Provider>;
}

function useWalletSession(
  initial: Session | null, signing: boolean, exclusive: Exclusive, pushToast: TradingContext["pushToast"],
  reset?: () => void,
) {
  const [session, set] = useState(initial);
  const current = useRef(session);
  const sessionAbort = useRef(new AbortController());
  useEffect(() => () => sessionAbort.current.abort(), []);
  const [message, warn] = useState("");
  const [history, list] = useState(() => initial ? readHistory(initial.account) : emptyHistory());
  const activities = history.rows;
  const latest = useRef(history);
  const display = useCallback((next: History) => {
    latest.current = next;
    list(next);
  }, []);
  const choose = useCallback(
    (next: Session | null) => {
      if (next && next.kind !== "embedded") throw new Error("只能使用内置交易钱包。");
      sessionAbort.current.abort();
      sessionAbort.current = new AbortController();
      current.current = next;
      set(next);
      reset?.();
      warn("");
      display(next ? readHistory(next.account) : emptyHistory());
    },
    [display, reset],
  );

  useEffect(() => {
    if (!session) return;
    const key = historyKey(session.account);
    function sync(event: StorageEvent) {
      if (current.current !== session || (event.key !== null && event.key !== key)) return;
      const fresh = readHistory(session!.account);
      if (fresh.saved || latest.current.saved) display(fresh);
    }
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [display, session]);

  const editHistory = useCallback(
    async (s: Session, change: Change) => {
      const commit = () => {
        const selected = current.current === s;
        if (!selected && change.type !== "record") return;
        const before = selected ? latest.current : readHistory(s.account);
        const next = changeHistory(s.account, before, change);
        if (current.current?.account.toLowerCase() === s.account.toLowerCase()) display(next);
      };
      if (navigator.locks) {
        try {
          await navigator.locks.request(historyKey(s.account), commit);
          return;
        } catch {
          /* unavailable in some webviews */
        }
      }
      commit();
    },
    [display],
  );
  const record = useCallback(
    (s: Session, r: Review | CreationReview | TransferReview | RevokeReview, hash: Hash) => {
      const source: Activity["source"] =
        r.action === "create"
          ? r.engine
          : r.action === "revoke"
            ? r.venue === "Classic" || r.venue === "OpenFour"
              ? r.venue
              : undefined
            : "venue" in r
              ? r.source
              : undefined;
      const item: Activity = {
        hash,
        action: r.action,
        token: r.action === "create" ? "" : r.token,
        source,
        tax: "venue" in r && r.action !== "revoke" ? r.tax : undefined,
        intent: r.action === "transfer" ? transferId(r) : undefined,
        requestId: r.action === "create" ? r.requestId : undefined,
        status: "pending",
        time: Date.now(),
      };
      return editHistory(s, { type: "record", row: item });
    },
    [editHistory],
  );
  useEffect(() => {
    if (!session) return;
    const invalidate = () => {
      if (current.current !== session) return;
      choose(null);
      warn("账户或网络已变化，请重新连接。");
    };
    const { provider } = session;
    provider.on?.("accountsChanged", invalidate);
    provider.on?.("chainChanged", invalidate);
    provider.on?.("disconnect", invalidate);
    return () => {
      provider.removeListener?.("accountsChanged", invalidate);
      provider.removeListener?.("chainChanged", invalidate);
      provider.removeListener?.("disconnect", invalidate);
    };
  }, [session, choose]);
  const waiting = activities
    .filter((a) => a.status === "pending")
    .map((a) => a.hash)
    .join(",");
  useEffect(() => {
    // executeTrade waits for its own approval receipt. Background history reads
    // can wait until that one-click sequence releases the wallet.
    if (!session || !waiting || signing) return;
    const c = reader(session);
    let stopped = false,
      timer: number;
    const checked = new Set<Hash>();
    async function poll() {
      const hashes = waiting.split(",") as Hash[];
      async function next() {
        while (!stopped && hashes.length) {
          const hash = hashes.shift()!;
          try {
            const receipt = await c.getTransactionReceipt({ hash }).catch(async () => {
              // A dropped transaction can disappear from RPC before a replacement is mined.
              const item = latest.current.rows.find((a) => a.hash === hash);
              if (!stopped && item?.nonce === undefined && !checked.has(hash)) {
                checked.add(hash);
                const tx = await c.getTransaction({ hash });
                if (!stopped && tx.hash === hash && isAddressEqual(tx.from, session!.account))
                  await editHistory(session!, { type: "nonce", hash, nonce: tx.nonce });
              }
            });
            if (!receipt) continue;
            if (stopped) return;
            const head = await c.getBlockNumber();
            if (stopped || head < receipt.blockNumber + 2n) continue;
            const a = latest.current.rows.find((row) => row.hash === hash);
            if (!a || a.status !== "pending") continue;
            const matches = receipt.transactionHash.toLowerCase() === hash.toLowerCase() &&
              isAddressEqual(receipt.from, session!.account);
            const verified = matches && (a.action !== "transfer" || receipt.status === "reverted" ||
              await verifiedTransfer(session!, receipt, a.token, a.intent));
            if (stopped) return;
            const row: Activity = { ...a, status: "confirmed" };
            if (matches && receipt.gasUsed && receipt.effectiveGasPrice)
              row.networkFee = String(receipt.gasUsed * receipt.effectiveGasPrice);
            if (!verified) row.status = "unverified";
            else if (receipt.status === "reverted") row.status = "failed";
            else if (a.action === "create") {
              const extract = a.source === "OpenFour" ? issuedOpenToken : issuedToken;
              const token = extract(receipt, session!.account, a.requestId ?? "");
              if (token) row.token = token;
              else row.status = "unverified";
            }
            if (
              row.status === "confirmed" &&
              row.token &&
              (a.action === "create" || ((a.action === "buy" || a.action === "sell") && a.source))
            ) {
              // Optional historical reads must not prevent a valid receipt from settling.
              let limit: number | undefined;
              try {
                row.fill = await Promise.race([
                  settledFill(session!, receipt, row.token as `0x${string}`, a.action, a.tax).catch(
                    () => undefined,
                  ),
                  new Promise<undefined>((resolve) => {
                    limit = window.setTimeout(resolve, 8000);
                  }),
                ]);
              } finally {
                clearTimeout(limit);
              }
              if (stopped) return;
            }
            await editHistory(session!, { type: "settle", row });
            if (stopped) return;
            if (row.status === "confirmed") {
              pushToast(`${actionLabel[row.action]}已在链上确认`, "good");
            } else if (row.status === "failed") {
              pushToast(`${actionLabel[row.action]}已回退，请核对回执`, "warn");
            }
          } catch {
            /* Receipts may not exist yet. Never resubmit automatically. */
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(4, hashes.length) }, next));
      if (!stopped) timer = window.setTimeout(poll, 5000);
    }
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [waiting, session, editHistory, signing]);
  async function withWallet<T>(s: Session, fn: () => Promise<T>): Promise<T> {
    if (current.current !== s) throw Error();
    return exclusive(fn);
  }
  async function sign(
    s: Session,
    r: Review | CreationReview | TransferReview | RevokeReview,
    signal: AbortSignal,
    beforeSign?: () => Promise<void>,
  ) {
    if (r.action !== "create" && r.action !== "transfer" && r.action !== "revoke") {
      warn("");
      return withWallet(s, async () => {
        try {
          await executeTrade(s, r, sessionAbort.current.signal, (step, hash) => record(s, step, hash));
        } catch (error) {
          if (current.current === s) warn("订单未完成，请先核对交易活动，避免重复提交。");
          throw error;
        }
      });
    }
    return withWallet(s, async () => {
      const hash =
        r.action === "transfer"
          ? await sendTransfer(s, r, signal, beforeSign)
          : r.action === "revoke"
            ? await sendRevoke(s, r, signal)
            : await sendReviewed(s, r, signal, beforeSign);
      await record(s, r, hash);
      return hash;
    });
  }
  return { session, choose, message, activities, history, editHistory, sign, withWallet };
}
