import { useEffect, useState } from "react";
import type { Listing, Snapshot } from "../lib/spot";
import type { Address } from "viem";

export const scenes = {
  live: "正式市场 · 只读",
  empty: "原型 · 空市场",
  solo: "原型 · 首枚发行",
  few: "原型 · 三枚代币",
  active: "原型 · 活跃市场",
};
export type Scene = keyof typeof scenes;
export function currentScene(): Scene {
  const scene = new URLSearchParams(location.search).get("scene");
  return scene && Object.hasOwn(scenes, scene) ? (scene as Scene) : "live";
}

// All numbers and addresses here are illustrations for the studio entry only.
const roster = [
  ["MOCHI", "Mochi Cat", 100, 32.7],
  ["BARK", "Bark Club", 59, 19.2],
  ["BOO", "Boo Ghost", 74, -9.7],
  ["PEP", "Pepper Pop", 100, 12.8],
  ["BUN", "Bunny Hop", 96, 8.2],
  ["MISO", "Miso Soup", 91, 7.6],
  ["ORB", "Orbit Kitty", 87, -4.3],
  ["PIX", "Pixel Pal", 81, 15],
  ["NORI", "Nori Club", 43, 11],
  ["KUMA", "Kuma Bear", 28, 3.1],
  ["WISP", "Tiny Wisp", 39, -1.4],
  ["ZAP", "Zap Bot", 66, 21],
] as const;
export function demo(scene: Exclude<Scene, "live">): Snapshot {
  const now = Math.floor(Date.now() / 1000);
  const listings: Listing[] = roster
    .slice(0, { empty: 0, solo: 1, few: 3, active: 12 }[scene])
    .map(([symbol, name, pct, move], i) => {
      const fresh = scene === "solo";
      const start = 0.00000276 / (1 + i * 0.78);
      const progress = fresh ? 0 : pct;
      const trend = fresh
        ? []
        : Array.from({ length: 32 }, (_, n) => {
            const t = n / 31;
            const noise =
              Math.sin(n * 2.48 + i * 3) + 1.2 * Math.sin(n * 0.86 + i * 1.8) + 1.3 * Math.cos(n * 0.48 + i);
            return start * (1 + (move * t) / 100 + Math.sin(t * Math.PI) * noise * 0.034);
          });
      return {
        name,
        symbol,
        source: i % 3 ? "Classic" : "OpenFour",
        address: `0x${(i + 1).toString(16).padStart(40, "0")}` as Address,
        image: new URL(`./tokens/${i}.webp`, import.meta.url).href,
        website: i < 2 ? "https://github.com/yu7dan/0xFour" : undefined,
        twitter: i < 2 ? "https://x.com/" : undefined,
        telegram: i === 0 ? "https://telegram.org/" : undefined,
        debox: i === 0 ? "https://debox.pro/" : undefined,
        created: fresh,
        launchedAt: now - (fresh ? 10 : 3600 * (i + 1)),
        block: 6000 - i * 90,
        graduated: progress === 100,
        raised: String(progress * 0.18),
        target: "18",
        price: String(trend.at(-1) ?? start),
        trend,
        volume: fresh ? "0" : (73.91 / (1 + i * 0.74)).toFixed(2),
        trades: fresh ? 0 : Math.round(846 / (1 + i * 0.91)),
      };
    });
  const tape: Snapshot["tape"] = [];
  if (listings.length > 1)
    for (let n = 0; n < 16; n++) {
      const row = listings[(n * 5) % listings.length]!;
      const offset = Math.floor(n / listings.length) + 1;
      const price = row.trend.at(-offset)!;
      const bnb = (0.015 + ((n * 47 + 18) % 86) / 100).toFixed(3);
      tape.push({
        address: row.address,
        index: n,
        block: 6000 - n,
        time: now - 4 - 13 * n,
        tx: `0x${n.toString(16).padStart(64, "0")}`,
        buy: price > row.trend.at(-offset - 1)!,
        bnb,
        price: String(price),
        amount: String(+bnb / price),
      });
    }
  return { from: 1, to: 6000, timestamp: now, listings, tape };
}

// One simulated block per beat. A burst can contain several distinct fills.
function advance(snapshot: Snapshot, time: number, fills: number): Snapshot {
  const block = snapshot.to + 1;
  const listings = snapshot.listings.slice();
  const tape: NonNullable<Snapshot["tape"]> = [];
  for (let index = 0; index < fills; index++) {
    const sequence = block + index * 7;
    const slot = (sequence * 5 + Math.floor(block / listings.length)) % listings.length;
    const row = listings[slot]!;
    const buy = [0, 1, 4, 7, 8].includes(sequence % 10);
    const bnb = (18 + (sequence * 173) % 847) / 1000;
    const flow = buy ? bnb : -bnb;
    const price = Number(row.price) * (1 + flow * 0.045);
    const raised = Math.min(+row.target, Math.max(0, +row.raised + flow));
    listings[slot] = {
      ...row,
      raised: row.graduated ? row.raised : raised.toFixed(3),
      graduated: row.graduated || raised >= +row.target,
      volume: (+row.volume + bnb).toFixed(3),
      trades: row.trades + 1,
      price: String(price),
      trend: [...row.trend.slice(-31), price],
    };
    tape.unshift({
      address: row.address, block, index, time, buy,
      tx: `0x${(block * 10 + index).toString(16).padStart(64, "0")}`,
      bnb: bnb.toFixed(3), amount: String(bnb / price), price: String(price),
    });
  }
  return { ...snapshot, to: block, timestamp: time, listings, tape: tape.concat(snapshot.tape!).slice(0, 40) };
}

function initial(scene: Scene) {
  return { scene, snapshot: scene === "live" ? undefined : demo(scene) };
}

export function useDemo(scene: Scene): [Snapshot | undefined, () => void] {
  const [market, setMarket] = useState(() => initial(scene));
  if (market.scene !== scene) setMarket(initial(scene));

  function update(fills: number) {
    const time = Math.floor(Date.now() / 1000);
    setMarket(current => current.scene === "active"
      ? { scene: current.scene, snapshot: advance(current.snapshot!, time, fills) }
      : current);
  }

  useEffect(() => {
    if (scene !== "active") return;
    let beat = 0;
    let timer: number;
    function schedule() {
      const phase = beat % 24;
      const lull = phase === 8 || phase === 22;
      const burst = phase === 10 || phase === 11 || phase === 14;
      const delay = lull ? 6100 : 1200 + (beat * 773) % 1801;
      timer = window.setTimeout(() => {
        update(burst ? 3 : 1);
        beat++;
        schedule();
      }, delay);
    }
    schedule();
    return () => window.clearTimeout(timer);
  }, [scene]);

  return [scene === "live" ? undefined : market.snapshot, () => {
    if (scene === "active") update(1);
    else if (scene !== "live") setMarket(initial(scene));
  }];
}
