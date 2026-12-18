import { useRef, useState } from "react";
import { ethers } from "ethers";
import { HealthInfo, friendlyError, shortAddr } from "@/lib/api";
import { scheduleTime } from "@/lib/lifecycle";
import {
  refundFailed,
  lookupOrder,
  canRefund,
  submitRefund,
  type CheckedOrder,
} from "@/lib/orderCheck";
import { Bnb, Copy, Icon, KV } from "./UI";

export function RecoverOrder({
  health,
  zh,
  account,
  onConnect,
  getSigner,
  onRefresh,
  offset,
  blockTs,
  offline,
  open,
}: {
  health: HealthInfo | null;
  zh: boolean;
  account: string;
  onConnect: () => void;
  getSigner: () => Promise<ethers.Signer>;
  onRefresh: () => Promise<void>;
  offset: number;
  blockTs: number;
  offline: boolean;
  open: (address: string) => void;
}) {
  const [input, setInput] = useState("");
  const [order, setOrder] = useState<CheckedOrder>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState("");
  const [paid, setPaid] = useState("");
  const lock = useRef(false);
  const l = (en: string, cn: string) => (zh ? cn : en);
  async function check() {
    if (!health || offline || lock.current) return;
    lock.current = true;
    setBusy(true);
    setOrder(undefined);
    setError("");
    try {
      const fresh = await lookupOrder(health, input.trim());
      if (fresh.status !== 3) {
        setPaid("");
        if (sent && (await refundFailed(health, sent))) setSent("");
      }
      setOrder(fresh);
    } catch {
      setError(
        l(
          "Could not verify a single deposit on this network. Check the original transaction hash and try again.",
          "未能在当前网络核实单笔认购，请检查原始交易哈希后重试。",
        ),
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function refund() {
    if (
      !order ||
      !health ||
      offline ||
      lock.current ||
      sent ||
      !canRefund(order, account)
    )
      return;
    lock.current = true;
    setBusy(true);
    setError("");
    let broadcast = false;
    try {
      const signer = await getSigner();
      const result = await submitRefund(health, order, signer, (hash) => {
        broadcast = true;
        setSent(hash);
      });
      setPaid(result);
      await onRefresh();
    } catch (e) {
      setError(
        broadcast
          ? l(
              "Transaction submitted. Check its status before retrying.",
              "交易已发送，请先复查链上状态。",
            )
          : e instanceof Error && e.message === "Order mismatch"
            ? l(
                "Order or fee changed. Check again before signing.",
                "订单或费率发生变化，请重新查询后再签名。",
              )
            : friendlyError(e, zh),
      );
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const status = order?.status;
  const pending = status === 1 && !paid;
  const expired = order && order.now >= order.revealEnd;
  const format = (value: bigint) => <Bnb>{ethers.formatEther(value)}</Bnb>;
  return (
    <div className="panel recover">
      <span className="pill sealed">
        <Icon name="history" />
        {l("On-chain lookup", "链上查询")}
      </span>
      <h2>{l("Find a sealed order", "找回认购订单")}</h2>
      <p>
        {l(
          "Paste the deposit transaction hash from your wallet. You can check the order and reclaim an expired deposit without unlocking your vault.",
          "粘贴钱包里的认购交易哈希，无需解锁保险库即可查询订单和申请逾期退款。",
        )}
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          check();
        }}
      >
        <label htmlFor="deposit-hash">
          {l("Deposit transaction hash", "认购交易哈希")}
        </label>
        <div className="row">
          <input
            id="deposit-hash"
            placeholder="0x…"
            autoComplete="off"
            spellCheck={false}
            value={input}
            disabled={busy}
            onChange={(e) => {
              setInput(e.target.value);
              setOrder(undefined);
              setSent("");
              setPaid("");
              setError("");
            }}
          />
          <button
            type="submit"
            className="primary"
            disabled={
              busy ||
              offline ||
              !health ||
              !ethers.isHexString(input.trim(), 32)
            }
          >
            <Icon name="search" />
            {busy ? l("Checking…", "处理中…") : l("Check", "查询")}
          </button>
        </div>
      </form>
      {offline && (
        <p role="alert">
          {l("Reconnect to verify this deposit.", "请联网后再核验订单。")}
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {order && (
        <div className="section">
          <div className="between">
            <button className="gray" onClick={() => open(order.token)}>
              {order.symbol}
              <Icon name="arrow-up-right" />
            </button>
            <strong className="up" role="status">
              {paid || status === 3
                ? l("Refunded", "已退款")
                : status === 2
                  ? l("Revealed", "已揭晓")
                  : expired
                    ? l("Refund available", "可申请退款")
                    : l("Pending reveal", "尚未揭晓")}
            </strong>
          </div>
          <KV label={l("Deposit wallet", "原付款钱包")}>
            <Copy value={order.committer} />
          </KV>
          <KV label={l("Deposit", "押金")}>{format(order.amount)}</KV>
          <KV label={l("Verified at block", "核验区块")}>
            #{order.checkedBlock}
          </KV>
          {pending && (
            <>
              <KV label={l("Reveal deadline", "揭晓截止")}>
                {scheduleTime(order.revealEnd, offset, zh)}
              </KV>
              <KV
                label={l("Late fee", "逾期费") + " · " + order.fee / 100 + "%"}
              >
                {format(order.penalty)}
              </KV>
              <KV label={l("Estimated refund", "预计退款")}>
                {format(order.net)}
              </KV>
              {expired ? (
                <>
                  <p>
                    {l(
                      "The original wallet receives BNB, or WBNB if it rejects BNB. The contract uses the fee at execution. Your wallet also pays gas.",
                      "退回原付款钱包，拒收 BNB 时改退 WBNB。以执行时的合约费率为准，钱包另付网络费。",
                    )}
                  </p>
                  {!account ? (
                    <button className="primary wide" onClick={onConnect}>
                      {l("Connect wallet", "连接钱包")}
                    </button>
                  ) : !canRefund(order, account) ? (
                    <p className="error">
                      {l("Reconnect the deposit wallet", "请切换到原付款钱包")}{" "}
                      {shortAddr(order.committer)}
                    </p>
                  ) : (
                    <button
                      className="primary wide"
                      disabled={busy || !!sent || offline}
                      onClick={refund}
                    >
                      {l("Request refund", "申请退款")}
                    </button>
                  )}
                </>
              ) : (
                <p>
                  {blockTs >= order.revealEnd
                    ? l(
                        "The deadline has passed. Check again to confirm your refund.",
                        "已过截止时间，请重新查询退款状态。",
                      )
                    : l(
                        "To reveal before the deadline, restore your encrypted backup. A transaction hash cannot recover the secret or one-time key.",
                        "截止前若要揭晓，请恢复加密备份。交易哈希无法找回揭晓秘密或一次性密钥。",
                      )}
                </p>
              )}
            </>
          )}
          {sent && (
            <KV label={l("Refund transaction", "退款交易")}>
              <Copy value={sent} />
            </KV>
          )}
          {paid && <KV label={l("Returned", "实际退回")}>{paid}</KV>}
        </div>
      )}
      <p className="hint">
        {l(
          "The RPC provider sees the query. Never paste a private key or a recovery phrase.",
          "RPC 服务商能看到查询。切勿粘贴私钥或助记词。",
        )}
      </p>
    </div>
  );
}
