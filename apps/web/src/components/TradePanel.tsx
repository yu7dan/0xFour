import React, { useEffect, useRef, useState } from "react";
import { formatEther, formatUnits, parseEther, parseUnits, type Address, type Hash } from "viem";
import type { TradeBalances, TradeQuote, TradeSide, TradingClient } from "@0xfour/sdk/trading";
import { explorerTx, fmtCompactNum, shortAddr } from "../lib/marketApi.js";
import { Icon, KV } from "./UI.js";

const BUY_PRESETS = ["0.002", "0.005", "0.01", "0.05"];
const SELL_PCTS = [25, 50, 75, 100];
const SLIPPAGE_OPTIONS = [50, 100, 300, 500]; // bps: 0.5%, 1%, 3%, 5%

export function TradePanel({
  trading,
  token,
  symbol,
  vaultPhase,
  graduated,
  chainId,
  walletAddr,
  walletChainId,
  onConnect,
  onTraded,
  notify,
  zh,
}: {
  trading: TradingClient;
  token: Address;
  symbol: string;
  vaultPhase: string;
  graduated: boolean;
  chainId: number;
  walletAddr: Address | null;
  walletChainId?: number | null;
  onConnect: () => void;
  onTraded: () => void;
  notify: (msg: string, tone?: "ok" | "err") => void;
  zh: boolean;
}) {
  const l = (en: string, cn: string) => (zh ? cn : en);

  const [side, setSide] = useState<TradeSide>("buy");
  const [amountInput, setAmountInput] = useState("0.005");
  const [slippageBps, setSlippageBps] = useState(100);
  const [balances, setBalances] = useState<TradeBalances | null>(null);
  const [quote, setQuote] = useState<TradeQuote | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [quoteErr, setQuoteErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState("");
  const [lastTx, setLastTx] = useState<Hash | null>(null);

  const [quoteTick, setQuoteTick] = useState(0);

  const quoteEpochRef = useRef(0);
  const execEpochRef = useRef(0);

  const isDisabledPhase =
    vaultPhase === "MigratePending" ||
    vaultPhase === "Migrating" ||
    vaultPhase === "Terminal" ||
    vaultPhase === "SoldOut" ||
    vaultPhase === "Created";

  const expectedVenueLabel =
    graduated || vaultPhase === "Migrated"
      ? l("PancakeSwap V2 Pool", "PancakeSwap V2 流动性池")
      : l("OpenFour Bonding Curve", "OpenFour 内盘联合曲线");

  // Reset side/input on token switch
  useEffect(() => {
    setSide("buy");
    setAmountInput("0.005");
  }, [token]);

  // Reset quote & abort pending ops on token/wallet/chain/phase change
  useEffect(() => {
    quoteEpochRef.current += 1;
    execEpochRef.current += 1;
    setQuote(null);
    setQuoteErr("");
    setStage("");
    setBusy(false);
    setLastTx(null);
  }, [token, vaultPhase, graduated, walletAddr, walletChainId, trading]);

  // Fetch connected wallet BNB + token balances
  useEffect(() => {
    let cancelled = false;
    if (!walletAddr) {
      setBalances(null);
      return;
    }
    trading
      .getBalances(token, walletAddr)
      .then((b) => {
        if (!cancelled) setBalances(b);
      })
      .catch(() => {
        if (!cancelled) setBalances(null);
      });
    return () => {
      cancelled = true;
    };
  }, [trading, token, walletAddr, lastTx]);

  // Live debounced quoting with strict stale-quote invalidation
  useEffect(() => {
    const epoch = ++quoteEpochRef.current;
    setQuote(null);
    setQuoteErr("");

    if (isDisabledPhase) return;
    const raw = amountInput.trim();
    if (!raw || Number(raw) <= 0 || !Number.isFinite(Number(raw))) return;

    let amountInWei: bigint;
    try {
      amountInWei = side === "buy" ? parseEther(raw) : parseUnits(raw, 18);
    } catch {
      setQuoteErr(l("Enter a valid numeric amount.", "请输入有效数值。"));
      return;
    }
    if (amountInWei <= 0n) return;

    const timer = window.setTimeout(() => {
      setQuoting(true);
      trading
        .quote({
          token,
          side,
          amountInWei,
          slippageBps,
          trader: walletAddr ?? undefined,
        })
        .then((q) => {
          if (epoch !== quoteEpochRef.current) return;
          setQuote(q);
          setQuoteErr("");
        })
        .catch((err) => {
          if (epoch !== quoteEpochRef.current) return;
          setQuote(null);
          setQuoteErr(err instanceof Error ? err.message : l("Quote unavailable", "暂时无法获取报价"));
        })
        .finally(() => {
          if (epoch === quoteEpochRef.current) setQuoting(false);
        });
    }, 280);

    return () => window.clearTimeout(timer);
  }, [trading, token, side, amountInput, slippageBps, walletAddr, vaultPhase, graduated, isDisabledPhase, quoteTick]);

  function applySellPercent(pctVal: number) {
    if (!balances || balances.tokenWei <= 0n) return;
    const amt = pctVal === 100 ? balances.tokenWei : (balances.tokenWei * BigInt(pctVal)) / 100n;
    const formatted = formatUnits(amt, 18);
    // Keep up to 6 decimal places cleanly without losing dust on 100%
    setAmountInput(pctVal === 100 ? formatted : Number(formatted).toFixed(6).replace(/\.?0+$/, ""));
  }

  async function handleTrade() {
    if (busy || isDisabledPhase) return;
    if (!walletAddr) {
      onConnect();
      return;
    }
    if (walletChainId != null && walletChainId !== chainId) {
      notify(l(`Switch wallet to chain ${chainId} first.`, `请先将钱包切换至链 ${chainId}。`), "err");
      return;
    }
    if (!quote) {
      notify(l("Wait for live quote before executing.", "请先等待实时报价生成。"), "err");
      return;
    }

    const epoch = ++execEpochRef.current;
    setBusy(true);
    setStage(l("Preparing swap...", "准备提交交易..."));
    try {
      const res = await trading.execute(quote, {
        expectedAccount: walletAddr,
        onStage: (st) => {
          if (epoch !== execEpochRef.current) return;
          if (st === "approving") setStage(l("Approving exact token amount in wallet...", "请在钱包中确认精确数量代币授权..."));
          if (st === "signing") setStage(l("Please confirm the swap in your wallet...", "请在钱包中确认买卖交易..."));
          if (st === "confirming") setStage(l("Broadcast on-chain — waiting for confirmation...", "交易已广播，等待链上确认..."));
        },
      });
      if (epoch !== execEpochRef.current) return;
      setLastTx(res.hash);
      setQuote(null);
      setQuoteTick((v) => v + 1);
      notify(
        l(
          `${side === "buy" ? "Buy" : "Sell"} confirmed (${shortAddr(res.hash)})`,
          `🎉 ${side === "buy" ? "买入" : "卖出"}已链上确认（${shortAddr(res.hash)}）`
        ),
        "ok"
      );
      onTraded();
      window.setTimeout(() => onTraded(), 4000);
    } catch (err) {
      if (epoch !== execEpochRef.current) return;
      const code = (err as { code?: string })?.code;
      if (code === "staleQuote" || code === "venueChanged") {
        setQuote(null);
        setQuoteTick((v) => v + 1);
      }
      notify(err instanceof Error ? err.message : l("Trade failed", "交易失败"), "err");
    } finally {
      if (epoch === execEpochRef.current) {
        setBusy(false);
        setStage("");
      }
    }
  }

  if (isDisabledPhase) {
    return (
      <div className="stack" style={{ gap: 10 }}>
        <div style={{ padding: 12, borderRadius: 10, background: "var(--warm)", color: "var(--gold)", fontSize: 13, lineHeight: 1.55 }}>
          <b>{l("Trading temporarily paused for liquidity migration", "流动性迁移/过渡阶段暂不可交易")}</b>
          <div style={{ marginTop: 4, fontSize: 12 }}>
            {l(
              `Current vault phase: ${vaultPhase}. Once migration completes on PancakeSwap V2, live trading resumes automatically here.`,
              `当前金库状态：${vaultPhase}。迁移至 PancakeSwap V2 完成后将自动恢复本页交易。`
            )}
          </div>
        </div>
      </div>
    );
  }

  const outFormatted = quote
    ? side === "buy"
      ? `${fmtCompactNum(Number(formatUnits(quote.expectedOutWei, 18)), 4)} $${symbol}`
      : `${Number(formatEther(quote.expectedOutWei)).toFixed(6)} BNB`
    : "—";

  const minOutFormatted = quote
    ? side === "buy"
      ? `${fmtCompactNum(Number(formatUnits(quote.minOutWei, 18)), 4)} $${symbol}`
      : `${Number(formatEther(quote.minOutWei)).toFixed(6)} BNB`
    : "—";

  return (
    <div className="stack" style={{ gap: 12 }}>
      <div className="between" style={{ fontSize: 12.5 }}>
        <span className="muted">{l("Active venue", "当前交易场所")}</span>
        <span className="pill live">{expectedVenueLabel}</span>
      </div>

      {/* Buy / Sell switch */}
      <div className="tabs">
        <button
          type="button"
          disabled={busy}
          className={side === "buy" ? "selected" : ""}
          onClick={() => {
            setSide("buy");
            setAmountInput("0.005");
          }}
        >
          {l(`Buy $${symbol}`, `买入 $${symbol}`)}
        </button>
        <button
          type="button"
          disabled={busy}
          className={side === "sell" ? "selected" : ""}
          onClick={() => {
            setSide("sell");
            setAmountInput("");
          }}
        >
          {l(`Sell $${symbol}`, `卖出 $${symbol}`)}
        </button>
      </div>

      {/* Amount input + balance */}
      <div>
        <div className="between" style={{ marginBottom: 4 }}>
          <label>{side === "buy" ? l("Pay (BNB)", "支付金额 (BNB)") : l(`Sell ($${symbol})`, `卖出数量 ($${symbol})`)}</label>
          {balances && (
            <small>
              {l("Bal", "余额")}:{" "}
              {side === "buy"
                ? `${Number(formatEther(balances.nativeWei)).toFixed(4)} BNB`
                : `${fmtCompactNum(Number(formatUnits(balances.tokenWei, 18)), 2)} $${symbol}`}
            </small>
          )}
        </div>
        <input
          disabled={busy}
          value={amountInput}
          onChange={(e) => setAmountInput(e.target.value)}
          placeholder={side === "buy" ? "0.005" : "1000"}
          inputMode="decimal"
        />

        <div className="row" style={{ gap: 6, marginTop: 8, flexWrap: "wrap" }}>
          {side === "buy"
            ? BUY_PRESETS.map((v) => (
                <button
                  key={v}
                  type="button"
                  disabled={busy}
                  className="gray mini"
                  onClick={() => setAmountInput(v)}
                >
                  {v} BNB
                </button>
              ))
            : SELL_PCTS.map((p) => (
                <button
                  key={p}
                  type="button"
                  disabled={busy || !balances || balances.tokenWei <= 0n}
                  className="gray mini"
                  onClick={() => applySellPercent(p)}
                >
                  {p}%
                </button>
              ))}
        </div>
      </div>

      {/* Slippage selector */}
      <div className="between" style={{ gap: 8 }}>
        <small>{l("Max slippage", "最大滑点")}</small>
        <div className="row" style={{ gap: 4 }}>
          {SLIPPAGE_OPTIONS.map((bps) => (
            <button
              key={bps}
              type="button"
              disabled={busy}
              className={slippageBps === bps ? "primary mini" : "gray mini"}
              onClick={() => setSlippageBps(bps)}
            >
              {(bps / 100).toFixed(bps % 100 === 0 ? 0 : 1)}%
            </button>
          ))}
        </div>
      </div>

      {/* Live Quote Summary */}
      <div style={{ padding: 10, borderRadius: 10, background: "var(--soft)", fontSize: 12.5 }} className="stack">
        <KV label={l("Estimated output", "预计获得")}>
          {quoting ? l("Quoting...", "报价计算中...") : outFormatted}
        </KV>
        <KV label={l("Min received", "最低到账（含滑点）")}>{minOutFormatted}</KV>
        {quote && quote.feeWei > 0n && (
          <KV label={l("Protocol fee", "协议手续费")}>
            {Number(formatEther(quote.feeWei)).toFixed(6)} BNB
          </KV>
        )}
        {side === "sell" && (
          <small style={{ color: "var(--muted)" }}>
            {l("Uses exact-amount ERC-20 approval (never unlimited).", "卖出采用精确数量授权，绝不请求无限额度授权。")}
          </small>
        )}
      </div>

      {quoteErr && (
        <small style={{ color: "var(--bad)" }}>{quoteErr}</small>
      )}

      {stage && (
        <div style={{ padding: 10, borderRadius: 10, background: "var(--tint)", color: "var(--accent)", fontSize: 12.5 }}>
          {stage}
        </div>
      )}

      {lastTx && (
        <div style={{ padding: 10, borderRadius: 10, background: "var(--gBg)", color: "var(--good)", fontSize: 12.5 }}>
          {l("Last confirmed tx", "最新成交交易")}:{" "}
          <a href={explorerTx(lastTx, chainId)} target="_blank" rel="noreferrer" style={{ textDecoration: "underline" }}>
            {shortAddr(lastTx)}
          </a>
        </div>
      )}

      <button
        type="button"
        className="primary wide"
        style={{ marginTop: 2 }}
        disabled={busy || (Boolean(walletAddr) && (!quote || quoting))}
        onClick={() => void handleTrade()}
      >
        <Icon name="chart-candlestick" size={16} />
        {!walletAddr
          ? l("Connect Wallet to Trade", "连接钱包交易")
          : busy
            ? l("Executing swap...", "交易执行中...")
            : side === "buy"
              ? l(`Buy $${symbol}`, `确认买入 $${symbol}`)
              : l(`Sell $${symbol}`, `确认卖出 $${symbol}`)}
      </button>

      {side === "sell" && (
        <small style={{ lineHeight: 1.5 }}>
          {l(
            "Privacy tip: if selling from a freshly claimed 0-BNB address, fund its gas from an exchange or unrelated wallet — never from your original deposit wallet.",
            "隐私提示：如使用全新领币地址卖出，请从交易所或其他独立钱包转入极少量 Gas BNB，切勿从原认购钱包转入 Gas。"
          )}
        </small>
      )}
    </div>
  );
}
