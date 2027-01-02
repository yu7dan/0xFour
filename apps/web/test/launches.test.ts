import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type * as SQLite from "node:sqlite";
import { encodeAbiParameters, encodeEventTopics, parseEther, zeroAddress, type Address, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { LaunchStore } from "../server/launches.ts";
import { classicEvents, core, manager, openEvents, wbnb } from "../src/lib/bsc.ts";
import { creatorPreset, creatorTags } from "../src/lib/openIssue.ts";
import type { Draft } from "../src/lib/issue.ts";

const creator = "0x1111111111111111111111111111111111111111" as Address;
const token = "0x2222222222222222222222222222222222222222" as Address;
const tx = `0x${"a".repeat(64)}` as Hex;
const call = { requestId: "7", value: 1n, data: "0x0123" as const };
const draft: Draft = { name: "Black Cat", symbol: "CAT", desc: "test launch", logo: "private-draft",
  label: "Meme", feePlan: false, tax: null, preSale: "0", webUrl: "", twitterUrl: "", telegramUrl: "", deboxUrl: "" };
const image = "https://static.four.meme/market/blackcat2026.png";
function chainFor(open: boolean) {
  const to = open ? core : manager;
  const args = open
    ? { requestId: 7n, creator, token, presetId: BigInt(creatorPreset), quoteAsset: wbnb, encodedTags: creatorTags }
    : { requestId: 7n, creator, token, totalSupply: parseEther("1000000000"), launchFee: 0n };
  const data = open ? encodeAbiParameters(openEvents[0].inputs.filter(p => !("indexed" in p && p.indexed)), [
    7n, draft.name, draft.symbol, parseEther("1000000000"), parseEther("800000000"), parseEther("18"),
    1n, wbnb, token, token, token, token, zeroAddress, zeroAddress, "", 0n, creatorTags,
  ]) : encodeAbiParameters(classicEvents[0].inputs, [creator, token, 7n, draft.name, draft.symbol,
    parseEther("1000000000"), 1000n, 0n]);
  const topics = open ? encodeEventTopics({ abi: openEvents, eventName: "TokenCreated", args })
    : encodeEventTopics({ abi: classicEvents, eventName: "TokenCreate" });
  const event = { address: to, args, blockNumber: 101n, blockHash: "0xabc", transactionHash: tx, data, topics };
  const transaction = { to, from: creator, hash: tx, input: String(call.data), value: call.value, blockHash: event.blockHash };
  const receipt = { to, from: creator, transactionHash: tx, status: "success", logs: [event], blockHash: event.blockHash };
  const state = { height: 113n, hash: event.blockHash, outage: false, logs: [event], transaction, receipt };
  const chain = {
    getBlockNumber: async () => state.height,
    getChainId: async () => 56,
    getBlock: async () => ({ hash: state.hash, timestamp: 1000n }),
    getLogs: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
      if (state.outage) throw Error("rpc offline");
      return state.logs.filter(log => log.blockNumber >= fromBlock && log.blockNumber <= toBlock);
    },
    getTransaction: async () => transaction,
    getTransactionReceipt: async () => receipt,
  } as unknown as Parameters<LaunchStore["reconcile"]>[0];
  return { chain, state };
}

describe("0xcat shared launch registry", () => {
  it("publishes canonical profile links after confirmation", async () => {
    const store = new LaunchStore(":memory:");
    try {
      store.prepare("Classic", creator, call, { ...draft, webUrl: "HTTPS://CAT.EXAMPLE",
        twitterUrl: "https://x.com/cat", telegramUrl: "https://t.me/cat", deboxUrl: "https://DEBOX.PRO/group?i=1",
      }, image, 100n);
      await store.reconcile(chainFor(false).chain);
      expect(store.list()).toMatchObject([{ address: token, website: "https://cat.example/",
        twitter: "https://x.com/cat", telegram: "https://t.me/cat", debox: "https://debox.pro/group?i=1" }]);
    } finally { store.close(); }
  });

  it.each(["Classic", "OpenFour"] as const)("recovers %s after restart and revokes a reorganized launch", async source => {
    const dir = mkdtempSync(join(tmpdir(), "cat-launch-test-"));
    const path = join(dir, "launch.sqlite");
    let store = new LaunchStore(path);
    try {
      const { chain, state } = chainFor(source === "OpenFour");
      await store.reconcile(chain);
      expect(store.list()).toEqual([]);
      store.prepare(source, creator, call, draft, image, 100n);
      store.prepare(source, creator, call, draft, image, 102n);
      expect(() => store.prepare(source, creator, { ...call, value: 2n }, draft, image, 100n)).toThrow("launch_conflict");
      state.height = 112n;
      await store.reconcile(chain);
      expect(store.list()).toEqual([]);
      state.height++;
      state.outage = true;
      await expect(store.reconcile(chain)).rejects.toThrow("rpc offline");
      store.close();
      // Simulate a profile persisted before DeBox support and stricter website validation.
      const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof SQLite;
      const legacy = new DatabaseSync(path);
      try {
        legacy.exec(`UPDATE launches56 SET profile = json_set(profile,
          '$.website', 'https://localhost', '$.twitter', 'HTTPS://X.COM/cat')`);
      } finally { legacy.close(); }
      store = new LaunchStore(path);
      state.outage = false;
      await Promise.all([store.reconcile(chain), store.reconcile(chain)]);
      const reader = new LaunchStore(path);
      try {
        expect(reader.list()).toEqual([{ address: token, creator, tx, source, block: 101, launchedAt: 1000,
          twitter: "https://x.com/cat",
          name: "Black Cat", symbol: "CAT", description: "test launch", image: expect.stringMatching(/^\/api\/spot\/icon\//) }]);
        state.hash = "0xdef";
        state.logs = [];
        await store.reconcile(chain);
        expect(reader.list()).toEqual([]);
      } finally { reader.close(); }
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it.each(["data", "value", "sender", "target", "failed", "ambiguous", "old"])("rejects a mismatched %s", async mismatch => {
    const store = new LaunchStore(":memory:");
    try {
      const { chain, state } = chainFor(false);
      store.prepare("Classic", creator, call, draft, image, mismatch === "old" ? 101n : 100n);
      if (mismatch === "data") state.transaction.input = "0x55";
      if (mismatch === "value") state.transaction.value = 3n;
      if (mismatch === "sender") state.transaction.from = token;
      if (mismatch === "target") state.transaction.to = core;
      if (mismatch === "failed") state.receipt.status = "reverted";
      if (mismatch === "ambiguous") state.receipt.logs.push(state.logs[0]!);
      await store.reconcile(chain);
      expect(store.list()).toEqual([]);
    } finally { store.close(); }
  });
});
