import { reviewMode } from "../lib/review.js";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { isAddressEqual, type Hash } from "viem";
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

import {
  changeHistory,
  readHistory,
  emptyHistory,
  historyKey,
  type Activity,
  type Change,
  type History,
} from "../lib/history.ts";
export { actionLabel, stateLabel, type Activity } from "../lib/history.ts";

type TradingContext = {
  session: Session | null;
  choose: (s: Session | null) => void;
  member: boolean;
  setMember: (value: boolean) => void;
  message: string;
  activities: Activity[];
  history: History;
  editHistory: (s: Session, change: Change) => Promise<void>;
  signing: boolean;
  withWallet: <T>(s: Session, fn: () => Promise<T>) => Promise<T>;
  sign: (
    s: Session,
    r: Review | CreationReview | TransferReview,
    signal: AbortSignal,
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
  const [signing, setSigning] = useState(false);
  const inWallet = useRef(false);
  const [session, set] = useState<Session | null>(null);
  const current = useRef(session);
  const sessionAbort = useRef(new AbortController());
  useEffect(() => () => sessionAbort.current.abort(), []);
  const [message, warn] = useState("");
  const [history, list] = useState(emptyHistory);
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
      warn("");
      display(next ? readHistory(next.account) : emptyHistory());
    },
    [display],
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
    (s: Session, r: Review | CreationReview | TransferReview, hash: Hash) => {
      const item: Activity = {
        hash,
        action: r.action,
        token: r.action === "create" ? "" : r.token,
        source: r.action === "create" ? r.engine : "venue" in r ? r.source : undefined,
        tax: "venue" in r ? r.tax : undefined,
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
    async function poll() {
      const hashes = waiting.split(",") as Hash[];
      async function next() {
        while (!stopped && hashes.length) {
          const hash = hashes.shift()!;
          try {
            const receipt = await c.getTransactionReceipt({ hash });
            if (stopped) return;
            const head = await c.getBlockNumber();
            if (stopped || head < receipt.blockNumber + 2n) continue;
            const a = latest.current.rows.find((row) => row.hash === hash);
            if (!a || a.status !== "pending") continue;
            const verified =
              receipt.transactionHash.toLowerCase() === hash.toLowerCase() &&
              isAddressEqual(receipt.from, session!.account) &&
              (a.action !== "transfer" || (await verifiedTransfer(session!, receipt, a.token, a.intent)));
            if (stopped) return;
            const row: Activity = { ...a, status: "confirmed" };
            if (receipt.status !== "success") row.status = "failed";
            else if (!verified) row.status = "unverified";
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
    if (reviewMode) throw Error("预览期间无法签名或发送交易");
    if (current.current !== s || inWallet.current) throw Error();
    inWallet.current = true;
    setSigning(true);
    try {
      return await fn();
    } finally {
      inWallet.current = false;
      setSigning(false);
    }
  }
  async function sign(s: Session, r: Review | CreationReview | TransferReview, signal: AbortSignal) {
    if (r.action !== "create" && r.action !== "transfer") {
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
        r.action === "transfer" ? await sendTransfer(s, r, signal) : await sendReviewed(s, r, signal);
      await record(s, r, hash);
      return hash;
    });
  }
  return (
    <Context.Provider
      value={{
        session,
        choose,
        member,
        setMember,
        message,
        activities,
        history,
        editHistory,
        sign,
        signing,
        withWallet,
      }}
    >
      {children}
    </Context.Provider>
  );
}
