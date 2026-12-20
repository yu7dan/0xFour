import { ethers } from "ethers";
import type { TradeFill, ReviewedTrade } from "@/lib/trade";
import type { TokenItem } from "@/lib/api";
import { Avatar, Bnb, Copy, Dialog, Icon, KV } from "./UI";

type Labels = (en: string, zh: string) => string;
export function TradeTerms({
  trade,
  l,
  token,
  pool,
  full = false,
}: {
  trade: ReviewedTrade;
  l: Labels;
  token: TokenItem;
  pool: boolean;
  full?: boolean;
}) {
  const units = trade.sell ? "BNB" : token.symbol;
  const format = (n: bigint) =>
    full
      ? ethers.formatEther(n)
      : ethers.formatEther(n).replace(/(\.\d{8})\d+$/, "$1…");
  return (
    <>
      <KV
        label={
          trade.sell || pool ? l("Pay", "支付") : l("Max spend", "最多支付")
        }
      >
        {ethers.formatEther(trade.input)} {trade.sell ? token.symbol : "BNB"}
      </KV>
      {full && (
        <KV label={l("Expected", "预计获得")}>
          {format(trade.output)} {units}
        </KV>
      )}
      <KV label={l("Minimum received", "最低获得")}>
        <span title={ethers.formatEther(trade.minimum)}>
          {format(trade.minimum)} {units}
        </span>
      </KV>
      {full && (
        <KV label={l("Slippage tolerance", "滑点上限")}>
          {Number(trade.bps) / 100}%
        </KV>
      )}
      {!pool && (
        <KV label={l("Est. fee included", "预估费用（已计入）")}>
          <Bnb>{format(trade.fee)}</Bnb>
        </KV>
      )}
    </>
  );
}
export function TradeResult({
  fill,
  l,
  token,
  pool,
  close,
  backup,
}: {
  fill: TradeFill;
  l: Labels;
  token: TokenItem;
  pool: boolean;
  close: () => void;
  backup: () => void;
}) {
  return (
    <Dialog
      title={
        fill.sell
          ? l("Sale confirmed", "卖出已确认")
          : l("Purchase confirmed", "买入已确认")
      }
      close={close}
    >
      <div className="receipt-hero">
        <Avatar token={token} chain size={42} />
        <div>
          <strong>
            {token.symbol} · {pool ? "PancakeSwap V2" : "OpenFour"}
          </strong>
          <small>
            {l("Verified at block", "已核对区块")} #{fill.block}
          </small>
        </div>
      </div>
      <section className="note trade-result">
        <KV label={l("Spent", "实际支付")}>
          {ethers.formatEther(fill.spent)} {fill.sell ? token.symbol : "BNB"}
        </KV>
        <KV label={l("Received", "实际获得")}>
          <strong>
            {ethers.formatEther(fill.received)}{" "}
            {fill.sell ? "BNB" : token.symbol}
          </strong>
        </KV>
      </section>
      {fill.unspent > 0n && (
        <KV label={l("Unused budget", "未用预算")}>
          <Bnb>{ethers.formatEther(fill.unspent)}</Bnb>
        </KV>
      )}
      {fill.fee !== undefined && (
        <KV label={l("Trading fee included", "交易费（已计入）")}>
          <Bnb>{ethers.formatEther(fill.fee)}</Bnb>
        </KV>
      )}
      <KV label={l("Swap gas · extra", "兑换网络费（另计）")}>
        <Bnb>{ethers.formatEther(fill.gas)}</Bnb>
      </KV>
      {fill.oneTime && (
        <KV label={l("One-time account", "一次性账户")}>
          <Copy value={fill.oneTime} />
        </KV>
      )}
      <KV label={l("Swap transaction", "兑换交易")}>
        <Copy value={fill.hash} />
      </KV>
      {fill.sell && (
        <p className="hint">
          {l(
            "Any separate approval has its own network fee.",
            "如有单独授权，其网络费另计。",
          )}
        </p>
      )}
      {fill.oneTime && (
        <>
          <p className="hint">
            {l(
              "Back up the new key before changing devices. Open One-time to withdraw or sell.",
              "换机前请备份新密钥。在「一次性」中可提取或卖出。",
            )}
          </p>
          <button className="gray wide" onClick={backup}>
            <Icon name="shield-check" />
            {l("Back up my vault", "备份我的保险库")}
          </button>
        </>
      )}
      <button className="wide primary" onClick={close}>
        {l("Done", "完成")}
      </button>
    </Dialog>
  );
}
