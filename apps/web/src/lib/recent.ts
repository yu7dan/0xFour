import { useSyncExternalStore } from "react";
import type { Address } from "viem";

// Keep browsing separate from saved wallet activity. No persistent queries or third-party analytics.
type Visit = { address: Address; symbol: string; name: string };
type Recent = { enabled: boolean; visits: Visit[]; searches: string[] };
let state: Recent = { enabled: true, visits: [], searches: [] };
const subscribers = new Set<() => void>();
function subscribe(fn: () => void) {
  subscribers.add(fn);
  return () => { subscribers.delete(fn); };
}
function publish(next: Recent) {
  state = next;
  subscribers.forEach((fn) => fn());
}
export function useRecent() {
  return useSyncExternalStore(subscribe, () => state, () => state);
}
export function clearRecent(enabled = state.enabled) {
  publish({ enabled, visits: [], searches: [] });
}
export function visitToken({ address, symbol, name }: Visit) {
  if (!state.enabled || state.visits[0]?.address === address) return;
  publish({ ...state, visits: [{ address, symbol, name }, ...state.visits.filter((r) => r.address !== address)].slice(0, 8) });
}
export function rememberSearch(raw: string) {
  const query = raw.trim();
  if (!state.enabled || !query || query.length > 80 || /(?:0x)?[0-9a-f]{64}/i.test(query)) return;
  publish({ ...state, searches: [query, ...state.searches.filter((s) => s !== query)].slice(0, 5) });
}
