import type { LocalReceipt, TokenItem } from "./api";
import { orderStatus, type OrderStatus, type StatusMap } from "./lifecycle.ts";

export type QueuePhase =
  | "reveal"
  | "refund"
  | "waiting"
  | "soldOut"
  | "unknown";
export type QueueFilter = "all" | QueuePhase;

export const QUEUE_PHASES: QueuePhase[] = [
  "reveal",
  "refund",
  "waiting",
  "soldOut",
  "unknown",
];

const WEI = 10n ** 18n;

export function queuePhase(state: OrderStatus): QueuePhase | null {
  if (state === "reveal") return "reveal";
  if (state === "refund") return "refund";
  if (state === "waiting") return "waiting";
  if (state === "soldOut") return "soldOut";
  if (
    state === "checking" ||
    state === "unavailable" ||
    state === "unconfirmed"
  )
    return "unknown";
  return null;
}

export function parseExactBnb(value: string): bigint | null {
  if (typeof value !== "string") return null;
  const match = /^(\d+)(?:\.(\d+))?$/.exec(value.trim());
  if (!match) return null;
  const fraction = match[2] || "";
  if (fraction.length > 18 && /[^0]/.test(fraction.slice(18))) return null;
  const padded = (fraction.slice(0, 18) + "000000000000000000").slice(0, 18);
  return BigInt(match[1]) * WEI + BigInt(padded);
}

export function formatExactBnb(wei: bigint): string {
  if (wei <= 0n) return "0";
  const whole = wei / WEI;
  const fraction = (wei % WEI).toString().padStart(18, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : String(whole);
}

export interface OrderQueueItem {
  receipt: LocalReceipt;
  token: TokenItem | undefined;
  state: OrderStatus;
  phase: QueuePhase;
  confirmed: boolean;
  amount: string | null;
  amountWei: bigint | null;
  deadline: number | null;
}

export interface PhaseSummary {
  phase: QueuePhase;
  count: number;
  confirmedCount: number;
  unknownCount: number;
  amount: string | null;
  amountWei: bigint;
  items: OrderQueueItem[];
}

export interface OrderQueueTotals {
  count: number;
  confirmedCount: number;
  unknownCount: number;
  actionableCount: number;
  amount: string | null;
  amountWei: bigint;
}

export interface OrderQueue {
  items: OrderQueueItem[];
  phases: Record<QueuePhase, PhaseSummary>;
  totals: OrderQueueTotals;
}

const phaseRank: Record<QueuePhase, number> = {
  reveal: 0,
  refund: 1,
  waiting: 2,
  soldOut: 3,
  unknown: 4,
};

function receiptKeys(r: LocalReceipt) {
  const keys: string[] = [];
  const add = (prefix: string, value?: string) => {
    const v = (value || "").trim().toLowerCase();
    if (v) keys.push(prefix + ":" + v);
  };
  add("id", r.commitId);
  add("hash", r.commitHash);
  add("tx", r.depositTx);
  return keys;
}

function preferReceipt(next: OrderQueueItem, current: OrderQueueItem) {
  const score = (item: OrderQueueItem) =>
    (item.confirmed ? 4 : 0) +
    (item.receipt.commitId !== item.receipt.commitHash ? 2 : 0) +
    (item.receipt.depositTx ? 1 : 0);
  return score(next) > score(current);
}

function compareItems(a: OrderQueueItem, b: OrderQueueItem) {
  const rank = phaseRank[a.phase] - phaseRank[b.phase];
  if (rank) return rank;
  if (a.deadline !== b.deadline) {
    if (a.deadline === null) return 1;
    if (b.deadline === null) return -1;
    return a.deadline - b.deadline;
  }
  const created = (a.receipt.createdAt || 0) - (b.receipt.createdAt || 0);
  if (created) return created;
  return (a.receipt.commitId || "").localeCompare(b.receipt.commitId || "");
}

export function buildOrderQueue(
  receipts: LocalReceipt[],
  tokens: TokenItem[],
  statuses: StatusMap,
  block: number,
): OrderQueue {
  const lookup = new Map(
    tokens.map((token) => [token.address.toLowerCase(), token]),
  );
  const picked: { item: OrderQueueItem; keys: Set<string> }[] = [];
  const index = new Map<string, number>();

  for (const receipt of receipts) {
    const token = lookup.get((receipt.tokenAddress || "").toLowerCase());
    const state = orderStatus(
      statuses[receipt.commitId],
      token?.privacy,
      block,
    );
    const phase = queuePhase(state);
    if (!phase) continue;
    const confirmed = phase !== "unknown";
    const amountWei = confirmed ? parseExactBnb(receipt.bucketBnb) : null;
    const deadline =
      phase === "unknown" || !token?.privacy
        ? null
        : phase === "waiting"
          ? token.privacy.commitEnd
          : token.privacy.revealEnd;
    const item: OrderQueueItem = {
      receipt,
      token,
      state,
      phase,
      confirmed,
      amount: amountWei === null ? null : formatExactBnb(amountWei),
      amountWei,
      deadline,
    };
    const keys = receiptKeys(receipt);
    let existing: number | undefined;
    for (const key of keys) {
      const found = index.get(key);
      if (found !== undefined) {
        existing = found;
        break;
      }
    }
    if (existing === undefined) {
      const at = picked.length;
      picked.push({ item, keys: new Set(keys) });
      for (const key of keys) index.set(key, at);
    } else {
      if (preferReceipt(item, picked[existing].item))
        picked[existing].item = item;
      for (const key of keys) {
        if (!picked[existing].keys.has(key)) {
          picked[existing].keys.add(key);
          index.set(key, existing);
        }
      }
    }
  }

  const items = picked.map((entry) => entry.item).sort(compareItems);
  const phases = {} as Record<QueuePhase, PhaseSummary>;
  for (const phase of QUEUE_PHASES)
    phases[phase] = {
      phase,
      count: 0,
      confirmedCount: 0,
      unknownCount: 0,
      amount: null,
      amountWei: 0n,
      items: [],
    };

  let amountWei = 0n;
  let amountComplete = true;
  let confirmedCount = 0;
  let unknownCount = 0;
  let actionableCount = 0;

  for (const item of items) {
    const phase = phases[item.phase];
    phase.items.push(item);
    phase.count++;
    if (item.confirmed) {
      phase.confirmedCount++;
      confirmedCount++;
      if (item.phase === "reveal" || item.phase === "refund")
        actionableCount++;
      if (item.amountWei !== null) {
        phase.amountWei += item.amountWei;
        amountWei += item.amountWei;
      } else amountComplete = false;
    } else {
      phase.unknownCount++;
      unknownCount++;
    }
  }

  for (const phase of QUEUE_PHASES) {
    const summary = phases[phase];
    summary.amount =
      summary.confirmedCount > 0 && amountCompleteFor(summary.items)
        ? formatExactBnb(summary.amountWei)
        : null;
  }

  return {
    items,
    phases,
    totals: {
      count: items.length,
      confirmedCount,
      unknownCount,
      actionableCount,
      amount:
        confirmedCount > 0 && amountComplete ? formatExactBnb(amountWei) : null,
      amountWei,
    },
  };
}

function amountCompleteFor(items: OrderQueueItem[]) {
  return items.every((item) => !item.confirmed || item.amountWei !== null);
}

export function filterOrderQueue(
  queue: OrderQueue,
  filter: QueueFilter,
): OrderQueueItem[] {
  return filter === "all" ? queue.items : queue.phases[filter].items;
}
