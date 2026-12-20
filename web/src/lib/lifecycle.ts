import type { LocalReceipt, TokenItem } from "./api";

export type Route =
  | "markets"
  | "token"
  | "launch"
  | "vault"
  | "orders"
  | "lookup"
  | "creator"
  | "invalid";
export function parseRoute(hash: string): { view: Route; address: string } {
  const token = /^#\/token\/(0x[\da-f]{40})$/i.exec(hash);
  if (token) return { view: "token", address: token[1].toLowerCase() };
  const view =
    hash === "#/portfolio/lookup"
      ? "lookup"
      : hash === "#/portfolio/launches"
        ? "creator"
        : hash === "#/portfolio/orders"
          ? "orders"
          : hash === "#/portfolio"
            ? "vault"
            : hash === "#/create"
              ? "launch"
              : !hash || hash === "#" || hash === "#/markets"
                ? "markets"
                : "invalid";
  return { view, address: "" };
}
export function projectLink(address: string) {
  return "#/token/" + address.toLowerCase();
}
export type OrderStatus =
  | "checking"
  | "unconfirmed"
  | "declined"
  | "reverted"
  | "unavailable"
  | "waiting"
  | "reveal"
  | "refund"
  | "revealed"
  | "refunded"
  | "soldOut";
export type ChainOrder = {
  status: number;
  token: string;
  committer: string;
  commitHash: string;
  bucketAmount: bigint;
};
export type StatusMap = Record<string, number | undefined>;
export function verifiedStatus(r: LocalReceipt, onChain: ChainOrder) {
  if (Number(onChain.status) === 0) return 0;
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  return same(r.committer, onChain.committer) &&
    same(r.tokenAddress, onChain.token) &&
    same(r.commitHash, onChain.commitHash)
    ? Number(onChain.status)
    : -1;
}
export function orderStatus(
  status: number | undefined,
  privacy: TokenItem["privacy"] | undefined,
  block: number,
): OrderStatus {
  if (status === undefined) return "checking";
  if (status === 0) return "unconfirmed";
  if (status === -2) return "reverted";
  if (status === -3) return "declined";
  if (status === 2) return "revealed";
  if (status === 3) return "refunded";
  if (status !== 1 || !privacy || !block) return "unavailable";
  if (block >= privacy.revealEnd) return "refund";
  if (privacy.lifecyclePhase === 3) return "soldOut";
  return block < privacy.commitEnd ? "waiting" : "reveal";
}
export function refundBreakdown(bucket: bigint, bps: bigint) {
  if (bucket <= 0n || bps < 0n || bps > 10000n)
    throw Error("Invalid refund terms");
  const penalty = (bucket * bps) / 10000n;
  return { penalty, refund: bucket - penalty };
}
export function getOrderTasks(
  receipts: LocalReceipt[],
  tokens: TokenItem[],
  statuses: StatusMap,
  block: number,
) {
  const lookup = new Map(tokens.map((t) => [t.address.toLowerCase(), t]));
  // Refunds have no countdown. Surface a window opening soon before
  // undated tasks, without ever suggesting a reveal before its block.
  const rank = { reveal: 0, refund: 2, waiting: 3, soldOut: 4 };
  return receipts
    .flatMap((receipt) => {
      const token = lookup.get(receipt.tokenAddress.toLowerCase());
      const state = orderStatus(
        statuses[receipt.commitId],
        token?.privacy,
        block,
      );
      if (
        !token?.privacy ||
        !(
          state === "reveal" ||
          state === "waiting" ||
          state === "refund" ||
          state === "soldOut"
        )
      )
        return [];
      return [
        {
          receipt,
          token,
          state,
          deadline:
            state === "waiting"
              ? token.privacy.commitEnd
              : token.privacy.revealEnd,
          priority:
            state === "waiting" && token.privacy.commitEnd - block <= 300
              ? 1
              : rank[state],
        },
      ];
    })
    .sort((a, b) => a.priority - b.priority || a.deadline - b.deadline);
}

// Preserve a stable clock between ten-second fork blocks. Reset the
// projection after a time jump, a chain rollback or a device clock change.
export function clockProjection(
  previous: { block: number; offset: number } | null,
  block: number,
  local: number,
) {
  const observed = block - local;
  if (
    previous &&
    block >= previous.block &&
    Math.abs(observed - previous.offset) <= 12
  ) {
    return { block, offset: previous.offset };
  }
  return { block, offset: observed };
}

// Project future deadlines onto the device clock for time-shifted demo forks.
// Eligibility always uses the latest confirmed block, never this display value.
export function scheduleTime(
  timestamp: number,
  wallOffset: number,
  zh: boolean,
) {
  return new Date((timestamp - wallOffset) * 1000).toLocaleString(
    zh ? "zh-CN" : "en-GB",
    {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    },
  );
}

// The relayer may have mined a transaction even when its HTTP reply is lost.
// Check independently before and after every user-initiated submission.
export async function reconcileReveal(
  read: () => Promise<OrderStatus>,
  send: () => Promise<void>,
) {
  const inspect = async (): Promise<OrderStatus> => {
    try {
      return await read();
    } catch {
      return "unavailable";
    }
  };
  const before = await inspect();
  if (before !== "reveal")
    return { state: before, attempted: false, error: undefined };
  let error: unknown;
  try {
    await send();
  } catch (e) {
    error = e;
  }
  return { state: await inspect(), attempted: true, error };
}

// An unresolved draft may have reached the router even if the wallet
// disconnected before returning a hash. Don't silently place a replacement.
export function unresolvedDeposits(
  receipts: LocalReceipt[],
  statuses: StatusMap,
) {
  return receipts.filter(
    (r) =>
      r.commitId === r.commitHash &&
      !r.declined &&
      ![1, 2, 3, -2].includes(statuses[r.commitId] ?? 0),
  );
}
