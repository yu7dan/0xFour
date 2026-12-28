import {
  createPublicClient,
  custom,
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
  tax?: number;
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

export class OrderError extends Error {}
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
  requireThat(graduated === (venue === "PCS V2"), changed);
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
}

async function quote(
  client: Client,
  o: Intent,
  account: Address,
  blockNumber: bigint,
  now: bigint,
): Promise<{ spender: Address; value: bigint; output: bigint; minOut: bigint; data: Hex; tax?: number }> {
  const { token, buy, bps, venue } = o;
  const amount = parseEther(o.input);
  const read = { abi, blockNumber };
  const min = (n: bigint) => withSlippage(n, bps);
  if (venue === "Classic") {
    if (buy) {
      const { output: out, value, funds, tax } = await classicBuy(client, token, amount, blockNumber);
      requireThat(value > 0n && funds > 0n && value <= amount, "实际支付超出预算或当前无法买入。");
      return {
        spender: manager,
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
    const { output: out, gross, tax } = await classicSell(client, token, amount, blockNumber);
    requireThat(out > 0n, changed);
    return {
      spender: manager,
      tax,
      value: 0n,
      output: out,
      minOut: min(gross),
      data: encodeFunctionData({ abi: trades, functionName: "sellToken", args: [token, amount, min(gross)] }),
    };
  }
  if (venue === "OpenFour") {
    const { result } = await client.simulateContract({
      ...read,
      account,
      address: tools,
      functionName: buy ? "estimateBuyByBudget" : "estimateSell",
      args: [token, account, amount, 0n, "0x"],
    });
    const output = buy ? result.tokenAmount : result.userReceives;
    const data = encodeFunctionData({
      abi: trades,
      functionName: buy ? "buyByBudget" : "sell",
      args: [token, amount, min(output), 0n, "0x"],
    });
    return { spender: core, value: buy ? amount : 0n, output, minOut: min(output), data };
  }
  const {
    path,
    output: out,
    tax,
  } = await pcsQuote(client, token, o.source === "Classic", buy, amount, blockNumber);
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
  return { spender: router, tax, value: buy ? amount : 0n, output: out, minOut: min(out), data };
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

async function simulate(c: Client, from: Address, to: Address, data: Hex, value: bigint, approval: boolean) {
  const tx = { account: from, to, data, value };
  const [{ data: answer }, gas, price, balance] = await Promise.all([
    c.call(tx),
    c.estimateGas(tx),
    c.getGasPrice(),
    c.getBalance({ address: from }),
  ]);
  if (approval) requireThat(answer && BigInt(answer) === 1n, "代币未确认授权。");
  requireThat(balance >= value + gas * price, "BNB 余额不足以支付订单和预估 Gas。");
  return gas * price;
}
export async function prepareOrder(s: Session, o: Intent): Promise<Review> {
  requireThat(validAmount(o.input), "请输入有效金额。");
  if (!o.buy && o.venue === "Classic")
    requireThat(parseEther(o.input) % 1000000000n === 0n, "Classic 卖出数量最多保留 9 位小数。");
  await checkAccount(s);
  const client = reader(s),
    account = s.account,
    token = getAddress(o.token);
  const { number, timestamp } = await client.getBlock();
  await checkVenue(client, o, number);
  const order = await quote(client, o, account, number, timestamp);
  let approval = false;
  if (!o.buy) {
    const amount = parseEther(o.input);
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
        args: [order.spender, parseEther(o.input)],
      })
    : order.data;
  const gasEstimate = await simulate(client, account, recipient, data, order.value, approval);
  await checkAccount(s);
  return {
    ...o,
    ...order,
    data,
    recipient,
    token,
    account,
    action: approval ? "approve" : o.buy ? "buy" : "sell",
    gasEstimate,
    created: Date.now(),
  };
}

// Each click can request exactly one wallet signature. Approval never triggers an automatic sale.
export interface CreationReview {
  action: "create";
  requestId: string;
  value: bigint;
  data: Hex;
  created: number;
  account: Address;
  recipient: typeof manager;
  gasEstimate: bigint;
}
export async function prepareCreation(
  s: Session,
  call: Pick<CreationReview, "requestId" | "value" | "data">,
): Promise<CreationReview> {
  await checkAccount(s);
  const gasEstimate = await simulate(reader(s), s.account, manager, call.data, call.value, false);
  await checkAccount(s);
  return {
    ...call,
    action: "create",
    account: s.account,
    recipient: manager,
    created: Date.now(),
    gasEstimate,
  };
}
export async function sendReviewed(
  s: Session,
  r: Review | CreationReview,
  signal: AbortSignal,
): Promise<Hash> {
  const assertFresh = () => {
    signal.throwIfAborted();
    requireThat(
      r.account === s.account && Date.now() >= r.created && Date.now() - r.created < 30000,
      "订单已失效，请重新核对。",
    );
  };
  assertFresh();
  await checkAccount(s);
  const client = reader(s);
  if (r.action === "create") requireThat(r.recipient === manager, "建币合约不匹配。");
  else await checkVenue(client, r, await client.getBlockNumber());
  await simulate(client, s.account, r.recipient, r.data, r.value, r.action === "approve");
  await checkAccount(s);
  assertFresh();
  const hash = await s.provider.request({
    method: "eth_sendTransaction",
    params: [{ chainId: 56, from: s.account, to: r.recipient, data: r.data, value: toHex(r.value) }],
  });
  requireThat(
    /^0x[0-9a-f]{64}$/i.test(hash) && BigInt(hash) !== 0n,
    "钱包未返回有效交易哈希。请先查看钱包活动，避免重复提交。",
  );
  return hash;
}
