import { createRoot } from "react-dom/client";
import { Spot } from "../Spot";
import { reviewMode } from "../lib/review";
import { tokenUrl } from "../components/SpotShared";
import { usePageHash } from "./browser";
import { zeroAddress } from "viem";
import { AssetPreview, demoBalance, demoHoldings } from "./AssetPreview";
import { Hero, Tape } from "./Market";
import { TradePanel } from "./TradePanel";
import { currentScene, scenes, useDemo } from "./scenes";

// Only the local GET-only preview server supplies the scene selector and fixtures.
const scene = currentScene();
const preview = {
  label: scenes[scene],
  scenes: <div className="scenes">
    <p>只读市场使用公开行情。演示场景中的资产、价格与成交均为虚构，无法发起交易。</p>
    {Object.entries(scenes).map(([key, name]) => (
      <a key={key} href={"?scene=" + key} aria-current={key === scene ? "page" : undefined}>{name}</a>
    ))}
  </div>,
};

function Studio() {
  const hash = usePageHash();
  const [snapshot, refresh] = useDemo(scene);
  return <Spot hash={hash} preview={preview} demo={snapshot && {
    key: scene, snapshot, refresh,
    positions: () => ({ native: demoBalance(zeroAddress), held: demoHoldings(snapshot.listings) }),
    assets: <AssetPreview rows={snapshot.listings} pick={(address) => { location.hash = tokenUrl(address); }} />,
    terminal: (row, watch) => {
      const pick = () => document.querySelector<HTMLInputElement>(".trade-panel input")?.focus();
      return <>
        <a className="market-back" href="#/">返回市场</a>
        <div className="detail-layout">
          <div>
            <Hero row={row} pick={pick} watch={watch} detail />
            <section className="demo-activity"><header><h2>最近成交</h2><small>{row.symbol} · 演示</small></header>
              <Tape snapshot={snapshot} address={row.address} pick={pick} />
            </section>
          </div>
          <TradePanel key={hash} row={row} startSell={hash.endsWith("/sell")} />
        </div>
      </>;
    },
  }} />;
}
if (!reviewMode) location.replace("/" + location.hash);
else createRoot(document.getElementById("root")!).render(<Studio />);
