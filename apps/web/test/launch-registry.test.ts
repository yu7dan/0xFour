import { describe, expect, it } from "vitest";
import { getAddress } from "viem";
import { launchRegistryKey, readLaunches, rememberLaunch } from "../src/lib/launchRegistry.ts";

const account = getAddress("0x1111111111111111111111111111111111111111");
const token = getAddress("0x2222222222222222222222222222222222222222");
const tx = (n: string) => ("0x" + n.repeat(64)) as `0x${string}`;

function store() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
}

describe("wallet-scoped launch registry", () => {
  it("keeps only public confirmed-launch references under the selected wallet", () => {
    const local = store();
    rememberLaunch(local, account, { token, source: "OpenFour", tx: tx("a"), time: 100 });
    expect(readLaunches(local, account)).toEqual([{ token, source: "OpenFour", tx: tx("a"), time: 100 }]);
    expect(readLaunches(local, getAddress("0x3333333333333333333333333333333333333333"))).toEqual([]);
    expect(launchRegistryKey(account)).toContain("0xcat.launches.v1.56.");
  });

  it("deduplicates a transaction and rejects malformed rows", () => {
    const local = store();
    rememberLaunch(local, account, { token, source: "Classic", tx: tx("b"), time: 100 });
    rememberLaunch(local, account, { token, source: "Classic", tx: tx("b"), time: 200 });
    local.setItem(launchRegistryKey(account), JSON.stringify([{ token: "bad" }, { token, source: "Classic", tx: tx("c"), time: 300 }]));
    expect(readLaunches(local, account)).toEqual([{ token, source: "Classic", tx: tx("c"), time: 300 }]);
  });
});
