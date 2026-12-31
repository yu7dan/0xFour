import { useEffect, useState } from "react";
import { draftKey } from "../lib/issueDraft.ts";
import { reader, type Session } from "../lib/orders.ts";
import { assessWalletHygiene } from "../lib/privacyGuard.ts";
import { historyKey as privateHistoryKey, readPayments } from "../lib/privateHistory.ts";
import { useTradingAccount } from "./TradingAccount.js";
import { Icon } from "./UI.js";

export function PrivacyGuard({
  s,
  balanceWei,
  openPrivate,
}: {
  s: Session;
  balanceWei?: bigint;
  openPrivate?: () => void;
}) {
  const { activities, history, signing, accountWallets = [] } = useTradingAccount();
  const [gasPrice, setGasPrice] = useState<bigint>();
  const [privateCount, setPrivateCount] = useState(0);
  const [hasDraft, setHasDraft] = useState(false);

  useEffect(() => {
    function syncPayments() {
      try {
        setPrivateCount(readPayments(localStorage, privateHistoryKey(s.account)).length);
      } catch {
        setPrivateCount(0);
      }
    }
    syncPayments();
    window.addEventListener("storage", syncPayments);
    window.addEventListener("cat-payments-updated", syncPayments);
    try {
      setHasDraft(!!sessionStorage.getItem(draftKey(s.account)));
    } catch {
      setHasDraft(false);
    }
    return () => {
      window.removeEventListener("storage", syncPayments);
      window.removeEventListener("cat-payments-updated", syncPayments);
    };
  }, [s.account, activities.length]);

  useEffect(() => {
    if (signing) return;
    let alive = true;
    reader(s)
      .getGasPrice()
      .then((price) => {
        if (alive) setGasPrice(price);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [s, signing]);

  const report = assessWalletHygiene({
    balanceWei,
    gasPriceWei: gasPrice,
    activities,
    historySaved: history.saved,
    privateOrderCount: privateCount,
    hasIssueDraft: hasDraft,
    siblingCount: Math.max(1, accountWallets.length),
  });
  const checks = balanceWei === undefined ? report.checks.filter((c) => c.id !== "gas") : report.checks;
  const concerns = checks.filter((c) => c.status !== "ok").length;

  return (
    <details className="cat-panel cat-hygiene" aria-label="隐私隔离与安全体检">
      <summary className="cat-line">
        <b><Icon name="lock-keyhole" /> 隐私与风控体检</b>
        <small className={concerns ? "cat-warn-text" : ""}>
          {concerns ? `${concerns} 项需留意` : balanceWei === undefined ? "余额待核对" : `${checks.length} 项正常`}
          <Icon name="chevron-down" size={14} />
        </small>
      </summary>
      <div className="cat-hygiene-metrics">
        <div>
          <small>{report.gasGwei ? `BSC Gas ≈ ${report.gasGwei} Gwei` : "燃料储备 · 估算"}</small>
          <b
            className={
              report.gasStatus === "ready"
                ? "cat-good"
                : report.gasStatus === "tight"
                  ? "cat-warn-text"
                  : "cat-bad"
            }
          >
            {balanceWei === undefined ? "余额待核对" : report.gasStatus === "empty"
              ? "需充值 BNB"
              : `约 ${Math.min(report.estimatedSwaps, 999)}${report.estimatedSwaps > 999 ? "+" : ""} 次操作`}
          </b>
        </div>
        <div>
          <small>本地存储范围</small>
          <b>{report.localFootprint.historyMode === "device" ? "本机未加密" : "仅本标签页"}</b>
        </div>
        <div>
          <small>隐私订单引用</small>
          <b>{report.localFootprint.privateOrderCount} 条（不存地址）</b>
        </div>
      </div>

        <div className="cat-hygiene-list">
          {checks.map((c) => (
            <div key={c.id} className={"cat-hygiene-item cat-hygiene-" + c.status}>
              <Icon
                name={
                  c.status === "ok"
                    ? "circle-check"
                    : c.status === "warn"
                      ? "triangle-alert"
                      : "info"
                }
                size={15}
              />
              <div>
                <b>{c.label}</b>
                <small>{c.detail}</small>
              </div>
            </div>
          ))}
        </div>


      <details className="cat-hygiene-details">
        <summary>普通转账 vs Hinkal 隐私充提对比</summary>
        <div className="cat-compare">
          <div>
            <b>普通收款 / 转出</b>
            <small>链上直接可见双方地址与金额；无额外协议费；即时到账；适用任意 BEP-20。</small>
          </div>
          <div>
            <b>Hinkal 隐私充提</b>
            <small>
              切断链上直接收付边（Hinkal 飞地仍可见双方地址）；需额外协议费与等待出款；仅限 BSC 主网原生
              BNB；失败绝不自动回退公开转账。
            </small>
          </div>
        </div>
        {openPrivate && (
          <button type="button" className="cat-hygiene-link" onClick={openPrivate}>
            前往隐私转账面板 <Icon name="arrow-right" size={13} />
          </button>
        )}
      </details>
    </details>
  );
}
