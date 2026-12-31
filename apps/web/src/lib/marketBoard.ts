import type { Address } from "viem";
import type { Listing, Snapshot } from "./spot.js";
import { listingProgressPct } from "./tokenAnalytics.js";

// Keep page boundaries stable while paging. Never reuse a quote for a missing row.
export function marketPage<T extends { address: Address }>(
  rows: T[], order: Address[] | undefined, page: number, size: number,
) {
  const current = new Map(rows.map((row) => [row.address.toLowerCase(), row]));
  const ranks = order ?? rows.map((row) => row.address);
  const total = ranks.length;
  const pages = Math.max(1, Math.ceil(total / size));
  const number = Math.min(page, pages);
  const start = (number - 1) * size;
  const changed = !!order && (total !== rows.length || ranks.some((a, i) => a !== rows[i]?.address));
  const added = changed ? rows.length - ranks.reduce((n, a) => n + Number(current.has(a.toLowerCase())), 0) : 0;
  const items = ranks.slice(start, start + size).map((address) => ({ address, row: current.get(address.toLowerCase()) }));
  return { number, pages, total, changed, added, items, ranks };
}

export function tradeChange(points: number[]) {
  const first = points[0], last = points.at(-1);
  if (points.length < 2 || !first || !last || first < 0 || last < 0) return null;
  const change = ((last - first) / first) * 100;
  return Number.isFinite(change) ? change : null;
}

export interface MarketStats {
  launches: number;
  graduated: number;
  trades: number;
  volume: number;
  leader?: Listing;
  closest?: Listing;
}

// A partial response can omit any launch, including the leader. Its rows are
// still useful individually, but totals and rankings would misrepresent it.
export function marketStats(snapshot: Snapshot): MarketStats | undefined {
  if (snapshot.partial || snapshot.stale) return;
  let graduated = 0, trades = 0, volume = 0;
  let leader: Listing | undefined, closest: Listing | undefined;
  let highestVolume = 0, highestProgress = 0;
  for (const row of snapshot.listings) {
    const amount = Number(row.volume);
    trades += row.trades;
    volume += amount;
    if (row.trades > 0 && amount > highestVolume) {
      leader = row;
      highestVolume = amount;
    }
    if (row.graduated) {
      graduated++;
      continue;
    }
    const progress = listingProgressPct(row);
    if (progress >= 80 && progress > highestProgress) {
      closest = row;
      highestProgress = progress;
    }
  }
  return { launches: snapshot.listings.length, graduated, trades, volume, leader, closest };
}
