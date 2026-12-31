import { getAddress, isAddress, keccak256, toBytes, type Address, type Hash } from "viem";

export type LaunchRecord = {
  token: Address;
  source: "Classic" | "OpenFour";
  tx: Hash;
  time: number;
};

type Store = Pick<Storage, "getItem" | "setItem">;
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

export function rememberLaunch(store: Store, account: Address, row: LaunchRecord) {
  if (!valid(row)) return;
  const previous = readLaunches(store, account);
  const next = [
    { ...row, token: getAddress(row.token) },
    ...previous.filter((item) => item.tx.toLowerCase() !== row.tx.toLowerCase()),
  ].slice(0, 100);
  try {
    store.setItem(launchRegistryKey(account), JSON.stringify(next));
  } catch {
    // The registry is a convenience index; chain history remains authoritative.
  }
}
