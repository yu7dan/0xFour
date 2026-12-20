import { useState } from "react";
import { revealCalendar } from "@/lib/terms";
import { ethers } from "ethers";
import { fmtCountdown, LocalReceipt, TokenItem } from "@/lib/api";
import { OrderStatus, refundBreakdown, scheduleTime } from "@/lib/lifecycle";
import { Bnb, Icon, KV } from "./UI";

export const orderLabel = (state: OrderStatus, zh: boolean) =>
  ({
    checking: ["Checking on-chain status", "正在核对链上状态"],
    declined: ["Wallet request declined", "已取消钱包请求"],
    reverted: ["Deposit reverted", "押金交易已回退"],
    unconfirmed: ["Not confirmed on chain", "链上尚未确认"],
    unavailable: ["Status unavailable · retrying", "暂时无法核实，正在重试"],
    waiting: ["Waiting for reveal", "等待揭晓"],
    reveal: ["Reveal now", "现在揭晓"],
    refund: ["Refund available", "可申请退款"],
    soldOut: ["Sold out · refund after deadline", "已售罄，揭晓截止后可退款"],
    revealed: ["Revealed", "已揭晓"],
    refunded: ["Refunded", "已退款"],
  })[state][zh ? 1 : 0];

export function OrderInfo({
  state,
  receipt,
  privacy,
  penaltyBps,
  now,
  wallOffset,
  zh,
}: {
  state: OrderStatus;
  receipt: LocalReceipt;
  privacy: TokenItem["privacy"];
  penaltyBps?: bigint;
  now: number;
  wallOffset: number;
  zh: boolean;
}) {
  const [downloaded, setDownloaded] = useState(false);
  if (!privacy) return null;
  const waiting = state === "waiting";
  if (waiting || state === "reveal" || state === "soldOut") {
    const due = waiting ? privacy.commitEnd : privacy.revealEnd;
    const time = (ts: number) => scheduleTime(ts, wallOffset, zh);
    return (
      <div className="order-info">
        <div className="between">
          <span className="inline">
            <Icon name="clock-3" />
            {waiting
              ? zh
                ? "揭晓开始"
                : "Reveal opens"
              : state === "soldOut"
                ? zh
                  ? "退款开放"
                  : "Refund opens"
                : zh
                  ? "揭晓截止"
                  : "Reveal closes"}
          </span>
          <strong>
            {now >= due
              ? zh
                ? "等待新区块"
                : "Awaiting block"
              : fmtCountdown(due, now)}
          </strong>
        </div>
        <div className="time-strip">
          {waiting && (
            <span>
              {zh ? "开始" : "Opens"} <b>{time(privacy.commitEnd)}</b>
            </span>
          )}
          <span>
            {state === "soldOut"
              ? zh
                ? "可退款"
                : "Refunds"
              : zh
                ? "截止"
                : "Closes"}{" "}
            <b>{time(privacy.revealEnd)}</b>
          </span>
        </div>
        <small>
          {wallOffset !== 0
            ? zh
              ? "本机预计时间 · 快进分叉会改变实际时间"
              : "Est. local time · advancing the fork changes these times"
            : zh
              ? "本机时区 · 以区块时间为准"
              : "Local time · block time decides"}
        </small>
        {penaltyBps !== undefined && (
          <LateCost bucket={receipt.bucketBnb} bps={penaltyBps} zh={zh} />
        )}
        {waiting && now < privacy.commitEnd && (
          <button
            className="remind"
            type="button"
            onClick={() => {
              const wall = Math.floor(Date.now() / 1000);
              if (privacy.revealEnd - wallOffset <= wall) return;
              const data = revealCalendar(
                privacy.commitEnd,
                privacy.revealEnd,
                wallOffset,
                wall,
                crypto.randomUUID(),
                zh,
              );
              const link = document.createElement("a");
              link.href = URL.createObjectURL(
                new Blob([data], { type: "text/calendar;charset=utf-8" }),
              );
              link.download = "0xfour-reveal.ics";
              link.click();
              setDownloaded(true);
              setTimeout(() => URL.revokeObjectURL(link.href), 10000);
            }}
          >
            <Icon name="bell" /> {zh ? "下载日历提醒" : "Download reminder"} ·
            .ics
          </button>
        )}
        {waiting && downloaded && (
          <p className="calendar-help" role="status">
            {zh
              ? "请打开下载的文件并导入日历。仅含平台名称和时间，提醒取决于日历设置。订单完成后可手动删除。"
              : "Open the file and import it into your calendar. Only the app name and times are included. Alerts depend on calendar settings. Remove the event after completion."}
          </p>
        )}
      </div>
    );
  }
  if (state !== "refund") return null;
  if (penaltyBps === undefined)
    return (
      <p>
        {zh
          ? "暂时无法读取逾期扣费，请稍后重试。"
          : "Unable to load the late fee. Retrying…"}
      </p>
    );
  const { penalty, refund } = refundBreakdown(
    ethers.parseEther(receipt.bucketBnb),
    penaltyBps,
  );
  return (
    <>
      <KV
        label={
          (zh ? "逾期扣费" : "Late fee") +
          " · " +
          Number(penaltyBps) / 100 +
          "%"
        }
      >
        <Bnb>{ethers.formatEther(penalty)}</Bnb>
      </KV>
      <KV label={zh ? "退回原钱包" : "Back to deposit wallet"}>
        <Bnb>{ethers.formatEther(refund)}</Bnb>
      </KV>
      <p>
        {zh
          ? "若钱包拒收 BNB，将改退 WBNB。"
          : "Wallets that reject BNB receive WBNB instead."}
      </p>
    </>
  );
}

export function LateCost({
  bucket,
  bps,
  zh,
}: {
  bucket: string;
  bps: bigint;
  zh: boolean;
}) {
  const { penalty, refund } = refundBreakdown(ethers.parseEther(bucket), bps);
  return (
    <div className="late-cost">
      {zh
        ? "逾期按当前费率扣除 "
        : "At the current rate, missing the deadline costs "}
      <b>{ethers.formatEther(penalty)} BNB</b>
      {zh ? "，可退 " : ". Refund "}
      <b>{ethers.formatEther(refund)} BNB</b>
    </div>
  );
}
