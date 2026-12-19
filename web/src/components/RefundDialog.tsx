import { useState, useRef } from "react";
import { ethers } from "ethers";
import {
  friendlyError,
  shortAddr,
  type LocalReceipt,
  type HealthInfo,
} from "@/lib/api";
import type { DeviceVault } from "@/lib/deviceVault";
import { refundSavedOrder, refundFailed } from "@/lib/orderCheck";
import { refundBreakdown } from "@/lib/lifecycle";
import { Dialog, KV, Bnb, Copy } from "./UI";

export type RefundReview = { receipt: LocalReceipt; fee: bigint };
export function RefundDialog({
  review,
  zh,
  health,
  close,
  getSigner,
  onRefresh,
  vault,
}: {
  review: RefundReview;
  zh: boolean;
  health: HealthInfo;
  close: () => void;
  getSigner: () => Promise<ethers.Signer>;
  onRefresh: () => Promise<void>;
  vault: DeviceVault;
}) {
  const { receipt: r, fee } = review;
  const l = (en: string, cn: string) => (zh ? cn : en);
  const { penalty, refund } = refundBreakdown(
    ethers.parseEther(r.bucketBnb),
    fee,
  );
  const [hash, setHash] = useState("");
  const [paid, setPaid] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  async function claim() {
    if (lock.current || hash || paid) return;
    lock.current = true;
    setBusy(true);
    setError("");
    let sent = "";
    try {
      const signer = await getSigner();
      vault.assertOpen();
      const amount = await refundSavedOrder(health, r, fee, signer, (h) => {
        sent = h;
        setHash(h);
      });
      setPaid(amount);
      try {
        await vault.saveReceipt({ ...r, refunded: true });
      } catch {
        setError(
          l(
            "The local receipt could not be updated. Reopen your vault to sync.",
            "本机记录更新失败，请重新打开保险库核对链上状态。",
          ),
        );
      }
    } catch (e) {
      if (sent) {
        const reverted = await refundFailed(health, sent).catch(() => false);
        setError(
          reverted
            ? l(
                "Transaction reverted. Close and check the order again.",
                "交易已回退，请关闭并重新检查订单。",
              )
            : l(
                "Check this transaction before retrying. The refund is not yet verified.",
                "暂未核实退款。请先核对这笔交易，避免重复提交。",
              ),
        );
      } else if (e instanceof Error && e.message === "Order mismatch") {
        setError(
          l(
            "Order or fee changed. Reopen this order before signing.",
            "订单或费率已变动，请关闭并重新核对。",
          ),
        );
      } else setError(friendlyError(e, zh));
    } finally {
      await onRefresh().catch(() => {});
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <Dialog
      title={
        paid
          ? l("Refund confirmed", "退款已确认")
          : l("Review refund", "核对退款")
      }
      close={close}
    >
      <KV label={l("Project", "项目")}>{r.tokenSymbol}</KV>
      <KV label={l("Order", "订单")}>
        <Copy value={r.commitId} />
      </KV>
      <KV label={l("Deposit wallet", "原付款钱包")}>
        {shortAddr(r.committer)}
      </KV>
      <KV label={l("Deposit", "押金")}>
        <Bnb>{r.bucketBnb}</Bnb>
      </KV>
      {paid ? (
        <KV label={l("Returned", "实际退回")}>{paid}</KV>
      ) : (
        <>
          <KV
            label={l("Late fee", "逾期扣费") + " · " + Number(fee) / 100 + "%"}
          >
            <Bnb>{ethers.formatEther(penalty)}</Bnb>
          </KV>
          <KV label={l("Estimated refund", "预计退回")}>
            <Bnb>{ethers.formatEther(refund)}</Bnb>
          </KV>
          <p>
            {l(
              "The rate at execution applies. Gas is separate. Wallets rejecting BNB receive WBNB.",
              "按交易执行时费率计算，网络费另计。原钱包拒收 BNB 时将改退 WBNB。",
            )}
          </p>
        </>
      )}
      {hash && (
        <KV label={l("Transaction", "退款交易")}>
          <Copy value={hash} />
        </KV>
      )}
      {error && (
        <p role="alert" className="notice">
          {error}
        </p>
      )}
      {busy && !paid && (
        <p role="status">
          {hash
            ? l("Waiting for confirmation…", "等待链上确认…")
            : l("Check your wallet…", "请核对钱包请求…")}
        </p>
      )}
      {paid || hash || error ? (
        <button className="gray wide" onClick={close}>
          {l("Close", "关闭")}
        </button>
      ) : (
        <button className="primary wide" disabled={busy} onClick={claim}>
          {l("Confirm refund", "确认退款")}
        </button>
      )}
    </Dialog>
  );
}
