import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { getAddress, isAddressEqual, keccak256, toBytes, type EIP1193Provider, type Hash } from "viem";
import { issuedToken } from "../lib/issue.js";
import { reader, type CreationReview, sendReviewed, type Review, type Session } from "../lib/orders.js";
import { sendTransfer, transferId, verifiedTransfer, type TransferReview } from "../lib/funds.js";

export interface Activity {
  hash: Hash;
  action: (Review | CreationReview | TransferReview)["action"];
  requestId?: string;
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
  connect: (signal: AbortSignal) => Promise<void>;
  member: boolean;
  setMember: (value: boolean) => void;
  pending: boolean;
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
  const [pending, busy] = useState(false);
  const [message, warn] = useState("");
  const [activities, list] = useState<Activity[]>([]);
  const rows = useRef<Activity[]>([]);
  const choose = useCallback((next: Session | null) => {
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
    return withWallet(s, async () =>
      record(
        s,
        r,
        r.action === "transfer" ? await sendTransfer(s, r, signal) : await sendReviewed(s, r, signal),
      ),
    );
  }
  async function connect(signal: AbortSignal) {
    const provider = (window as Window & { ethereum?: EIP1193Provider }).ethereum;
    if (!provider) {
      warn("未检测到浏览器钱包。请在支持 BSC 的钱包浏览器打开，或安装钱包扩展。");
      return;
    }
    if (pending) return;
    busy(true);
    warn("");
    try {
      const [address] = await provider.request({ method: "eth_requestAccounts" });
      if (!address) throw Error();
      signal.throwIfAborted();
      const chain = await provider.request({ method: "eth_chainId" });
      signal.throwIfAborted();
      if (Number(chain) !== 56)
        await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x38" }] });
      const [active] = await provider.request({ method: "eth_accounts" });
      if (
        Number(await provider.request({ method: "eth_chainId" })) !== 56 ||
        !active ||
        !isAddressEqual(address, active)
      )
        throw Error();
      signal.throwIfAborted();
      choose({ account: getAddress(active), provider, kind: "browser" });
    } catch {
      if (!signal.aborted) warn("未连接。请确认钱包已解锁并允许使用 BSC 主网。");
    } finally {
      busy(false);
    }
  }
  return (
    <Context.Provider
      value={{
        session,
        choose,
        member,
        setMember,
        pending,
        connect,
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
