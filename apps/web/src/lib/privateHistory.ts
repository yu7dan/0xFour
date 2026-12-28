import { keccak256, toBytes, type Address } from "viem";
import { validId, type Stage } from "./hinkal.ts";

export type Direction = "in" | "out";
export type Payment = { id: string; time: number; direction: Direction; stage: Stage | "unknown" };
export const stages = {
  unknown: "待核对付款",
  processing: "等待入池或处理",
  scheduled: "等待出款",
  sent_on_chain: "出款确认中",
  completed: "Hinkal 已完成",
  failed: "处理失败",
} as const;

export function historyKey(account: Address) {
  return "0xcat.hinkal." + keccak256(toBytes(account.toLowerCase()));
}
export function readPayments(store: Pick<Storage, "getItem" | "setItem">, key: string): Payment[] {
  const data = JSON.parse(store.getItem(key) ?? "[]");
  if (!Array.isArray(data)) throw Error("history format");
  return data.flatMap((row) => {
    if (
      !row ||
      !validId(row.id) ||
      !Number.isSafeInteger(row.time) ||
      !["in", "out"].includes(row.direction) ||
      typeof row.stage !== "string" ||
      !Object.hasOwn(stages, row.stage)
    )
      return [];
    const { id, direction, time, stage } = row;
    return [{ id, direction, time, stage }];
  });
}
// Persist only opaque order references and progress, never wallet pairs, amounts,
// proof/signature material, transaction hashes or session credentials.
export function savePayment(
  store: Pick<Storage, "getItem" | "setItem">,
  key: string,
  p: Payment | null,
  id = p?.id,
) {
  const rows = readPayments(store, key);
  const previous = rows.find((a) => a.id === id);
  if (previous) {
    // A slower poll or late wallet reply must never undo payout progress.
    if (previous.stage === "completed" || previous.stage === "failed") return rows;
    if (!p && previous.stage !== "unknown") return rows;
    if (p && Object.keys(stages).indexOf(previous.stage) >= Object.keys(stages).indexOf(p.stage)) return rows;
  }
  const remaining = rows.filter((a) => a.id !== id);
  if (p) {
    const { id, direction, time, stage } = p;
    remaining.push({ id, direction, time, stage });
  }
  let settled = 0;
  const next = remaining
    .sort((a, b) => b.time - a.time)
    .filter((row) => !["completed", "failed"].includes(row.stage) || ++settled <= 20);
  store.setItem(key, JSON.stringify(next));
  return next;
}
