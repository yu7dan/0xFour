import { useEffect, useState } from "react";
import {
  apiGet,
  type LocalReceipt,
  type HealthInfo,
  type TokenDetailResponse,
} from "@/lib/api";
import { verifyRecord, checkSavedRecord } from "@/lib/orderCheck";
import { publicRecord } from "@/lib/disclosure";
import { KV, Copy, Dialog, Icon, Bnb } from "./UI";

type Result = {
  record: NonNullable<ReturnType<typeof publicRecord>>;
  block: number;
};
export function OrderResult({
  receipt,
  health,
  zh,
  close,
}: {
  receipt: LocalReceipt;
  health: HealthInfo;
  zh: boolean;
  close: () => void;
}) {
  const [result, setResult] = useState<Result>();
  const [error, setError] = useState(false);
  const [attempt, retry] = useState(0);
  const l = (en: string, cn: string) => (zh ? cn : en);
  // Only the public token address goes to the project API. Resolve the
  // order locally and verify amounts, transfers and eligibility on chain.
  const {
    tokenAddress,
    commitId,
    commitHash,
    committer,
    stealthAddress,
    bucketBnb,
    actualSpendBnb,
    minTokensOutWei,
  } = receipt;
  const {
    chainId,
    rpcUrl,
    deployedAt,
    addresses: { router, zkVerifier, wrappedNative },
  } = health;
  useEffect(() => {
    let active = true;
    setError(false);
    setResult(undefined);
    async function load() {
      const detail = await apiGet<TokenDetailResponse>(
        "/api/tokens/" + tokenAddress,
      );
      const record = publicRecord(detail, commitId, chainId);
      if (!record) throw Error("Unavailable");
      checkSavedRecord(
        {
          tokenAddress,
          commitId,
          commitHash,
          committer,
          stealthAddress,
          bucketBnb,
          actualSpendBnb,
          minTokensOutWei,
        },
        record,
      );
      const block = await verifyRecord(health, record, committer);
      if (active) setResult({ record, block });
    }
    load().catch(() => {
      if (active) setError(true);
    });
    return () => {
      active = false;
    };
  }, [
    tokenAddress,
    commitId,
    commitHash,
    committer,
    stealthAddress,
    bucketBnb,
    actualSpendBnb,
    minTokensOutWei,
    attempt,
    chainId,
    rpcUrl,
    deployedAt,
    router,
    zkVerifier,
    wrappedNative,
    health.deployBlock,
  ]);
  const r = result?.record.reveal,
    f = result?.record.expiryRefund;
  const amount = (value: string, asset: string) =>
    asset === "BNB" ? <Bnb>{value}</Bnb> : value + " WBNB";
  return (
    <Dialog
      title={receipt.tokenSymbol + " · " + l("Order result", "订单结果")}
      close={close}
    >
      <KV label={l("Order", "订单")}>
        <Copy value={commitId} />
      </KV>
      {result ? (
        <>
          <div className="receipt-next">
            <strong className="inline">
              <Icon name="shield-check" />
              {r
                ? l("Reveal verified", "已核实揭晓成交")
                : l("Refund verified", "已核实退款")}
            </strong>
            <KV label={l("Deposit", "押金")}>
              <Bnb>{result.record.commit.depositBnb}</Bnb>
            </KV>
            {r && (
              <>
                <KV label={l("Spent incl. fees", "实际支出（含费）")}>
                  <Bnb>{r.spentBnb}</Bnb>
                </KV>
                <KV label={l("Tokens received", "实际获得")}>
                  {r.tokens} {receipt.tokenSymbol}
                </KV>
                <KV label={l("Change", "退回余款")}>
                  {amount(r.refundBnb, r.refundAsset)}
                </KV>
              </>
            )}
            {f && (
              <>
                <KV label={l("Late fee", "逾期扣费")}>
                  <Bnb>{f.feeBnb}</Bnb>
                </KV>
                <KV label={l("Returned", "实际退回")}>
                  {amount(f.refundBnb, f.refundAsset)}
                </KV>
              </>
            )}
          </div>
          {r && (
            <KV label={l("Token recipient", "代币接收地址")}>
              <Copy value={r.recipient} />
            </KV>
          )}
          <KV label={l("Deposit wallet", "原付款钱包")}>
            <Copy value={committer} />
          </KV>
          <KV label={l("Deposit transaction", "认购交易")}>
            <Copy value={result.record.commit.txHash} />
          </KV>
          <KV
            label={
              r
                ? l("Reveal transaction", "揭晓交易")
                : l("Refund transaction", "退款交易")
            }
          >
            <Copy value={(r ?? f)!.txHash} />
          </KV>
          <p>
            {l("Checked at block", "核对区块")} #{result.block} ·{" "}
            {l("Gas excluded", "不含网络费")}
          </p>
        </>
      ) : error ? (
        <>
          <p className="notice" role="alert">
            {l(
              "Results are not verified yet. Wait for the index to sync and check again. This check never resubmits an order.",
              "暂未核实成交明细，请等待数据同步后再查。查询不会再次提交订单。",
            )}
          </p>
          <button className="primary wide" onClick={() => retry((x) => x + 1)}>
            {l("Check again", "重新核对")}
          </button>
        </>
      ) : (
        <p role="status">
          {l(
            "Checking the deposit and settlement on chain…",
            "正在核对链上押金和交易结果…",
          )}
        </p>
      )}
      <button className="gray wide section" onClick={close}>
        {l("Done", "完成")}
      </button>
    </Dialog>
  );
}
