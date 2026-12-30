import {
  createPublicClient,
  custom,
  decodeFunctionData,
  encodeFunctionData,
  erc20Abi,
  getAddress,
  isAddressEqual,
  parseAbi,
  parseEther,
  toHex,
  zeroAddress,
  type PublicClient,
  type CustomTransport,
  type Address,
  type EIP1193Provider,
  type Hash,
  type Hex,
} from "viem";
import { classicBuy, classicSell, pcsQuote } from "./classicQuote.ts";
import { bsc } from "viem/chains";
import { abi, core, factory, helper, manager, router, tools, wbnb } from "./bsc.ts";
import { validAmount, type Venue } from "./spot.ts";
import {
  computePriceImpact,
  quoteCountdown,
  quoteLifetimeMs,
  type PriceImpact,
  type QuotePrice,
} from "./tokenAnalytics.ts";

const trades = parseAbi([
  "function buyTokenAMAP(address token,uint256 funds,uint256 minAmount) payable",
  "function sellToken(address token,uint256 amount,uint256 minFunds)",
  "function buyByBudget(address token,uint256 maxPayAmount,uint256 minAmountOut,uint256 options,bytes proof) payable",
  "function sell(address token,uint256 amount,uint256 minReceiveAmount,uint256 options,bytes proof)",
  "function swapExactETHForTokensSupportingFeeOnTransferTokens(uint256 amountOutMin,address[] path,address to,uint256 deadline) payable",
  "function swapExactTokensForETHSupportingFeeOnTransferTokens(uint256 amountIn,uint256 amountOutMin,address[] path,address to,uint256 deadline)",
]);
export interface Session {
  provider: EIP1193Provider;
  account: Address;
  kind: "browser" | "embedded";
  // Only the selected embedded wallet may supply the one-click trading transport.
  sendTrade?: (tx: { to: Address; data: Hex; value: bigint }) => Promise<Hash>;
}
export interface Intent {
  token: Address;
  source: "Classic" | "OpenFour";
  venue: Venue;
  buy: boolean;
  input: string;
  bps: number;
}
export interface Review extends Intent {
  impact: PriceImpact | null;
  tax?: number;
  fee?: bigint;
  saleData?: Hex;
  saleGasReserve?: bigint;
  account: Address;
  action: "buy" | "sell" | "approve";
  value: bigint;
  spender: Address;
  recipient: Address;
  output: bigint;
  minOut: bigint;
  gasEstimate: bigint;
  created: number;
  data: Hex;
}

// Every preflight produces a new review, even for an unchanged wallet and input.
export function needsImpactConsent(order: Review, accepted?: Review) {
  return order !== accepted && (!order.impact || order.impact.level === "high");
}

export class OrderError extends Error {}
export class InsufficientOrderBnb extends OrderError {}
function requireThat(ok: unknown, message: string): asserts ok {
  if (!ok) throw new OrderError(message);
}
export function withSlippage(amount: bigint, bps: number) {
  requireThat(Number.isInteger(bps) && bps >= 0 && bps <= 500, "滑点需在 0–5% 之间。");
  const min = (amount * BigInt(10000 - bps)) / 10000n;
  requireThat(min > 0n, "订单金额过小。");
  return min;
}

export function reader(s: Session): PublicClient<CustomTransport, typeof bsc> {
  return createPublicClient({ chain: bsc, transport: custom(s.provider, { retryCount: 0 }), cacheTime: 0 });
}
type Client = ReturnType<typeof reader>;
export async function checkAccount(s: Session) {
  const [chain, accounts] = await Promise.all([
    s.provider.request({ method: "eth_chainId" }),
    s.provider.request({ method: "eth_accounts" }),
  ]);
  requireThat(Number(chain) === bsc.id, "请将钱包切换到 BSC 主网。");
  requireThat(accounts[0] && isAddressEqual(accounts[0], s.account), "当前钱包已切换，请重新连接。");
}
const changed = "交易通道或币种已变化，请刷新后重新报价。";
async function checkVenue(client: Client, order: Intent, blockNumber: bigint) {
  const { token, source, venue } = order;
  requireThat(venue !== "Unavailable" && (venue === source || venue === "PCS V2"), changed);
  await currentVenue(client, token, source, blockNumber, venue);
}

// A wallet valuation follows a migration, while a signed order must still match the reviewed venue.
export async function currentVenue(
  client: Client,
  token: Address,
  source: Intent["source"],
  blockNumber: bigint,
  expected?: Venue,
) {
  const read = { abi, blockNumber };
  let graduated = false;
  if (source === "Classic") {
    const info = await client.readContract({
      ...read,
      address: helper,
      functionName: "getTokenInfo",
      args: [token],
    });
    requireThat(info[0] === 2n && info[1] === manager && info[2] === zeroAddress, changed);
    graduated = info[11];
  } else {
    const t = await client.readContract({ ...read, address: core, functionName: "tokens", args: [token] });
    requireThat(t[17] && !t[18] && isAddressEqual(t[3], token) && t[9] === wbnb, changed);
    const phase = await client.readContract({ ...read, address: t[10], functionName: "phase" });
    requireThat(phase === 1 || phase === 3, changed);
    graduated = phase === 3;
  }
  const venue = graduated ? "PCS V2" : source;
  requireThat(!expected || venue === expected, changed);
  if (graduated) {
    const pair = await client.readContract({
      ...read,
      address: factory,
      functionName: "getPair",
      args: [token, wbnb],
    });
    requireThat(pair !== zeroAddress, changed);
    const [a, b] = await client.readContract({ ...read, address: pair, functionName: "getReserves" });
    requireThat(a > 0n && b > 0n, changed);
  }
  return venue;
}

async function quote(
  client: Client,
  o: Intent,
  account: Address,
  blockNumber: bigint,
  now: bigint,
  amount: bigint,
): Promise<{
  impact: PriceImpact | null;
  spender: Address;
  value: bigint;
  output: bigint;
  minOut: bigint;
  data: Hex;
  tax?: number;
  fee?: bigint;
}> {
  const { token, buy, bps, venue } = o;
  const read = { abi, blockNumber };
  const min = (n: bigint) => withSlippage(n, bps);
  // A 1% probe follows the same route, side, trader and block as the order.
  // Only the probe may fail independently. Never substitute a listing price.
  const step = venue === "Classic" && !buy ? 1000000000n : 1n;
  const probe = (amount / 100n / step) * step;
  async function compare<T>(estimate: (n: bigint) => Promise<T>, price: (q: T, n: bigint) => QuotePrice) {
    const [result, small] = await Promise.all([
      estimate(amount),
      probe > 0n ? estimate(probe).catch(() => null) : null,
    ]);
    const reference = small && price(small, probe);
    const impact = reference && (!buy || reference.bnb <= probe)
      ? computePriceImpact(buy, price(result, amount), reference)
      : null;
    return { result, impact };
  }
  if (venue === "Classic") {
    if (buy) {
      const { result, impact } = await compare(
        (n) => classicBuy(client, token, n, blockNumber),
        (q) => ({ bnb: q.value - q.fee, tokens: q.output }),
      );
      const { output: out, value, funds, tax, fee } = result;
      requireThat(value > 0n && funds > 0n && value <= amount, "实际支付超出预算或当前无法买入。");
      return {
        impact,
        spender: manager,
        fee,
        tax,
        value,
        output: out,
        minOut: min(out),
        data: encodeFunctionData({
          abi: trades,
          functionName: "buyTokenAMAP",
          args: [token, funds, min(out)],
        }),
      };
    }
    const { result, impact } = await compare(
      (n) => classicSell(client, token, n, blockNumber),
      (q, n) => ({ bnb: q.gross, tokens: n }),
    );
    const { output: out, gross, tax, fee } = result;
    requireThat(out > 0n, changed);
    return {
      impact,
      spender: manager,
      fee,
      tax,
      value: 0n,
      output: out,
      minOut: min(gross),
      data: encodeFunctionData({ abi: trades, functionName: "sellToken", args: [token, amount, min(gross)] }),
    };
  }
  if (venue === "OpenFour") {
    const { result, impact } = await compare(
      async (n) => {
        const quote = await client.simulateContract({
          ...read,
          account,
          address: tools,
          functionName: buy ? "estimateBuyByBudget" : "estimateSell",
          args: [token, account, n, 0n, "0x"],
        });
        return quote.result;
      },
      (q, n) => ({ bnb: buy ? q.userPays : q.userReceives, tokens: buy ? q.tokenAmount : n }),
    );
    const output = buy ? result.tokenAmount : result.userReceives;
    const data = encodeFunctionData({
      abi: trades,
      functionName: buy ? "buyByBudget" : "sell",
      args: [token, amount, min(output), 0n, "0x"],
    });
    return { impact, spender: core, value: buy ? amount : 0n, output, minOut: min(output), data };
  }
  const { result, impact } = await compare(
    (n) => pcsQuote(client, token, o.source === "Classic", buy, n, blockNumber),
    (q, n) => (buy ? { bnb: n, tokens: q.output } : { bnb: q.output, tokens: n }),
  );
  const { path, output: out, tax } = result;
  requireThat(out, changed);
  const deadline = now + 180n;
  const data = buy
    ? encodeFunctionData({
        abi: trades,
        functionName: "swapExactETHForTokensSupportingFeeOnTransferTokens",
        args: [min(out), path, account, deadline],
      })
    : encodeFunctionData({
        abi: trades,
        functionName: "swapExactTokensForETHSupportingFeeOnTransferTokens",
        args: [amount, min(out), path, account, deadline],
      });
  return { impact, spender: router, tax, value: buy ? amount : 0n, output: out, minOut: min(out), data };
}

export async function balances(session: Session, token: Address) {
  await checkAccount(session);
  const c = reader(session);
  const [bnb, tokens] = await Promise.all([
    c.getBalance({ address: session.account }),
    c.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [session.account] }),
  ]);
  return { bnb, tokens };
}

// Recover the spender from the actual approval, including if the venue has migrated since then.
export async function approvalSnapshot(s: Session, token: Address, hash: Hash) {
  await checkAccount(s);
  const c = reader(s);
  const tx = await c.getTransaction({ hash });
  const mismatch = "无法核对原授权，请先查看链上记录。";
  requireThat(
    tx.hash === hash &&
      tx.to &&
      isAddressEqual(tx.to, token) &&
      isAddressEqual(tx.from, s.account) &&
      tx.blockNumber != null &&
      tx.value === 0n,
    mismatch,
  );
  const call = decodeFunctionData({ abi: erc20Abi, data: tx.input });
  requireThat(call.functionName === "approve", mismatch);
  const [spender, approved] = call.args;
  const venue = isAddressEqual(spender, manager)
    ? ("Classic" as const)
    : isAddressEqual(spender, core)
      ? ("OpenFour" as const)
      : isAddressEqual(spender, router)
        ? ("PCS V2" as const)
        : null;
  requireThat(venue && approved > 0n, mismatch);
  const blockNumber = await c.getBlockNumber();
  requireThat(blockNumber >= tx.blockNumber, mismatch);
  const remaining = await c.readContract({
    address: token,
    abi: erc20Abi,
    functionName: "allowance",
    args: [s.account, spender],
    blockNumber,
  });
  await checkAccount(s);
  return { venue, spender, approved, remaining, blockNumber };
}

async function simulate(c: Client, from: Address, to: Address, data: Hex, value: bigint, approval: boolean) {
  const tx = { account: from, to, data, value };
  const [{ data: answer }, gas, price, balance] = await Promise.all([
    c.call(tx),
    c.estimateGas(tx),
    c.getGasPrice(),
    c.getBalance({ address: from }),
  ]);
  if (approval) requireThat(answer && BigInt(answer) === 1n, "代币未确认授权。");
  if (balance < value + gas * price) throw new InsufficientOrderBnb("BNB 余额不足以支付订单和预估 Gas。");
  return gas * price;
}
export async function prepareOrder(s: Session, o: Intent): Promise<Review> {
  const created = Date.now();
  requireThat(validAmount(o.input), "请输入有效金额。");
  const amount = parseEther(o.input);
  if (!o.buy && o.venue === "Classic")
    requireThat(amount % 1000000000n === 0n, "Classic 卖出数量最多保留 9 位小数。");
  await checkAccount(s);
  const client = reader(s),
    account = s.account,
    token = getAddress(o.token);
  const { number, timestamp } = await client.getBlock();
  await checkVenue(client, o, number);
  const order = await quote(client, o, account, number, timestamp, amount);
  let approval = false;
  if (!o.buy) {
    const [balance, allowance] = await Promise.all([
      client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [account] }),
      client.readContract({
        address: token,
        abi: erc20Abi,
        functionName: "allowance",
        args: [account, order.spender],
      }),
    ]);
    requireThat(balance >= amount, "代币余额不足。");
    approval = allowance < amount;
  }
  const recipient = approval ? token : order.spender;
  const data = approval
    ? encodeFunctionData({
        abi: erc20Abi,
        functionName: "approve",
        args: [order.spender, amount],
      })
    : order.data;
  const gasEstimate = await simulate(client, account, recipient, data, order.value, approval);
  // A sale cannot be simulated on the wallet RPC before allowance exists.
  // Use a disclosed reserve for preflight, then estimate the real sale after approval.
  const saleGasReserve = approval ? 250000n * (await client.getGasPrice()) : 0n;
  if (approval && (await client.getBalance({ address: account })) < gasEstimate + saleGasReserve)
    throw new InsufficientOrderBnb("BNB 不足以支付授权和预留的卖出网络费。");
  await checkAccount(s);
  requireThat(!quoteCountdown(created, Date.now()).expired, "报价已过期，请重新报价。");
  return {
    ...o,
    ...order,
    saleGasReserve,
    saleData: approval ? order.data : undefined,
    data,
    recipient,
    token,
    account,
    action: approval ? "approve" : o.buy ? "buy" : "sell",
    gasEstimate,
    created,
  };
}

// Creation retains an independent, explicit review.
export interface CreationReview {
  action: "create";
  engine?: "OpenFour";
  requestId: string;
  value: bigint;
  data: Hex;
  created: number;
  account: Address;
  recipient: typeof manager | typeof core;
  gasEstimate: bigint;
}
export async function prepareCreation(
  s: Session,
  call: Pick<CreationReview, "requestId" | "value" | "data" | "engine">,
): Promise<CreationReview> {
  await checkAccount(s);
  const recipient = call.engine === "OpenFour" ? core : manager;
  const gasEstimate = await simulate(reader(s), s.account, recipient, call.data, call.value, false);
  await checkAccount(s);
  return {
    ...call,
    action: "create",
    account: s.account,
    recipient,
    created: Date.now(),
    gasEstimate,
  };
}
export async function sendReviewed(
  s: Session,
  r: Review | CreationReview,
  signal: AbortSignal,
  beforeSign?: () => Promise<void>,
): Promise<Hash> {
  const assertFresh = () => {
    signal.throwIfAborted();
    requireThat(
      r.account === s.account && !quoteCountdown(r.created, Date.now()).expired,
      "订单已失效，请重新核对。",
    );
  };
  assertFresh();
  await checkAccount(s);
  const client = reader(s);
  if (r.action === "create")
    requireThat(r.recipient === (r.engine === "OpenFour" ? core : manager), "建币合约不匹配。");
  else await checkVenue(client, r, await client.getBlockNumber());
  await simulate(client, s.account, r.recipient, r.data, r.value, r.action === "approve");
  await checkAccount(s);
  if (beforeSign) await beforeSign();
  assertFresh();
  let hash: Hash;
  if (r.action !== "create") {
    requireThat(s.kind === "embedded" && s.sendTrade, "请使用内置交易钱包。");
    hash = await s.sendTrade({ to: r.recipient, data: r.data, value: r.value });
  } else
    hash = await s.provider.request({
      method: "eth_sendTransaction",
      params: [{ chainId: 56, from: s.account, to: r.recipient, data: r.data, value: toHex(r.value) }],
    });
  requireThat(
    /^0x[0-9a-f]{64}$/i.test(hash) && BigInt(hash) !== 0n,
    "钱包未返回有效交易哈希。请先查看钱包活动，避免重复提交。",
  );
  return hash;
}

// Run once per explicit click. The continuation lives in memory and cannot
// be restarted by a reload, a reconnect or a persisted approval receipt.
export async function executeTrade(
  session: Session,
  order: Review,
  signal: AbortSignal,
  record: (step: Review, hash: Hash) => void | Promise<void>,
) {
  requireThat(session.kind === "embedded" && session.sendTrade, "请使用内置交易钱包。");
  requireThat(
    order.buy || order.output > order.gasEstimate + (order.saleGasReserve ?? 0n),
    "预估网络费超过卖出所得，请调整数量。",
  );
  const hash = await sendReviewed(session, order, signal);
  await record(order, hash);
  if (order.action !== "approve") return;
  const budget = order.created + quoteLifetimeMs - Date.now();
  requireThat(budget > 0, "授权已提交，报价已过期。请重新卖出。");
  const receipt = await reader(session).waitForTransactionReceipt({
    hash,
    pollingInterval: 700,
    timeout: budget,
    confirmations: 1,
  });
  signal.throwIfAborted();
  requireThat(
    receipt.status === "success" &&
      receipt.transactionHash === hash &&
      isAddressEqual(receipt.from, session.account) &&
      receipt.to &&
      isAddressEqual(receipt.to, order.token),
    "授权未确认，已停止卖出。",
  );
  const { token, source, venue, buy, input, bps } = order;
  const sale = await prepareOrder(session, { token, source, venue, buy, input, bps });
  requireThat(
    !buy &&
      order.saleData &&
      sale.action === "sell" &&
      sale.spender === order.spender &&
      sale.tax === order.tax &&
      sale.output >= withSlippage(order.output, bps),
    "授权后行情或额度有变，已停止卖出。",
  );
  if (needsImpactConsent(sale)) {
    requireThat(
      needsImpactConsent(order) &&
        sale.output === order.output &&
        sale.impact?.reference.bnb === order.impact?.reference.bnb &&
        sale.impact?.reference.tokens === order.impact?.reference.tokens,
      "授权后价格影响有变，请重新核对后卖出。",
    );
  }
  requireThat(sale.output > order.gasEstimate + sale.gasEstimate, "预计费用超过所得，已停止卖出。");
  // Submit exactly the original calldata, including its price floor and PCS deadline.
  const original = { ...sale, data: order.saleData, minOut: order.minOut, created: order.created };
  await record(original, await sendReviewed(session, original, signal));
}
