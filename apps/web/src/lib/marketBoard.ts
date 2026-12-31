import type { Address } from "viem";
import type { Listing, Snapshot } from "./spot.js";

// Freeze ranks, never quotes. A contract leaving the sample keeps its slot until
// the reader accepts the new ranking, so the next page cannot repeat a row.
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

export function historyMatches(archive: Listing[], active: Map<string, Listing>, query: string) {
  const text = query.trim().toLowerCase();
  if (!text) return [];
  return archive.filter((row) => !active.has(row.address.toLowerCase()) &&
    [row.address, row.symbol, row.name].some((s) => s.toLowerCase().includes(text)));
}

export function marketStats({ from, to, listings, tape }: Snapshot) {
  let fresh = 0, trades = 0, volume = 0, leader: Listing | undefined;
  const creations = Array<number>(12).fill(0);
  const bucket = (block: number, start: number) => Math.floor(((block - start) * 12) / (to - start + 1));
  for (const row of listings) {
    if (row.created) {
      fresh++;
      if (row.block >= from && row.block <= to) creations[bucket(row.block, from)]!++;
    }
    trades += row.trades;
    volume += Number(row.volume);
    if (Number(row.volume) > Number(leader?.volume ?? 0)) leader = row;
  }
  // The tape may cover only the tail of the market window. Never imply the
  // preceding blocks had no trades or mix sample values into headline totals.
  const counts = Array<number>(12).fill(0), amounts = Array<number>(12).fill(0);
  const start = tape?.at(-1)?.block ?? to;
  for (const t of tape ?? []) {
    const i = bucket(t.block, start);
    counts[i]!++;
    amounts[i]! += Number(t.bnb);
  }
  return { fresh, trades, volume, leader, creations, counts, amounts };
}
