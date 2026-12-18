import { verifyOrderEvidence } from "@/lib/orderCheck";
import { useState } from "react";
import {
  shortAddr,
  type HealthInfo,
  type TokenDetailResponse,
} from "@/lib/api";
import { publicRecord } from "@/lib/disclosure";
import { KV, Copy, Bnb } from "./UI";

export function PublicRecord({
  detail,
  health,
  zh,
}: {
  detail: TokenDetailResponse;
  health: HealthInfo;
  zh: boolean;
}) {
  const [id, select] = useState("");
  const l = (en: string, cn: string) => (zh ? cn : en);
  const record = publicRecord(detail, id, health.chainId);
  const [check, setCheck] = useState<{
    key: string;
    block: number;
    membership?: boolean;
  }>();
  const key = JSON.stringify(record);
  async function verify() {
    if (!record) return;
    setCheck({ key, block: 0 });
    try {
      const result = await verifyOrderEvidence(health, record);
      setCheck({ key, block: result.block, membership: !!result.inputs });
    } catch {
      setCheck({ key, block: -1 });
    }
  }
  const r = record?.reveal,
    f = record?.expiryRefund;
  function download() {
    if (!record) return;
    const link = document.createElement("a");
    link.href = URL.createObjectURL(
      new Blob([JSON.stringify(record, null, 2)], { type: "application/json" }),
    );
    link.download = "0xFour-public-" + record.commit.id.slice(0, 12) + ".json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 15000);
  }
  return (
    <div className="section">
      <h3>{l("Public order record", "单笔公开记录")}</h3>
      <p>
        {l(
          "The deposit wallet, tier and time are public. Revealing links the budget and recipient to the order.",
          "付款钱包、押金档位和时间公开。揭晓后，预算和接收地址会与订单关联。",
        )}
      </p>
      {detail.token.privacy?.zkEnabled && (
        <p>
          {l(
            "The proof hides your identity secret. Reveals using the same identity in this launch share a public identifier.",
            "证明不会公开身份密钥。同一身份在本项目的多笔揭晓共用一个公开标识，可以相互关联。",
          )}
        </p>
      )}
      {detail.commits.length ? (
        <select
          aria-label={l("Public order", "公开订单")}
          value={id}
          onChange={(e) => select(e.target.value)}
        >
          <option value="">
            {l("Select an on-chain order", "选择一笔链上订单")}
          </option>
          {detail.commits.map((c) => (
            <option key={c.commitId} value={c.commitId}>
              {shortAddr(c.commitId)} · {c.bucketAmount} BNB · #{c.blockNumber}
            </option>
          ))}
        </select>
      ) : (
        <p className="hint">
          {l(
            "Records appear after the first deposit.",
            "首笔认购上链后可查看记录。",
          )}
        </p>
      )}
      {record && (
        <>
          <div className="note section">
            <KV label={l("Deposit", "押金")}>
              <Bnb>{record.commit.depositBnb}</Bnb>
            </KV>
            <KV label={l("Deposit transaction", "认购交易")}>
              <Copy value={record.commit.txHash} />
            </KV>
            {r ? (
              <>
                <KV label={l("Spent", "成交支出")}>
                  <Bnb>{r.spentBnb}</Bnb>
                </KV>
                <KV label={l("Recipient", "接收地址")}>
                  <Copy value={r.recipient} />
                </KV>
                <KV label={l("Tokens received", "获得代币")}>
                  {r.tokens} {detail.token.symbol}
                </KV>
                <KV label={l("Change returned", "退回差额")}>
                  {r.refundAsset === "WBNB" ? (
                    r.refundBnb + " WBNB"
                  ) : (
                    <Bnb>{r.refundBnb}</Bnb>
                  )}
                </KV>
                <KV label={l("Reveal transaction", "揭晓交易")}>
                  <Copy value={r.txHash} />
                </KV>
              </>
            ) : f ? (
              <>
                <KV label={l("Refund", "退款")}>
                  {f.refundAsset === "WBNB" ? (
                    f.refundBnb + " WBNB"
                  ) : (
                    <Bnb>{f.refundBnb}</Bnb>
                  )}
                </KV>
                <KV label={l("Timeout fee", "逾期费用")}>
                  <Bnb>{f.feeBnb}</Bnb>
                </KV>
                <KV label={l("Refund transaction", "退款交易")}>
                  <Copy value={f.txHash} />
                </KV>
              </>
            ) : (
              <KV label={l("Budget and recipient", "预算与接收地址")}>
                {l("Not revealed", "未揭晓")}
              </KV>
            )}
          </div>
          <div className="record-check">
            <button
              className="wide primary"
              disabled={check?.block === 0}
              onClick={verify}
            >
              {l("Verify on-chain", "核对链上记录")}
            </button>
            <p className="hint" role="status">
              {check?.key !== key ? (
                l(
                  "Compare the router state and transaction logs through the configured RPC. No wallet signature needed.",
                  "通过当前 RPC 比对路由合约状态与交易日志，无需钱包签名。",
                )
              ) : check.block === 0 ? (
                l("Checking…", "核对中…")
              ) : check.block < 0 ? (
                l(
                  "Could not confirm. Refresh the market and check your RPC.",
                  "暂时无法确认一致，请刷新行情并检查 RPC。",
                )
              ) : (
                <span className="up">
                  {l(
                    "Router and receipts match at block ",
                    "合约状态与回执一致，核验区块 ",
                  )}
                  #{check.block}
                  {check.membership && (
                    <>
                      <br />
                      {l(
                        "Groth16 membership and recipient verified",
                        "已核验 Groth16 白名单资格与接收地址",
                      )}
                    </>
                  )}
                </span>
              )}
            </p>
          </div>
          <p className="hint">
            {l(
              "JSON contains public events for this order only. Use Portfolio for an encrypted backup.",
              "JSON 只包含这笔订单的公开事件。如需恢复订单，请在资产页加密备份。",
            )}
          </p>
          <button className="wide gray" onClick={download}>
            {l("Download public record", "下载公开记录")}
          </button>
        </>
      )}
    </div>
  );
}
