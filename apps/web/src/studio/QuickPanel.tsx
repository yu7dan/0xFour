import { useMemo } from "react";
import { formatEther, formatUnits, zeroAddress, type Address } from "viem";
import { useWalletAssets } from "../components/Assets";
import { Face, fmt, short, Star, type Watch } from "../components/SpotShared";
import { useTradingAccount } from "../components/TradingAccount";
import { Icon } from "../components/UI";
import type { Asset } from "../lib/funds";
import type { Session } from "../lib/orders";
import type { Listing } from "../lib/spot";
import "./holdings.css";

type Props = {
  watch: Watch;
  rows: Listing[];
  pick: (address: Address) => void;
  login: () => void;
  demo?: { native: bigint; held: { row: Listing; balance: bigint; value: bigint | null }[] };
};

function NativeBalance({ balance }: { balance: bigint | null | undefined }) {
  return (
    <a className="native-balance" href="#/wallet">
      <Icon name="wallet" />
      <span className="grow"><b>BNB</b><small>原生资产 · 查看钱包</small></span>
      <strong>{balance === undefined ? "读取中…" : balance === null ? "读取失败" : `${formatEther(balance)} BNB`}</strong>
      <Icon name="arrow-right" size={15} />
    </a>
  );
}

function Position({ asset, row, watch, pick }: Pick<Props, "watch" | "pick"> & {
  asset: Asset & { value?: bigint | null };
  row?: Listing;
}) {
  const { token, symbol, balance, decimals, value } = asset;
  const address = row?.address ?? token;
  return (
    <div className="quick-position">
      <button type="button" onClick={() => pick(address)} title={address}>
        {row ? <Face row={row} /> : <span className="asset-token-mark"><bdi>{symbol.slice(0, 2)}</bdi></span>}
        <span className="grow"><bdi>{symbol}</bdi><small>{short(address)}</small></span>
        <span className="position-balance">
          <strong>{formatUnits(balance, decimals)}</strong>
          <small>{value === undefined ? "估值中…" : value === null ? "暂无报价" : `≈ ${fmt(formatEther(value), 7)} BNB`}</small>
        </span>
        <Icon name="arrow-right" size={14} />
      </button>
      <Star address={address} watch={watch} />
    </div>
  );
}

function WalletPositions({ session, rows, watch, pick }: Pick<Props, "rows" | "watch" | "pick"> & { session: Session }) {
  const { signing } = useTradingAccount();
  const { assets, tokens, loading, refresh } = useWalletAssets(session);
  const market = useMemo(() => new Map(rows.map(row => [row.address.toLowerCase(), row])), [rows]);
  const native = assets[zeroAddress];
  const held = tokens.flatMap(token => {
    const asset = assets[token];
    return token !== zeroAddress && asset && asset.balance > 0n ? [asset] : [];
  });
  const failed = tokens.filter(token => assets[token] === null).length;
  const pending = loading || tokens.some(token => assets[token] === undefined);
  return (
    <div className="studio-positions">
      <header>
        <small title={session.account}>内置交易钱包 · {short(session.account)}</small>
        <button type="button" disabled={signing || loading} onClick={refresh}>
          <Icon name="refresh-cw" size={14} /> 刷新
        </button>
      </header>
      <NativeBalance balance={native === null ? null : native?.balance} />
      {held.map(asset => <Position key={asset.token} asset={asset} row={market.get(asset.token.toLowerCase())} watch={watch} pick={pick} />)}
      <div role="status">
        {signing ? "签名期间暂停刷新余额" : pending ? "正在读取钱包资产…" :
          failed ? `${failed} 项资产读取失败，请刷新重试。` : !held.length ? "已跟踪的代币暂无持仓" : "按当前卖出报价估算代币价值"}
      </div>
    </div>
  );
}

function AccountPositions({ rows, watch, pick, login }: Omit<Props, "demo">) {
  const { session, member } = useTradingAccount();
  if (session?.kind === "embedded") {
    return <WalletPositions key={session.account} session={session} rows={rows} watch={watch} pick={pick} />;
  }
  return (
    <div className="studio-positions positions-empty">
      <Icon name="wallet" size={28} />
      <p>{member ? "选择内置交易钱包后查看持仓。" : "登录后可查看内置交易钱包的余额和持仓。"}</p>
      {member ? <a href="#/wallet">选择交易钱包 <Icon name="arrow-right" size={15} /></a>
        : <button type="button" onClick={login}>登录</button>}
    </div>
  );
}

export function QuickPanel({ watch, rows, pick, login, demo }: Props) {
  if (!demo) return <AccountPositions rows={rows} watch={watch} pick={pick} login={login} />;
  const { held, native } = demo;
  return (
    <div className="studio-positions">
      <small>模拟持仓 · 余额和估值均为演示数据</small>
      <NativeBalance balance={native} />
      {held.map(({ row, balance, value }) => (
        <Position key={row.address} row={row} watch={watch} pick={pick}
          asset={{ token: row.address, symbol: row.symbol, decimals: 18, balance, value }} />
      ))}
      {!held.length && <div role="status">当前场景没有模拟代币持仓</div>}
    </div>
  );
}
