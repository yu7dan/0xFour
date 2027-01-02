import { getAddress, isAddress, keccak256, toBytes, zeroAddress, type Address, type Hash } from "viem";
import type { Activity } from "./history.ts";
import { sanitizeSocials, type SocialProfile } from "./social.ts";
import type { Listing } from "./spot.ts";

export type PlatformLaunch = SocialProfile & Pick<Listing,
  "address" | "name" | "symbol" | "image" | "source" | "block" | "description"> & {
  creator: Address;
  tx: Hash;
  launchedAt: number;
};

export type LaunchRecord = {
  token: Address;
  source: "Classic" | "OpenFour";
  tx: Hash;
  time: number;
};

type Store = Pick<Storage, "getItem">;
const hash = (value: unknown): value is Hash => typeof value === "string" && /^0x[\da-f]{64}$/i.test(value);

export function launchRegistryKey(account: Address) {
  return "0xcat.launches.v1.56." + keccak256(toBytes(account.toLowerCase()));
}

function valid(value: unknown): value is LaunchRecord {
  if (!value || typeof value !== "object") return false;
  const row = value as Partial<LaunchRecord>;
  return !!row.token && isAddress(row.token) && (row.source === "Classic" || row.source === "OpenFour") &&
    hash(row.tx) && typeof row.time === "number" && Number.isSafeInteger(row.time) && row.time >= 0;
}

export function readLaunches(store: Store, account: Address): LaunchRecord[] {
  try {
    const parsed: unknown = JSON.parse(store.getItem(launchRegistryKey(account)) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter(valid).slice(0, 100) : [];
  } catch {
    return [];
  }
}

// Fetch the same public feed for every viewer. Never put a wallet or account ID in the request.
export async function publicLaunches(signal: AbortSignal): Promise<PlatformLaunch[]> {
  const response = await fetch("/api/spot/issue/launches", {
    cache: "no-store", credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  });
  if (!response.ok) throw Error("launch registry unavailable");
  const { launches } = await response.json();
  if (!Array.isArray(launches)) throw Error("invalid launch registry");
  const rows = launches.filter((row) => row && typeof row.address === "string" && isAddress(row.address) &&
    row.address !== zeroAddress && typeof row.creator === "string" && isAddress(row.creator) &&
    hash(row.tx) && (row.source === "Classic" || row.source === "OpenFour") &&
    typeof row.name === "string" && typeof row.symbol === "string" && Number.isSafeInteger(row.launchedAt) &&
    (row.image === undefined || (typeof row.image === "string" && row.image.startsWith("/api/spot/"))));
  for (const row of rows) {
    if (row.description !== undefined && typeof row.description !== "string") delete row.description;
    sanitizeSocials(row);
  }
  return rows;
}

export function walletLaunches(
  launches: readonly PlatformLaunch[], account: Address, activities: readonly Activity[], legacy: readonly LaunchRecord[],
) {
  const owner = account.toLowerCase();
  const indexed = launches.filter((row) => row.creator.toLowerCase() === owner);
  const seen = new Set(launches.map((row) => row.tx.toLowerCase()));
  const local: LaunchRecord[] = [];
  function add(row: LaunchRecord) {
    const id = row.tx.toLowerCase();
    if (seen.has(id)) return;
    seen.add(id);
    local.push(row);
  }
  for (const a of activities) {
    if (a.action === "create" && a.status === "confirmed" && isAddress(a.token))
      add({ token: getAddress(a.token), source: a.source === "OpenFour" ? "OpenFour" : "Classic", tx: a.hash, time: a.time });
  }
  for (const row of legacy) add(row);
  return { indexed, local };
}
