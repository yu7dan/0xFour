import { reviewMode } from "../lib/review.js";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { isAddressEqual, keccak256, toBytes, type Hash } from "viem";
import { parseFill, type Fill } from "../lib/portfolio.ts";
import { issuedToken } from "../lib/issue.js";
import {
  executeTrade,
  reader,
  type CreationReview,
  sendReviewed,
  type Review,
  type Session,
} from "../lib/orders.js";
import { sendTransfer, transferId, verifiedTransfer, type TransferReview } from "../lib/funds.js";

export interface Activity {
  hash: Hash;
  action: (Review | CreationReview | TransferReview)["action"];
  requestId?: string;
  source?: Review["source"];
  tax?: number;
  fill?: Fill;
  intent?: Hash;
  status: "pending" | "confirmed" | "failed" | "unverified";
  token: string;
  time: number;
}
export const actionLabel = { transfer: "转出", create: "发行", buy: "买入", sell: "卖出", approve: "授权" };
export const stateLabel = {
  unverified: "请核对链上记录",
  pending: "确认中",
  confirmed: "已确认",
  failed: "已回退",
};
const sessionKey = (s: Session) => "0xcat.activity." + keccak256(toBytes(s.account.toLowerCase()));
function readActivities(s: Session): Activity[] {
  try {
    const arr = JSON.parse(sessionStorage.getItem(sessionKey(s)) ?? "[]");
    return Array.isArray(arr)
      ? arr
          .filter(
            (a) =>
              a &&
              /^0x[0-9a-f]{64}$/i.test(a.hash) &&
              (/^0x[0-9a-f]{40}$/i.test(a.token) ||
                (a.action === "create" && a.token === "" && /^\d+$/.test(a.requestId))) &&
              Object.hasOwn(actionLabel, a.action) &&
              Object.hasOwn(stateLabel, a.status) &&
              Number.isFinite(a.time),
          )
          .slice(0, 40)
      : [];
  } catch {
    return [];
  }
}
function persist(s: Session, rows: Activity[]) {
  try {
    sessionStorage.setItem(sessionKey(s), JSON.stringify(rows));
  } catch {
    /* memory only */
  }
}
type TradingContext = {
  session: Session | null;
  choose: (s: Session | null) => void;
  member: boolean;
  setMember: (value: boolean) => void;
  message: string;
  activities: Activity[];
  signing: boolean;
  withWallet: <T>(s: Session, fn: () => Promise<T>) => Promise<T>;
  sign: (s: Session, r: Review | CreationReview | TransferReview, signal: AbortSignal) => Promise<void>;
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
  const [activities, list] = useState<Activity[]>([]);
  const rows = useRef<Activity[]>([]);
  const choose = useCallback((next: Session | null) => {
    if (next && next.kind !== "embedded") throw new Error("只能使用内置交易钱包。");
    sessionAbort.current.abort();
    sessionAbort.current = new AbortController();
    current.current = next;
    set(next);
    warn("");
    rows.current = next ? readActivities(next) : [];
    list(rows.current);
  }, []);
  const update = useCallback((s: Session, fn: (items: Activity[]) => Activity[]) => {
    const same = current.current?.account === s.account;
    const items = fn(same ? rows.current : readActivities(s));
    persist(s, items);
    if (same) {
      rows.current = items;
      list(items);
    }
  }, []);
  const record = useCallback(
    (s: Session, r: Review | CreationReview | TransferReview, hash: Hash) => {
      const item: Activity = {
        hash,
        action: r.action,
        token: r.action === "create" ? "" : r.token,
        source: "venue" in r ? r.source : undefined,
        tax: "venue" in r ? r.tax : undefined,
        intent: r.action === "transfer" ? transferId(r) : undefined,
        requestId: r.action === "create" ? r.requestId : undefined,
        status: "pending",
        time: Date.now(),
      };
      update(s, (prev) => [item, ...prev.filter((a) => a.hash !== hash)].slice(0, 40));
    },
    [update],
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
    if (!session || !waiting) return;
    const c = reader(session);
    let stopped = false,
      timer: number;
    async function poll() {
      const hashes = waiting.split(",") as Hash[];
      await Promise.all(
        hashes.map(async (hash) => {
          try {
            const receipt = await c.getTransactionReceipt({ hash });
            if (stopped) return;
            const head = await c.getBlockNumber();
            if (stopped || head < receipt.blockNumber + 2n) return;
            const a = rows.current.find((row) => row.hash === hash);
            const verified =
              receipt.transactionHash.toLowerCase() === hash.toLowerCase() &&
              isAddressEqual(receipt.from, session!.account) &&
              (a?.action !== "transfer" || (await verifiedTransfer(session!, receipt, a.token, a.intent)));
            if (stopped) return;
            update(session!, (items) =>
              items.map((a) => {
                if (a.hash !== hash) return a;
                if (receipt.status !== "success") return { ...a, status: "failed" };
                if (!verified) return { ...a, status: "unverified" };
                if (a.action === "create") {
                  const token = issuedToken(receipt, session!.account, a.requestId ?? "");
                  return token ? { ...a, status: "confirmed", token } : { ...a, status: "unverified" };
                }
                if ((a.action === "buy" || a.action === "sell") && a.source) {
                  const fill = parseFill(
                    receipt,
                    session!.account,
                    a.token as `0x${string}`,
                    a.action,
                    a.tax,
                  );
                  return { ...a, status: "confirmed", fill };
                }
                return { ...a, status: "confirmed" };
              }),
            );
          } catch {
            /* Receipts may not exist yet. Never resubmit automatically. */
          }
        }),
      );
      if (!stopped) timer = window.setTimeout(poll, 5000);
    }
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [waiting, session, update]);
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
    return withWallet(s, async () =>
      record(
        s,
        r,
        r.action === "transfer" ? await sendTransfer(s, r, signal) : await sendReviewed(s, r, signal),
      ),
    );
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
        sign,
        signing,
        withWallet,
      }}
    >
      {children}
    </Context.Provider>
  );
}
