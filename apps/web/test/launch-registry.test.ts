import { afterEach, describe, expect, it, vi } from "vitest";
import { getAddress } from "viem";
import { launchRegistryKey, publicLaunches, readLaunches, walletLaunches } from "../src/lib/launchRegistry.ts";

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
  afterEach(() => { vi.unstubAllGlobals(); });
  const row = { address: token, source: "OpenFour" as const, tx: tx("a"), block: 45, launchedAt: 100,
    name: "Night Cat", symbol: "CAT", creator: account };

  it("filters the public feed locally without sending wallet identifiers or credentials", async () => {
    const other = { ...row, creator: token, tx: tx("b"), address: account };
    const request = vi.fn().mockResolvedValue(Response.json({ launches: [other, row] }));
    vi.stubGlobal("fetch", request);
    const feed = await publicLaunches(new AbortController().signal);
    expect(request).toHaveBeenCalledWith("/api/spot/issue/launches", expect.objectContaining({ credentials: "omit" }));
    expect(JSON.stringify(request.mock.calls)).not.toContain(account);
    expect(walletLaunches(feed, account, [], [])).toEqual({ indexed: [row], local: [] });
    expect(walletLaunches(feed, token, [], []).indexed).toEqual([other]);
  });

  it("keeps safe profile fields and the launch when other links are unsafe", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ launches: [{
      ...row, website: "https://localhost", twitter: "https://x.com.evil.test/cat",
      telegram: "https://t.me/cat", debox: "HTTPS://APP.DEBOX.PRO/cat",
    }] }));
    const feed = await publicLaunches(new AbortController().signal);
    expect(feed).toStrictEqual([{ ...row, telegram: "https://t.me/cat", debox: "https://app.debox.pro/cat" }]);
  });

  it("keeps legacy records wallet-scoped and suppresses duplicates and invalid rows", () => {
    const local = store();
    const legacy = { token, source: "Classic" as const, tx: tx("b"), time: 100 };
    local.setItem(launchRegistryKey(account), JSON.stringify([{ token: "bad" }, legacy, { ...legacy, tx: row.tx }]));
    const saved = readLaunches(local, account);
    expect(readLaunches(local, token)).toEqual([]);
    expect(walletLaunches([row], account, [
      { action: "create", status: "confirmed", hash: legacy.tx, token, time: 100 },
      { action: "create", status: "pending", hash: tx("c"), token: "", time: 200 },
    ], saved)).toEqual({ indexed: [row], local: [legacy] });
  });
});
