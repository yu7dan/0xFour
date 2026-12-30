import {
  encodeFunctionData,
  erc20Abi,
  getAddress,
  isAddress,
  isAddressEqual,
  keccak256,
  maxUint256,
  parseEventLogs,
  parseUnits,
  toHex,
  zeroAddress,
  encodeAbiParameters,
  type Address,
  type Hash,
  type Hex,
  type TransactionReceipt,
} from "viem";
import { wbnb } from "./bsc.ts";
import { checkAccount, OrderError, reader, type Session } from "./orders.ts";
import { protocolDestination, usdc, usdt } from "./privacyGuard.ts";

export const defaults: Address[] = [zeroAddress, wbnb, usdt, usdc];
export type Asset = { token: Address; symbol: string; decimals: number; balance: bigint };
export type TransferReview = {
  action: "transfer";
  account: Address;
  recipient: Address;
  token: Address;
  symbol: string;
  decimals: number;
  input: string;
  amount: bigint;
  fee: bigint;
  created: number;
};

export function transferAmount(input: string, decimals: number) {
  if (
    !Number.isInteger(decimals) ||
    decimals < 0 ||
    decimals > 77 ||
    input.length > 157 ||
    !/^(0|[1-9]\d*)(\.\d+)?$/.test(input) ||
    (input.split(".")[1]?.length ?? 0) > decimals
  )
    throw new OrderError("请输入准确金额，最多 " + decimals + " 位小数。");
  const amount = parseUnits(input, decimals);
  if (amount <= 0n || amount > maxUint256) throw new OrderError("金额超出范围。");
  return amount;
}
export async function readAsset(s: Session, token: Address): Promise<Asset> {
  const client = reader(s);
  if (token === zeroAddress)
    return { token, symbol: "BNB", decimals: 18, balance: await client.getBalance({ address: s.account }) };
  const contract = { abi: erc20Abi, address: token };
  const [symbol, decimals, balance] = await Promise.all([
    client.readContract({ ...contract, functionName: "symbol" }),
    client.readContract({ ...contract, functionName: "decimals" }),
    client.readContract({ ...contract, functionName: "balanceOf", args: [s.account] }),
  ]);
  if (!symbol.trim() || decimals > 77) throw new OrderError("不支持该代币。");
  return {
    token,
    symbol:
      symbol
        .replace(/[\p{Cc}\p{Cf}]/gu, "")
        .trim()
        .slice(0, 24) || "BEP-20",
    decimals,
    balance,
  };
}
function transferCall(
  token: Address,
  recipient: Address,
  amount: bigint,
): { to: Address; data: Hex; value: bigint } {
  return token === zeroAddress
    ? { to: recipient, data: "0x", value: amount }
    : {
        to: token,
        data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [recipient, amount] }),
        value: 0n,
      };
}
export async function prepareTransfer(
  s: Session,
  asset: Asset,
  destination: string,
  input: string,
): Promise<TransferReview> {
  const address = destination.trim();
  if (
    !isAddress(address) ||
    address === zeroAddress ||
    isAddressEqual(address, s.account) ||
    isAddressEqual(address, asset.token)
  )
    throw new OrderError("请填写有效的其他 BSC 收款地址，不能转给自己或代币合约。");
  const contract = protocolDestination(address);
  if (contract) throw new OrderError(`收款地址是 ${contract}，不能直接转账。`);
  const recipient = getAddress(address);
  const amount = transferAmount(input, asset.decimals);
  await checkAccount(s);
  const { token, symbol, decimals, balance } = await readAsset(s, asset.token);
  if (symbol !== asset.symbol || decimals !== asset.decimals)
    throw new OrderError("代币资料已变更，请重新选择。");
  if (amount > balance) throw new OrderError("可用余额不足。");
  const client = reader(s);
  const tx = { account: s.account, ...transferCall(token, recipient, amount) };
  const [simulation, gas, price, native] = await Promise.all([
    client.call(tx),
    client.estimateGas(tx),
    client.getGasPrice(),
    token === zeroAddress ? balance : client.getBalance({ address: s.account }),
  ]);
  if (
    token !== zeroAddress &&
    simulation.data &&
    simulation.data !== "0x" &&
    simulation.data !== toHex(1n, { size: 32 })
  )
    throw new OrderError("代币合约拒绝了转账。");
  const fee = gas * price;
  if (native < fee + tx.value) throw new OrderError("请留下足够的 BNB 支付网络费。");
  await checkAccount(s);
  return {
    action: "transfer",
    account: s.account,
    recipient,
    token,
    symbol,
    decimals,
    amount,
    input,
    fee,
    created: Date.now(),
  };
}
export async function sendTransfer(s: Session, r: TransferReview, signal: AbortSignal, beforeSign?: () => Promise<void>) {
  function check() {
    signal.throwIfAborted();
    if (s.account !== r.account || Date.now() < r.created || Date.now() - r.created >= 30000)
      throw new OrderError("确认已过期，请重新核对。");
  }
  check();
  const fresh = await prepareTransfer(s, { ...r, balance: 0n }, r.recipient, r.input);
  check();
  if (fresh.amount !== r.amount || fresh.fee > r.fee)
    throw new OrderError("金额或预估网络费变化，请重新核对。");
  const tx = transferCall(fresh.token, fresh.recipient, fresh.amount);
  if (beforeSign) {
    await beforeSign();
    check();
  }
  const hash = await s.provider.request({
    method: "eth_sendTransaction",
    params: [{ chainId: 56, from: s.account, ...tx, value: toHex(tx.value) }],
  });
  if (!/^0x[0-9a-f]{64}$/i.test(hash) || BigInt(hash) === 0n)
    throw new OrderError("钱包未返回有效哈希，请先查看钱包活动。");
  return hash;
}
// Retain the expected transaction fingerprint, not the recipient or raw calldata.
function fingerprint(to: Address, data: Hex, value: bigint) {
  return keccak256(
    encodeAbiParameters([{ type: "address" }, { type: "bytes" }, { type: "uint256" }], [to, data, value]),
  );
}
export function transferId(r: TransferReview) {
  const tx = transferCall(r.token, r.recipient, r.amount);
  return fingerprint(tx.to, tx.data, tx.value);
}
export async function verifiedTransfer(
  s: Session,
  receipt: TransactionReceipt,
  token: string,
  expected?: Hash,
) {
  if (
    !expected ||
    receipt.status !== "success" ||
    !isAddressEqual(receipt.from, s.account) ||
    !isAddress(token)
  )
    return false;
  const tx = await reader(s).getTransaction({ hash: receipt.transactionHash });
  if (
    !tx.to ||
    tx.hash !== receipt.transactionHash ||
    !isAddressEqual(tx.from, s.account) ||
    fingerprint(tx.to, tx.input, tx.value) !== expected
  )
    return false;
  if (token === zeroAddress) return tx.value > 0n && tx.input === "0x";
  return parseEventLogs({ abi: erc20Abi, eventName: "Transfer", logs: receipt.logs }).some((log) => {
    if (!isAddressEqual(log.address, token) || !isAddressEqual(log.args.from, s.account)) return false;
    const call = transferCall(token, log.args.to, log.args.value);
    return fingerprint(call.to, call.data, call.value) === expected;
  });
}
