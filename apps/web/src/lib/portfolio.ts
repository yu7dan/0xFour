import {
  erc20Abi,
  formatEther,
  isAddressEqual,
  parseAbi,
  parseEventLogs,
  zeroAddress,
  type Address,
  type TransactionReceipt,
} from "viem";
import { abi, classicEvents, openEvents, core, manager, router, tools, wbnb } from "./bsc.ts";
import { classicSell, pcsQuote, projectTax } from "./classicQuote.ts";
import { defaults, type Asset } from "./funds.ts";
import { currentVenue, reader, type Intent, type Session } from "./orders.ts";

export type Fill = { quantity: string; bnb: string; block: string; index: number };
const wraps = parseAbi([
  "event Deposit(address indexed dst, uint256 wad)",
  "event Withdrawal(address indexed src, uint256 wad)",
]);

// Use net ERC-20 transfers and the venue's actual quote leg, never an estimate or a maximum budget.
export function parseFill(
  receipt: TransactionReceipt,
  account: Address,
  token: Address,
  action: "buy" | "sell",
  tax?: number,
  verifiedCash?: bigint,
): Fill | undefined {
  const buy = action === "buy";
  const { logs, to, from, status } = receipt;
  if (status !== "success" || !to || !isAddressEqual(from, account)) return;
  const transfers = parseEventLogs({ abi: erc20Abi, logs, eventName: "Transfer" });
  let delta = 0n;
  for (const e of transfers) {
    if (!isAddressEqual(e.address, token)) continue;
    if (isAddressEqual(e.args.to, account)) delta += e.args.value;
    if (isAddressEqual(e.args.from, account)) delta -= e.args.value;
  }
  const quantity = buy ? delta : -delta;
  if (quantity <= 0n) return;
  let bnb: bigint;
  if (isAddressEqual(to, manager)) {
    // Curve-side tax is separate from the manager's reported protocol fee.
    if (tax && (!Number.isInteger(tax) || tax < 0 || tax >= 100 || verifiedCash == null)) return;
    const matches = parseEventLogs({
      abi: classicEvents,
      logs,
      eventName: buy ? "TokenPurchase" : "TokenSale",
    }).filter(
      (e) =>
        isAddressEqual(e.address, manager) &&
        isAddressEqual(e.args.account, account) &&
        isAddressEqual(e.args.token, token),
    );
    if (matches.length !== 1) return;
    const { cost, fee, amount } = matches[0]!.args;
    if (amount !== quantity) return;
    const projectFee = (cost * BigInt(tax ?? 0)) / 100n;
    bnb = buy ? cost + fee + projectFee : cost - fee - projectFee;
  } else if (isAddressEqual(to, core)) {
    const matches = parseEventLogs({ abi: openEvents, logs, eventName: "TradeExecuted" }).filter(
      (e) =>
        isAddressEqual(e.address, core) &&
        isAddressEqual(e.args.trader, account) &&
        isAddressEqual(e.args.token, token) &&
        isAddressEqual(e.args.quoteAsset, wbnb) &&
        e.args.isBuy === buy,
    );
    if (matches.length !== 1) return;
    bnb = matches[0]!.args.traderQuoteAmount;
  } else if (isAddressEqual(to, router)) {
    const matches = parseEventLogs({ abi: wraps, logs }).filter(
      (e) =>
        isAddressEqual(e.address, wbnb) &&
        (e.eventName === "Deposit"
          ? buy && isAddressEqual(e.args.dst, router)
          : !buy && isAddressEqual(e.args.src, router)),
    );
    if (matches.length !== 1) return;
    bnb = matches[0]!.args.wad;
  } else return;
  if (bnb <= 0n || (verifiedCash != null && verifiedCash !== bnb)) return;
  return {
    quantity: String(quantity),
    bnb: String(bnb),
    block: String(receipt.blockNumber),
    index: receipt.transactionIndex,
  };
}

// A block balance delta alone may include unrelated payments. It is only an
// independent check on the exact event-derived cash leg, never a cost estimate.
export async function settledFill(
  s: Session,
  receipt: TransactionReceipt,
  token: Address,
  action: "buy" | "sell" | "create",
  tax?: number,
): Promise<Fill | undefined> {
  const side = action === "sell" ? "sell" : "buy";
  const classic = !!receipt.to && isAddressEqual(receipt.to, manager);
  if (action !== "create" && !(classic && tax)) return parseFill(receipt, s.account, token, side, tax);
  if (!parseFill(receipt, s.account, token, side) || receipt.blockNumber < 1n || !receipt.effectiveGasPrice)
    return;
  const c = reader(s);
  const address = s.account;
  const blockNumber = receipt.blockNumber;
  const [before, after, rate] = await Promise.all([
    c.getBalance({ address, blockNumber: blockNumber - 1n }),
    c.getBalance({ address, blockNumber }),
    classic ? projectTax(c, token, side === "buy", blockNumber) : undefined,
  ]);
  if (tax != null && rate !== tax) return;
  const delta = after - before + receipt.gasUsed * receipt.effectiveGasPrice;
  return parseFill(receipt, address, token, side, rate, side === "buy" ? -delta : delta);
}

type Row = { hash: string; action: string; status: string; fill?: Fill; tax?: number };
export function costMessage(rows: Row[]) {
  const active = rows.filter((r) => r.action !== "approve" && r.action !== "revoke" && r.status !== "failed");
  if (active.some((r) => r.status === "pending")) return "交易确认中，盈亏待更新";
  if (active.some((r) => r.status === "review" || r.status === "replaced"))
    return "成本未知 · 请核对原交易及替代交易的实际结果";
  if (active.some((r) => r.status === "unverified")) return "成本未知 · 请先核对未匹配的链上记录";
  if (active.some((r) => r.tax && !r.fill)) return "成本未知 · 有税成交的实际 BNB 收支未能核对";
  if (active.some((r) => r.action === "transfer")) return "成本未知 · 持仓包含转出记录，无法只按买卖计算";
  if (active.some((r) => r.action === "create" && !r.fill))
    return "成本未知 · 发行记录缺少可核对的首购或后续成交";
  if (!active.length) return "成本未知 · 本机没有该代币的买入记录";
  return "成本未知 · 成交记录不完整或与当前余额不符";
}
const positive = (n: string) => typeof n === "string" && /^[1-9]\d{0,77}$/.test(n);
export function position(rows: Row[], balance: bigint) {
  // A zero-presale launch identifies the token but is not itself a trade.
  const trades = rows
    .filter(
      (r) =>
        r.action !== "approve" &&
        r.action !== "revoke" &&
        r.status !== "failed" &&
        !(r.action === "create" && r.status === "confirmed" && !r.fill),
    )
    .map((r) => (r.action === "create" ? { ...r, action: "buy" } : r));
  if (!trades.length || new Set(trades.map((t) => t.hash.toLowerCase())).size !== trades.length) return;
  for (const { status, action, fill: f } of trades) {
    if (
      status !== "confirmed" ||
      (action !== "buy" && action !== "sell") ||
      !f ||
      !positive(f.quantity) ||
      !positive(f.bnb) ||
      !positive(f.block) ||
      !Number.isSafeInteger(f.index) ||
      f.index < 0
    )
      return;
  }
  trades.sort(({ fill: a }, { fill: b }) =>
    a!.block === b!.block ? a!.index - b!.index : BigInt(a!.block) < BigInt(b!.block) ? -1 : 1,
  );
  let quantity = 0n,
    cost = 0n,
    realized = 0n;
  for (const t of trades) {
    const amount = BigInt(t.fill!.quantity),
      cash = BigInt(t.fill!.bnb);
    if (t.action === "buy") {
      quantity += amount;
      cost += cash;
    } else {
      if (amount > quantity) return;
      // Round down the sold cost, carrying the remainder until the last unit is sold.
      const basis = (cost * amount) / quantity;
      realized += cash - basis;
      cost -= basis;
      quantity -= amount;
    }
  }
  if (quantity === balance) return { cost, realized };
}

export async function valueAsset(s: Session, asset: Asset, source?: Intent["source"]) {
  const { token, balance } = asset;
  if (!balance || token === zeroAddress || isAddressEqual(token, wbnb)) return balance;
  const c = reader(s);
  const block = await c.getBlockNumber();
  let output: bigint;
  if (defaults.includes(token)) {
    output = (await pcsQuote(c, token, false, false, balance, block)).output;
  } else {
    // Imported tokens have no trade history. Identify the original venue before
    // using a PCS quote so any applicable project tax is accounted for.
    let origin = source ?? "Classic";
    const venue = await currentVenue(c, token, origin, block).catch((error) => {
      if (source) throw error;
      origin = "OpenFour";
      return currentVenue(c, token, origin, block);
    });
    if (venue === "Classic") output = (await classicSell(c, token, balance, block)).output;
    else if (venue === "OpenFour") {
      const { result } = await c.simulateContract({
        abi,
        account: s.account,
        address: tools,
        blockNumber: block,
        functionName: "estimateSell",
        args: [token, s.account, balance, 0n, "0x"],
      });
      if (result.tokenAmount !== balance) return null;
      output = result.userReceives;
    } else {
      output = (await pcsQuote(c, token, origin === "Classic", false, balance, block)).output;
    }
  }
  return output > 0n ? output : null;
}

export function displayBNB(value: bigint, signed = false) {
  const abs = value < 0n ? -value : value;
  const n = Number(formatEther(abs));
  return (
    (value < 0n ? "−" : signed && value > 0n ? "+" : "") +
    (n > 0 && n < 0.000001 ? n.toExponential(3) : n.toLocaleString("en-US", { maximumSignificantDigits: 7 }))
  );
}
