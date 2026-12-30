import { useState } from "react";
import { OrderError, type Session } from "../lib/orders.ts";
import { verifyReplacement } from "../lib/replacement.ts";
import { useTradingAccount, type Activity } from "./TradingAccount.js";

export function ReceiptRecovery({ s, row }: { s: Session; row: Activity }) {
  const { signing, editHistory } = useTradingAccount();
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, warn] = useState("");
  if (row.status === "replaced")
    return (
      <div className="cat-allowance">
        <a href={"https://bscscan.com/tx/" + row.replacement} target="_blank" rel="noreferrer">查看替代交易</a>
        <small>同一钱包的交易序号已被占用。请核对替代交易的结果，原单不计为成交。</small>
      </div>
    );
  if (row.status !== "pending" && row.status !== "review") return null;
  const paused = row.status === "review";
  async function verify() {
    if (busy || signing) return;
    setBusy(true);
    warn("");
    try {
      const replacement = await verifyReplacement(s, row, input);
      await editHistory(s, { type: "replacement", hash: row.hash, replacement });
    } catch (e) {
      warn(e instanceof OrderError ? e.message : "暂时无法读取链上记录，请检查钱包、网络或交易哈希。");
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="cat-recovery" key={row.status} open={paused}>
      <summary>{paused ? "待核对 · 已暂停自动查询" : "长时间未确认？核对交易"}</summary>
      <div className="cat-out">
        <code>{row.hash}</code>
        <small>{paused ? "恢复查询只会读取原交易的回执。" : "请先在 BscScan 核对。转入待核对会暂停查询并解除本单的操作限制。"}
          原交易仍可能生效，切勿重复提交。此操作不会取消或重发交易。</small>
        <button type="button" disabled={signing || busy} onClick={() => {
          warn("");
          setInput("");
          void editHistory(s, { type: "tracking", hash: row.hash, status: paused ? "pending" : "review" });
        }}>{paused ? "恢复查询原交易" : "我已核对，转入待核对"}</button>
        <label>若钱包已加速或取消，填写替代交易哈希
          <input autoComplete="off" placeholder="0x…" maxLength={66} value={input} disabled={busy}
            onChange={(e) => { setInput(e.target.value); warn(""); }} />
        </label>
        <button type="button" disabled={busy || signing || !input.trim()} onClick={verify}>
          {busy ? "正在核对…" : "核实替代交易"}
        </button>
        {error && <small role="alert">{error}</small>}
      </div>
    </details>
  );
}
