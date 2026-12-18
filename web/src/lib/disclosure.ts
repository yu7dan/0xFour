import type { TokenDetailResponse } from "./api";

// Deliberately no LocalReceipt parameter. Derive each public field from a
// project event, even when the connected account owns the selected order.
export function publicRecord(
  detail: TokenDetailResponse,
  id: string,
  chainId: number,
) {
  const c = detail.commits.find((c) => c.commitId === id);
  if (!c || !detail.token.privacy) return null;
  const r = detail.reveals.find((r) => r.commitId === id);
  const f = detail.refunds.find((f) => f.commitId === id);
  if (r && f) return null;
  return {
    format: "0xFour-public-order-v1",
    chainId,
    token: detail.token.address,
    router: detail.token.privacy.authorizedRouter,
    commit: {
      id: c.commitId,
      hash: c.commitHash,
      depositBnb: c.bucketAmount,
      txHash: c.txHash,
      blockNumber: c.blockNumber,
    },
    reveal: r
      ? {
          txHash: r.txHash,
          recipient: r.stealthRecipient,
          spentBnb: r.quoteSpent,
          tokens: r.tokensBought,
          refundAsset: r.refundAsset ?? "BNB",
          refundBnb: r.quoteRefunded,
        }
      : null,
    expiryRefund: f
      ? {
          txHash: f.txHash,
          refundAsset: f.refundAsset ?? "BNB",
          refundBnb: f.refundedAmount,
          feeBnb: f.penaltyAmount,
        }
      : null,
  };
}
