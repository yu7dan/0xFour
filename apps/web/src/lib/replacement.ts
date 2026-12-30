import { isAddressEqual, isHash, type Hash } from "viem";
import { checkAccount, OrderError, reader, type Session } from "./orders.ts";
import type { Activity } from "./history.ts";

// Replacement proves nonce consumption only. Never attribute its transfer, fill or creation to the original.
export async function verifyReplacement(s: Session, row: Activity, input: string): Promise<Hash> {
  const hash = input.trim().toLowerCase();
  if (!isHash(hash) || hash === row.hash.toLowerCase() || BigInt(hash) === 0n)
    throw new OrderError("请填写另一笔 BSC 交易的完整哈希。");
  await checkAccount(s);
  const client = reader(s);
  let nonce = row.nonce;
  if (nonce === undefined) {
    const original = await client.getTransaction({ hash: row.hash }).catch(() => null);
    if (!original || original.hash.toLowerCase() !== row.hash.toLowerCase() || !isAddressEqual(original.from, s.account))
      throw new OrderError("无法核实原交易的序号。请保留原记录，稍后恢复查询。");
    nonce = original.nonce;
  }
  const [tx, receipt, head] = await Promise.all([
    client.getTransaction({ hash }), client.getTransactionReceipt({ hash }), client.getBlockNumber(),
  ]);
  if (!Number.isSafeInteger(nonce) || nonce !== tx.nonce || tx.hash.toLowerCase() !== hash ||
      receipt.transactionHash.toLowerCase() !== hash || !isAddressEqual(tx.from, s.account) ||
      !isAddressEqual(receipt.from, s.account))
    throw new OrderError("交易钱包或交易序号不匹配，不能认定原交易被替代。");
  if (!tx.blockHash || tx.blockHash !== receipt.blockHash || tx.blockNumber !== receipt.blockNumber ||
      head < receipt.blockNumber + 2n)
    throw new OrderError("替代交易还未取得 3 次区块确认，请稍后再查。");
  return hash;
}
