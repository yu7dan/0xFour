import { ethers } from "ethers";
import type { HealthInfo } from "./api";

const events = new ethers.Interface([
  "event TradeExecuted(address indexed token,address indexed trader,uint256 indexed presetId,bool isBuy,address quoteAsset,address vault,uint256 requestedTokenAmount,uint256 tokenAmount,uint256 curveQuoteAmount,uint256 traderQuoteAmount,uint256 lastPrice,uint256 slippageLimit,uint256 protocolFee,uint256 taxFee,uint256 devFee,uint256 antiSniperFee,uint256 totalRaised,uint256 remainingForSale)",
  "event StealthAnnouncement(address indexed token,address indexed stealthRecipient,bytes ephemeralPubKey,bytes1 indexed viewTag,uint256 tokenAmount)",
  "event Swap(address indexed sender,uint256 amount0In,uint256 amount1In,uint256 amount0Out,uint256 amount1Out,address indexed to)",
  "event Withdrawal(address indexed src,uint256 wad)",
  "event Deposit(address indexed dst,uint256 wad)",
  "event Transfer(address indexed from,address indexed to,uint256 value)",
]);
export interface Quote {
  input: bigint;
  output: bigint;
  fee: bigint;
  sell: boolean;
  at: number;
}
export interface ReviewedTrade extends Quote {
  minimum: bigint;
  bps: bigint;
}
export function reviewTrade(q: Quote, bps: bigint): ReviewedTrade {
  const minimum = (q.output * (10000n - bps)) / 10000n;
  if (q.input <= 0n || minimum <= 0n || bps < 0n || bps >= 10000n)
    throw Error("Invalid trade terms");
  return { ...q, minimum, bps };
}
export function fresh(q: Quote, now: number) {
  return now >= q.at && now - q.at < 60_000;
}

interface TradeContext {
  token: string;
  trader: string;
  pair: string | null;
  oneTime?: string;
  hash: string;
}
export interface TradeFill {
  hash: string;
  spent: bigint;
  unspent: bigint;
  venue: "pool" | "curve";
  received: bigint;
  fee?: bigint;
  gas: bigint;
  block: number;
  oneTime?: string;
  sell: boolean;
}
function check(ok: unknown): asserts ok {
  if (!ok) throw Error("Trade receipt mismatch");
}
const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
export function verifyTrade(
  health: Pick<HealthInfo, "addresses" | "pcsRouter">,
  trade: ReviewedTrade,
  context: TradeContext,
  receipt: Pick<
    ethers.TransactionReceipt,
    "to" | "from" | "hash" | "status" | "blockNumber" | "logs" | "fee"
  > | null,
): TradeFill {
  const { token, trader, pair, oneTime, hash } = context;
  const { sell, input, minimum } = trade;
  const { core, router, wrappedNative } = health.addresses;
  const exchange = pair ? health.pcsRouter : oneTime ? router : core;
  check(
    receipt?.status === 1 &&
      receipt.to &&
      eq(receipt.to, exchange) &&
      eq(receipt.from, trader) &&
      eq(receipt.hash, hash),
  );
  check(!oneTime || (!sell && !pair));
  const logs = receipt.logs;
  const one = (contract: string, name: string) => {
    const event = events.getEvent(name)!;
    const matches = logs.filter(
      (l) => eq(l.address, contract) && l.topics[0] === event.topicHash,
    );
    check(matches.length === 1);
    return events.decodeEventLog(event, matches[0].data, matches[0].topics);
  };
  const wallet = oneTime ? router : trader;
  let tokens: bigint, bnb: bigint, fee: bigint | undefined;
  if (pair) {
    const swap = one(pair, "Swap");
    check(eq(swap.sender, exchange) && eq(swap.to, sell ? exchange : trader));
    // V2 orders the two assets by their numerical addresses.
    const tokenFirst = BigInt(token) < BigInt(wrappedNative);
    const in0 = tokenFirst === sell;
    const amountIn = in0 ? swap.amount0In : swap.amount1In;
    const amountOut = in0 ? swap.amount1Out : swap.amount0Out;
    check(
      (in0 ? swap.amount1In : swap.amount0In) === 0n &&
        (in0 ? swap.amount0Out : swap.amount1Out) === 0n,
    );
    tokens = sell ? amountIn : amountOut;
    bnb = sell ? amountOut : amountIn;
    const native = one(wrappedNative, sell ? "Withdrawal" : "Deposit");
    check(eq(native[0], exchange) && native.wad === bnb);
  } else {
    const fill = one(core, "TradeExecuted");
    check(
      eq(fill.token, token) &&
        eq(fill.trader, wallet) &&
        fill.presetId === 900040001n &&
        fill.isBuy === !sell &&
        fill.slippageLimit === (sell ? minimum : input) &&
        eq(fill.quoteAsset, wrappedNative),
    );
    tokens = fill.tokenAmount;
    bnb = fill.traderQuoteAmount;
    fee =
      BigInt(fill.protocolFee) +
      BigInt(fill.taxFee) +
      BigInt(fill.devFee) +
      BigInt(fill.antiSniperFee);
    check(fill.curveQuoteAmount + (sell ? -fee : fee) === bnb);
    if (oneTime) {
      const note = one(router, "StealthAnnouncement");
      check(
        eq(note.token, token) &&
          eq(note.stealthRecipient, oneTime) &&
          note.tokenAmount === tokens,
      );
    }
  }
  // A buy that reaches graduation can also move reserve tokens into the pool.
  // Match only the transfer to or from the account in this review.
  const transfer = events.getEvent("Transfer")!;
  const moves = logs
    .filter((l) => eq(l.address, token) && l.topics[0] === transfer.topicHash)
    .map((l) => events.decodeEventLog(transfer, l.data, l.topics))
    .filter((t) => eq(sell ? t.from : t.to, wallet));
  check(
    moves.length === 1 &&
      moves[0].value === tokens &&
      (!pair || eq(sell ? moves[0].to : moves[0].from, pair)),
  );
  const spent = sell ? tokens : bnb,
    received = sell ? bnb : tokens;
  check(
    spent > 0n &&
      (sell || pair ? spent === input : spent <= input) &&
      minimum > 0n &&
      received >= minimum,
  );
  return {
    hash,
    spent,
    unspent: input - spent,
    venue: pair ? "pool" : "curve",
    received,
    fee,
    gas: receipt.fee,
    block: receipt.blockNumber,
    oneTime,
    sell,
  };
}
