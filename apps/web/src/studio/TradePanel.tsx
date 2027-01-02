import { useId, useState } from "react";
import { formatEther, parseEther, zeroAddress } from "viem";
import { Icon } from "../components/UI";
import { validAmount, type Listing } from "../lib/spot";
import { demoBalance, demoPrice } from "./AssetPreview";
import "./holdings.css";

type Props = { row: Listing; startSell: boolean };

export function TradePanel({ row, startSell }: Props) {
  return <Simulation key={`${row.address}-${startSell}`} row={row} startSell={startSell} />;
}

function Simulation({ row, startSell }: Props) {
  const [buy, setBuy] = useState(!startSell);
  const [amount, setAmount] = useState("");
  const [confirmed, confirm] = useState<bigint>();
  const id = useId();
  const pay = buy ? "BNB" : row.symbol;
  const receive = buy ? row.symbol : "BNB";
  const balance = demoBalance(buy ? zeroAddress : row.address);
  const price = demoPrice(row);
  const input = validAmount(amount) ? parseEther(amount) : 0n;
  const output = price && input > 0n && input <= balance
    ? buy ? input * 10n ** 18n / price : input * price / 10n ** 18n
    : 0n;
  let error = "";
  if (!price) error = "暂无有效演示报价，无法模拟交易。";
  else if (!balance) error = `没有 ${pay} 模拟持仓，无法卖出。`;
  else if (amount && !input) error = "请输入大于零的十进制数，最多 18 位小数。";
  else if (input > balance) error = `超出 ${pay} 模拟余额。`;
  else if (input && !output) error = `预计获得不足 0.000000000000000001 ${receive}，请增加数量。`;

  function change(value: string) {
    setAmount(value);
    confirm(undefined);
  }
  function direction(next: boolean) {
    if (next === buy) return;
    setBuy(next);
    change("");
  }

  return (
    <form className="trade-panel studio-simulation" aria-label="模拟交易" onSubmit={(event) => {
      event.preventDefault();
      if (confirmed) change("");
      else if (output > 0n) confirm(output);
    }}>
      <header className="trade-head">
        <div>
          <span className="eyebrow">
            <Icon name="chart-candlestick" size={15} />
            交易终端
          </span>
          <h3>{row.symbol} / BNB</h3>
        </div>
        <span className="trade-state">演示</span>
      </header>
      <div className="trade-tabs" role="group" aria-label="交易方向">
        <button type="button" aria-pressed={buy} onClick={() => direction(true)}>
          买入
        </button>
        <button type="button" aria-pressed={!buy} onClick={() => direction(false)}>
          卖出
        </button>
      </div>
      <label className="amount-label" htmlFor={id}>
        {buy ? "支付" : "卖出数量"}
        <span>模拟余额 {formatEther(balance)} {pay}</span>
      </label>
      <div className="amount-input">
        <input
          id={id}
          autoComplete="off"
          aria-invalid={!!error}
          aria-describedby={error ? `${id}-error` : undefined}
          inputMode="decimal"
          placeholder="0.00"
          value={amount}
          onChange={(e) => change(e.target.value)}
          aria-label={buy ? "买入金额" : "卖出数量"}
        />
        <b>{pay}</b>
      </div>
      <div className="trade-quick">
        {buy ? ["0.01", "0.05", "0.1"].map(value => (
          <button type="button" key={value} onClick={() => change(value)}>{value} BNB</button>
        )) : [25, 50, 75, 100].map(percent => (
          <button type="button" key={percent} disabled={!balance}
            onClick={() => change(formatEther(balance * BigInt(percent) / 100n))}>{percent}%</button>
        ))}
      </div>
      {error && <p id={`${id}-error`} role="alert">{error}</p>}
      <dl className="trade-facts">
        <div>
          <dt>演示单价</dt>
          <dd>{price ? `${formatEther(price)} BNB` : "—"}</dd>
        </div>
        <div>
          <dt>预计获得</dt>
          <dd>{output > 0n ? formatEther(output) : "—"} {receive}</dd>
        </div>
      </dl>
      <div role="status">
        {confirmed && `模拟${buy ? "买入" : "卖出"}已确认。支付 ${amount} ${pay}，确认时预计获得 ${formatEther(confirmed)} ${receive}。未发起真实交易。`}
      </div>
      <button className="simulate-order" type="submit" disabled={!output}>
        <Icon name={confirmed ? "refresh-cw" : "check"} size={17} />
        {confirmed ? "再模拟一笔" : "模拟确认"}
      </button>
      <p className="trade-note">按演示单价估算，未计入手续费和滑点。无需签名，不会发起真实交易或更改余额。</p>
    </form>
  );
}
