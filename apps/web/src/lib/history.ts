import { getAddress, isAddress, keccak256, toBytes, type Address, type Hash } from "viem";
import type { Fill } from "./portfolio.ts";
import type { CreationReview, Review } from "./orders.ts";
import type { TransferReview } from "./funds.ts";
import type { RevokeReview } from "./revoke.ts";

export interface Activity {
  hash: Hash;
  action: (Review | CreationReview | TransferReview | RevokeReview)["action"];
  requestId?: string;
  source?: Review["source"];
  tax?: number;
  fill?: Fill;
  intent?: Hash;
  status: "pending" | "review" | "replaced" | "confirmed" | "failed" | "unverified";
  nonce?: number;
  replacement?: Hash;
  networkFee?: string;
  token: string;
  time: number;
}
export const actionLabel = {
  transfer: "转出",
  create: "发行",
  buy: "买入",
  sell: "卖出",
  approve: "授权",
  revoke: "撤销授权",
};
export const stateLabel = {
  unverified: "请核对链上记录",
  pending: "确认中",
  review: "待核对",
  replaced: "原交易已被替代",
  confirmed: "已确认",
  failed: "已回退",
};
export const HISTORY_LIMIT = 200;
export const TOKEN_LIMIT = 20;
export type History = { rows: Activity[]; tokens: Address[]; saved: boolean; warning?: string };
export const emptyHistory = (): History => ({ rows: [], tokens: [], saved: false });
export type Change =
  | { type: "record"; row: Activity }
  | { type: "settle"; row: Activity }
  | { type: "tracking"; hash: Hash; status: "pending" | "review" }
  | { type: "nonce"; hash: Hash; nonce: number }
  | { type: "replacement"; hash: Hash; replacement: Hash }
  | { type: "import"; token: Address }
  | { type: "remember" }
  | { type: "clear" };
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const digest = (account: Address) => keccak256(toBytes(account.toLowerCase()));
export const historyKey = (account: Address) => "0xcat.history.v1.56." + digest(account);
const hash = (x: unknown): x is Hash => typeof x === "string" && /^0x[0-9a-f]{64}$/i.test(x);
const uint = (x: unknown) => typeof x === "string" && /^[1-9]\d{0,77}$/.test(x);

// Reconstruct only fields needed to display a public receipt or continue polling.
// Never serialize a wallet/session, prepared transaction, recipient, signature or private payment.
function cleanRow(input: unknown): Activity | undefined {
  if (!input || typeof input !== "object") return;
  const { hash: id, action, token, time, status, source, requestId, tax, intent, fill } = input as Activity;
  if (
    !hash(id) ||
    typeof action !== "string" ||
    !Object.hasOwn(actionLabel, action) ||
    typeof status !== "string" ||
    !Object.hasOwn(stateLabel, status) ||
    !Number.isSafeInteger(time) ||
    time < 0 ||
    time > 8640000000000000 ||
    typeof token !== "string" ||
    (!isAddress(token) && !(action === "create" && token === "" && status !== "confirmed"))
  )
    return;
  const row: Activity = { hash: id, action, token, time, status };
  const { nonce, replacement, networkFee } = input as Activity;
  if (typeof nonce === "number" && Number.isSafeInteger(nonce) && nonce >= 0) row.nonce = nonce;
  if (status === "replaced") {
    if (!hash(replacement) || replacement.toLowerCase() === id.toLowerCase()) return;
    row.replacement = replacement;
  }
  if (status !== "pending" && status !== "review" && status !== "replaced" && uint(networkFee))
    row.networkFee = networkFee;
  if (action === "create") {
    if (typeof requestId === "string" && /^\d{1,78}$/.test(requestId)) row.requestId = requestId;
    if (source === "OpenFour") row.source = source;
  }
  if (action === "transfer" && hash(intent)) row.intent = intent;
  if (action === "buy" || action === "sell" || action === "approve" || action === "revoke") {
    if (source === "Classic" || source === "OpenFour") row.source = source;
    if (typeof tax === "number" && Number.isInteger(tax) && tax >= 0 && tax < 100) row.tax = tax;
  }
  if (action === "buy" || action === "sell" || action === "create") {
    if (
      status === "confirmed" &&
      fill &&
      uint(fill.quantity) &&
      uint(fill.bnb) &&
      uint(fill.block) &&
      Number.isSafeInteger(fill.index) &&
      fill.index >= 0
    ) {
      row.fill = { quantity: fill.quantity, bnb: fill.bnb, block: fill.block, index: fill.index };
    }
  }
  return row;
}

function clean(rows: unknown, tokens: unknown, saved: boolean): History {
  const seen = new Set<string>();
  let finished = 0;
  const valid = (Array.isArray(rows) ? rows : [])
    .map(cleanRow)
    .filter((r): r is Activity => !!r)
    .sort((a, b) => b.time - a.time)
    .filter((r) => {
      const id = r.hash.toLowerCase();
      if (seen.has(id)) return false;
      seen.add(id);
      return r.status === "pending" || r.status === "review" || ++finished <= HISTORY_LIMIT;
    });
  const unique = new Set<Address>();
  if (Array.isArray(tokens))
    for (const t of tokens) {
      if (typeof t === "string" && isAddress(t)) unique.add(getAddress(t));
      if (unique.size >= TOKEN_LIMIT) break;
    }
  return { rows: valid, tokens: [...unique], saved };
}

function parse(raw: string | null) {
  try {
    return raw && JSON.parse(raw);
  } catch {
    return null;
  }
}
export function readHistory(account: Address, device?: Store, tab?: Store): History {
  try {
    const data = parse((device ?? localStorage).getItem(historyKey(account)));
    if (data && Array.isArray(data.rows) && Array.isArray(data.tokens))
      return clean(data.rows, data.tokens, true);
  } catch {
    /* Storage permissions are optional. */
  }
  try {
    const store = tab ?? sessionStorage;
    return clean(
      parse(store.getItem("0xcat.activity." + digest(account))),
      parse(store.getItem("0xcat.tokens." + digest(account))),
      false,
    );
  } catch {
    return emptyHistory();
  }
}

function apply(current: History, change: Change): History {
  switch (change.type) {
    case "clear":
      return emptyHistory();
    case "remember":
      return clean(current.rows, current.tokens, true);
    case "import":
      return clean(current.rows, [change.token, ...current.tokens], current.saved);
    case "record":
      if (current.rows.some((a) => a.hash.toLowerCase() === change.row.hash.toLowerCase())) return current;
      return clean([change.row, ...current.rows], current.tokens, current.saved);
    case "nonce":
    case "tracking":
    case "replacement":
    case "settle": {
      const id = change.type === "settle" ? change.row.hash : change.hash;
      const row = current.rows.find((a) => a.hash === id);
      if (!row || (row.status !== "pending" && row.status !== "review")) return current;
      let next: Activity;
      if (change.type === "nonce") next = { ...row, nonce: change.nonce };
      else if (change.type === "tracking") next = { ...row, status: change.status };
      else if (change.type === "replacement") {
        if (change.replacement.toLowerCase() === id.toLowerCase()) return current;
        next = { ...row, status: "replaced", replacement: change.replacement };
      } else next = change.row;
      return clean(current.rows.map((a) => (a === row ? next : a)), current.tokens, current.saved);
    }
  }
}

// A late receipt can resolve a pending or manually flagged transaction, never recreate cleared history.
export function changeHistory(
  account: Address,
  previous: History,
  change: Change,
  device?: Store,
  tab?: Store,
): History {
  const key = historyKey(account);
  const rowKey = "0xcat.activity." + digest(account),
    tokenKey = "0xcat.tokens." + digest(account);
  const disk = readHistory(account, device, tab);
  // A failed local write may leave a newer receipt in memory. Recover it
  // without overwriting transactions added by another tab in the meantime.
  let current = previous;
  if (disk.saved || previous.saved) current = disk;
  if (disk.saved && previous.saved && previous.warning) {
    const combined = [...previous.rows, ...disk.rows].sort(
      (a, b) => Number(a.status === "pending" || a.status === "review") -
        Number(b.status === "pending" || b.status === "review"),
    );
    current = clean(combined, [...disk.tokens, ...previous.tokens], true);
  }
  const next = apply(current, change);
  if (change.type === "clear") {
    try {
      const store = tab ?? sessionStorage;
      store.removeItem(rowKey);
      store.removeItem(tokenKey);
      (device ?? localStorage).removeItem(key);
      return next;
    } catch {
      return { ...previous, warning: "未能清除全部记录，请检查浏览器存储权限。" };
    }
  }
  if (next.saved) {
    try {
      (device ?? localStorage).setItem(key, JSON.stringify({ rows: next.rows, tokens: next.tokens }));
    } catch {
      if (change.type === "remember")
        return { ...previous, warning: "无法开启本机保存，请检查浏览器存储权限与可用空间。" };
      return { ...next, warning: "最新记录暂未保存到本机，请先核对交易哈希。" };
    }
    try {
      const store = tab ?? sessionStorage;
      store.removeItem(rowKey);
      store.removeItem(tokenKey);
    } catch {
      return { ...next, warning: "旧标签页副本未清除，请在使用后关闭标签页。" };
    }
  } else {
    try {
      const store = tab ?? sessionStorage;
      store.setItem(rowKey, JSON.stringify(next.rows));
      store.setItem(tokenKey, JSON.stringify(next.tokens));
    } catch {
      return { ...next, warning: "记录仅在当前页面有效，请保留交易哈希。" };
    }
  }
  return next;
}
