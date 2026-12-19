import { AbiCoder } from "ethers/abi";
import { keccak256 } from "ethers/crypto";
import { hexlify, parseEther } from "ethers/utils";

// Isolated exercise with a single virtual participant. All amounts use 18
// decimals. Exercise fees are a fixed illustration, never a protocol quote.
const one = 10n ** 18n;
const min = (x: bigint, y: bigint) => (x < y ? x : y);
export const tiers = ["0.01", "0.05", "0.1", "0.5", "1", "2"].map((x) =>
  parseEther(x),
);
export const fee = (value: bigint) => (value * 50n) / 10000n;
export const startingBalance = 3n * one;
export type Curve = {
  sale: bigint;
  fixed: bigint;
  floor: bigint;
  end: bigint;
  cap: bigint;
};
export function decimal(input: string) {
  if (!/^(?:\d{1,78}(?:\.\d{0,18})?|\.\d{1,18})$/.test(input)) return 0n;
  return parseEther(input);
}
export function spot(c: Curve, sold: bigint) {
  if (sold < 0n || sold > c.sale) throw Error("supply");
  return sold <= c.fixed
    ? c.floor
    : c.floor + ((c.end - c.floor) * (sold - c.fixed)) / (c.sale - c.fixed);
}
// See ZeroXFourHybridCurveModule._quoteRange. Each part rounds separately.
export function quote(c: Curve, from: bigint, to: bigint, buy: boolean) {
  if (from < 0n || to > c.sale || to < from) throw Error("range");
  const divide = (x: bigint, y: bigint) => (x + (buy ? y - 1n : 0n)) / y;
  const flat =
    from < c.fixed ? divide((min(to, c.fixed) - from) * c.floor, one) : 0n;
  const bond = from > c.fixed ? from : c.fixed;
  return (
    flat +
    (to > bond
      ? divide((to - bond) * (spot(c, bond) + spot(c, to)), 2n * one)
      : 0n)
  );
}
export function buy(c: Curve, sold: bigint, budget: bigint, capped: boolean) {
  let hi = capped ? min(c.cap, c.sale - sold) : c.sale - sold,
    lo = 0n;
  while (lo < hi) {
    const n = (hi + lo + 1n) / 2n;
    const cost = quote(c, sold, sold + n, true);
    if (cost + fee(cost) <= budget) lo = n;
    else hi = n - 1n;
  }
  if (!lo || (lo < 100n * one && lo < c.sale - sold)) return null;
  const cost = quote(c, sold, sold + lo, true);
  return { tokens: lo, cost, fee: fee(cost), paid: cost + fee(cost) };
}
export type Order = {
  token: string;
  recipient: string;
  budget: bigint;
  minimum: bigint;
  salt: string;
  bucket: bigint;
  commitment: string;
};
export function commitHash(o: Omit<Order, "commitment" | "bucket">) {
  return keccak256(
    AbiCoder.defaultAbiCoder().encode(
      ["address", "address", "uint256", "uint256", "bytes32"],
      [o.token, o.recipient, o.budget, o.minimum, o.salt],
    ),
  );
}
export function seal(token: string, budget: bigint, minimum: bigint): Order {
  const bucket = tiers.find((n) => n >= budget);
  if (!bucket || budget <= 0n || minimum <= 0n) throw Error("order");
  const order = {
    token,
    budget,
    minimum,
    recipient: hexlify(crypto.getRandomValues(new Uint8Array(20))),
    salt: hexlify(crypto.getRandomValues(new Uint8Array(32))),
  };
  return { ...order, bucket, commitment: commitHash(order) };
}
export type Fill = {
  kind: "reveal" | "buy" | "sell" | "community";
  tokens: bigint;
  cost: bigint;
  fee: bigint;
  paid: bigint;
};
export type Book = {
  phase:
    | "commit"
    | "sealed"
    | "reveal"
    | "settled"
    | "expired"
    | "refunded"
    | "trading"
    | "graduated";
  token: string;
  balance: bigint;
  holding: bigint;
  raised: bigint;
  sold: bigint;
  order?: Order;
  fills: Fill[];
  gated: boolean;
  eligible: boolean;
};
export function launch(gated: boolean): Book {
  return {
    phase: "commit",
    token: hexlify(crypto.getRandomValues(new Uint8Array(20))),
    balance: startingBalance,
    holding: 0n,
    raised: 0n,
    sold: 0n,
    fills: [],
    gated,
    eligible: !gated,
  };
}
export type Action =
  | { kind: "seal"; order: Order }
  | { kind: "buy"; budget: bigint }
  | { kind: "sell"; tokens: bigint }
  | {
      kind:
        | "community"
        | "admit"
        | "advance"
        | "reveal"
        | "expire"
        | "refund"
        | "open";
    };
export function next(c: Curve, b: Book, action: Action): Book {
  const o = b.order;
  const record = (fill: Fill): Book => {
    const sign = fill.kind === "sell" ? -1n : 1n;
    const sold = b.sold + sign * fill.tokens;
    const mine = fill.kind !== "community";
    const deposit = fill.kind === "reveal" ? o!.bucket : 0n;
    return {
      ...b,
      phase:
        sold === c.sale
          ? "graduated"
          : fill.kind === "reveal"
            ? "settled"
            : "trading",
      balance: b.balance + deposit - (mine ? sign * fill.paid : 0n),
      holding: b.holding + (mine ? sign * fill.tokens : 0n),
      sold,
      raised: b.raised + sign * fill.cost,
      fills: [fill, ...b.fills],
    };
  };
  if (action.kind === "admit" && b.phase === "commit" && b.gated)
    return { ...b, eligible: true };
  if (action.kind === "seal" && b.phase === "commit" && b.eligible) {
    const order = action.order,
      est = buy(c, b.sold, order.budget, true);
    if (
      order.token !== b.token ||
      order.bucket !== tiers.find((n) => n >= order.budget) ||
      order.bucket > b.balance ||
      order.minimum <= 0n ||
      !est ||
      order.minimum > est.tokens ||
      commitHash(order) !== order.commitment
    )
      throw Error("order");
    return { ...b, phase: "sealed", order, balance: b.balance - order.bucket };
  }
  if (action.kind === "advance" && b.phase === "sealed")
    return { ...b, phase: "reveal" };
  if (b.phase === "reveal" && o) {
    if (action.kind === "expire") return { ...b, phase: "expired" };
    if (action.kind === "reveal") {
      const receipt = buy(c, b.sold, o.budget, true);
      if (
        !receipt ||
        receipt.tokens < o.minimum ||
        commitHash(o) !== o.commitment ||
        o.token !== b.token
      )
        throw Error("reveal");
      return record({ ...receipt, kind: "reveal" });
    }
  }
  if (action.kind === "refund" && b.phase === "expired" && o)
    return {
      ...b,
      phase: "refunded",
      balance: b.balance + o.bucket - (o.bucket * 200n) / 10000n,
    };
  if (
    action.kind === "open" &&
    (b.phase === "settled" || b.phase === "refunded")
  )
    return { ...b, phase: "trading" };
  if (b.phase === "trading") {
    if (action.kind === "buy" && action.budget <= b.balance) {
      const fill = buy(c, b.sold, action.budget, false);
      if (fill) return record({ ...fill, kind: "buy" });
    }
    if (
      action.kind === "sell" &&
      action.tokens > 0n &&
      action.tokens <= b.holding
    ) {
      const cost = min(
        b.raised,
        quote(c, b.sold - action.tokens, b.sold, false),
      );
      if (cost > 0n)
        return record({
          kind: "sell",
          tokens: action.tokens,
          cost,
          fee: fee(cost),
          paid: cost - fee(cost),
        });
    }
    if (action.kind === "community") {
      const cost = quote(c, b.sold, c.sale, true);
      return record({
        kind: "community",
        tokens: c.sale - b.sold,
        cost,
        fee: fee(cost),
        paid: cost + fee(cost),
      });
    }
  }
  throw Error("Invalid transition");
}
