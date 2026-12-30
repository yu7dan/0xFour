// Fail-closed ERC-20 allowance revocation (approve(spender, 0)) for known 0xcat trading venues.
// Lets users safely zero out lingering approvals if an approve->sell sequence was interrupted.
import {
  encodeFunctionData,
  erc20Abi,
  getAddress,
  isAddressEqual,
  toHex,
  type Address,
  type Hash,
  type Hex,
} from "viem";
import { core, manager, router } from "./bsc.ts";
import { checkAccount, InsufficientOrderBnb, OrderError, reader, type Session } from "./orders.ts";

export type RevocableVenue = "Classic" | "OpenFour" | "PCS V2";

export interface RevokeReview {
  action: "revoke";
  token: Address;
  spender: Address;
  venue: RevocableVenue;
  symbol?: string;
  previousAllowance: bigint;
  account: Address;
  recipient: Address;
  data: Hex;
  value: 0n;
  gasEstimate: bigint;
  created: number;
}

export function isKnownVenueSpender(spender: Address, venue?: RevocableVenue): boolean {
  if (venue === "Classic") return isAddressEqual(spender, manager);
  if (venue === "OpenFour") return isAddressEqual(spender, core);
  if (venue === "PCS V2") return isAddressEqual(spender, router);
  return isAddressEqual(spender, manager) || isAddressEqual(spender, core) || isAddressEqual(spender, router);
}

export async function prepareRevoke(
  s: Session,
  params: { token: Address; spender: Address; venue: RevocableVenue; symbol?: string },
): Promise<RevokeReview> {
  if (!isKnownVenueSpender(params.spender, params.venue)) {
    throw new OrderError("仅支持撤销已知交易合约（Classic / OpenFour / PCS V2）的授权。");
  }
  await checkAccount(s);
  const client = reader(s);
  const token = getAddress(params.token);
  const spender = getAddress(params.spender);
  const previousAllowance = await client.readContract({
    address: token,
    abi: erc20Abi,
    functionName: "allowance",
    args: [s.account, spender],
  });
  if (previousAllowance === 0n) {
    throw new OrderError("当前剩余授权已为 0，无需撤销。");
  }
  const data = encodeFunctionData({
    abi: erc20Abi,
    functionName: "approve",
    args: [spender, 0n],
  });
  const tx = { account: s.account, to: token, data, value: 0n };
  const [{ data: answer }, gas, price, balance] = await Promise.all([
    client.call(tx),
    client.estimateGas(tx),
    client.getGasPrice(),
    client.getBalance({ address: s.account }),
  ]);
  if (answer && answer !== "0x" && BigInt(answer) !== 1n) {
    throw new OrderError("代币合约拒绝撤销授权模拟。");
  }
  const gasEstimate = gas * price;
  if (balance < gasEstimate) {
    throw new InsufficientOrderBnb("BNB 余额不足以支付撤销授权所需的网络费。");
  }
  await checkAccount(s);
  return {
    action: "revoke",
    token,
    spender,
    venue: params.venue,
    symbol: params.symbol,
    previousAllowance,
    account: s.account,
    recipient: token,
    data,
    value: 0n,
    gasEstimate,
    created: Date.now(),
  };
}

export async function sendRevoke(s: Session, review: RevokeReview, signal: AbortSignal): Promise<Hash> {
  const assertFresh = () => {
    signal.throwIfAborted();
    if (
      !isAddressEqual(review.account, s.account) ||
      Date.now() < review.created ||
      Date.now() - review.created >= 30000
    ) {
      throw new OrderError("撤销核对已过期，请重新读取额度。");
    }
  };
  if (!isKnownVenueSpender(review.spender, review.venue) || !isAddressEqual(review.recipient, review.token)) {
    throw new OrderError("撤销授权参数不匹配。");
  }
  assertFresh();
  await checkAccount(s);
  const client = reader(s);
  await client.call({ account: s.account, to: review.token, data: review.data, value: 0n });
  await checkAccount(s);
  assertFresh();
  const hash =
    s.kind === "embedded" && s.sendTrade
      ? await s.sendTrade({ to: review.token, data: review.data, value: 0n })
      : await s.provider.request({
          method: "eth_sendTransaction",
          params: [{ chainId: 56, from: s.account, to: review.token, data: review.data, value: toHex(0n) }],
        });
  if (!/^0x[0-9a-f]{64}$/i.test(hash) || BigInt(hash) === 0n) {
    throw new OrderError("钱包未返回有效交易哈希，请先检查钱包活动。");
  }
  return hash;
}
