import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { createMarketIndex } from "../server/marketIndex.ts";
import type { Listing, Snapshot, Trade } from "../src/lib/spot.ts";

const token = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const other = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const pair = "0xcccccccccccccccccccccccccccccccccccccccc";
const mixed = "0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const launch = { address: token, tx: "0xabc", source: "Classic", block: 10 } as const;
const launches = [launch, { ...launch, address: other }] as const;
const listing = {
  address: token, launchTx: launch.tx, name: "Test", symbol: "T", source: "Classic", graduated: false, raised: "1", target: "10",
  price: "1", trades: 1, volume: "1", block: 10, created: true, trend: [1], image: "/icons/signed?token=secret",
} satisfies Listing & { image: string };
const board: Snapshot = { from: 10, to: 20, timestamp: 1000, listings: [listing] };

function trade(block: number, index = 0, time = 0): Trade {
  return { block, index, time, tx: `0x${block}`, buy: index === 0, amount: "0.123456789012345678", price: "1", bnb: "0.1" };
}

describe("market index", () => {
  it("persists verified history, latest unique listings and checkpoint without signed URLs", ({ onTestFinished }) => {
    const dir = mkdtempSync(join(tmpdir(), "market-"));
    const path = join(dir, "nested", "test.sqlite");
    const index = createMarketIndex(path);
    onTestFinished(() => { index.close(); rmSync(dir, { recursive: true, force: true }); });
    index.record(board, new Map([[mixed, [trade(12, 0, 500)]]]), undefined, "0xabc");
    index.record({ ...board, to: 25, timestamp: 1100, listings: [
      { ...listing, address: mixed, price: "2" }, { ...listing, address: other },
    ] }, new Map([[token, [trade(12), trade(24)]]]), { block: 20, hash: "0xABC" }, "0xdef");
    index.close();
    const legacy = new DatabaseSync(path);
    try {
      legacy.prepare("INSERT INTO listings VALUES (?, ?, ?)").run(pair, 25,
        JSON.stringify({ ...listing, address: pair, launchTx: undefined, observedAt: 1100 }));
    } finally {
      legacy.close();
    }
    expect(index.archive([{ ...launch, address: pair }], new Set())).toEqual([]);
    expect(index.checkpoint()).toEqual({ block: 25, hash: "0xdef" });
    expect(index.archive(launches, new Set([token]))).toMatchObject([{ address: other }]);
    const rows = index.archive(launches, new Set([other]));
    expect(rows).toMatchObject([{ address: mixed, price: "2", observedAt: 1100 }]);
    expect(rows[0]).not.toHaveProperty("image");
    expect(index.archive([], new Set())).toEqual([]);
    expect(index.archive([launch], new Set())).toMatchObject([{ address: mixed, launchTx: launch.tx }]);
    expect(index.archive([{ ...launch, tx: "0xaaa" }], new Set())).toEqual([]);
    expect(index.archive([{ ...launch, source: "OpenFour" }], new Set())).toEqual([]);
    expect(index.archive([{ ...launch, block: 11 }], new Set())).toEqual([]);
    expect(index.history(token, undefined, 26, 2).history).toEqual([trade(12, 0, 500), trade(24)]);
  });

  it("keeps whole blocks and separates pair and curve pages, including missing times", () => {
    const index = createMarketIndex(":memory:");
    index.record(board, new Map([[token, [trade(14)]]]));
    index.record({ ...board, listings: [{ ...listing, graduated: true }] },
      new Map([[token, [trade(15, 2), trade(12), trade(15), trade(16)]]]), undefined, undefined, new Map([[token, pair]]));
    expect(index.hasHistory(token, pair, 12)).toBe(false);
    expect(index.hasHistory(token, pair, 13)).toBe(true);
    expect(index.hasHistory(token, other, 21)).toBe(false);
    const first = index.history(mixed, pair, 16, 1);
    expect(first).toEqual({ history: [trade(15), trade(15, 2)], hasOlder: true, gap: false, before: 15 });
    expect(index.history(token, pair, first.before, 1)).toEqual({ history: [trade(12)], hasOlder: false, gap: false, before: 12 });
    expect(index.history(token, undefined, 21, 10).history).toEqual([trade(14)]);
    index.close();
  });

  it("joins empty backfills without masking gaps or moving the board checkpoint", () => {
    const index = createMarketIndex(":memory:");
    index.record(board, new Map([[token, [trade(18), trade(16)]]]), undefined, "abc");
    index.recordRange(token, undefined, 1, 5, [trade(4)]);
    expect(index.coveredFrom(token, undefined, 22)).toBe(22);
    expect(index.coveredFrom(token, undefined, 21)).toBe(10);
    expect(index.history(token, undefined, 21, 5).gap).toBe(true);
    index.recordRange(token, undefined, 6, 17, []);
    expect(index.coveredFrom(token, undefined, 21)).toBe(1);
    expect(index.history(token, undefined, 21, 5)).toEqual({
      history: [trade(4), trade(18)], hasOlder: false, gap: false, before: 4,
    });
    expect(index.checkpoint()).toEqual({ block: 20, hash: "abc" });
    index.close();
  });

  it("discards orphaned listings and swaps when the previous tip hash changes", () => {
    const index = createMarketIndex(":memory:");
    index.record(board, new Map([[token, [trade(19)]]]), undefined, "abc");
    index.recordRange(token, pair, 10, 20, [trade(17)]);
    index.record({ ...board, to: 25, listings: [{ ...listing, address: other }] },
      new Map([[other, [trade(24)]]]), { block: 20, hash: "fork" }, "tip");
    expect(index.hasHistory(token, pair, 26)).toBe(false);
    expect(index.hasHistory(token, undefined, 26)).toBe(false);
    expect(index.coveredFrom(token, pair, 21)).toBe(21);
    expect(index.archive(launches, new Set())).toMatchObject([{ address: other }]);
    expect(index.hasHistory(other, undefined, 26)).toBe(true);
    expect(index.checkpoint()).toEqual({ block: 25, hash: "tip" });
    index.close();
  });

  it("expires old trades, coverage and listings even when the next frame is empty", () => {
    const index = createMarketIndex(":memory:");
    index.record(board, new Map([[token, [trade(19)]]]));
    index.recordRange(token, pair, 10, 200_005, [trade(11), trade(200_005)]);
    index.record({ from: 200_020, to: 200_025, listings: [], timestamp: 200_025 }, new Map());
    expect(index.archive(launches, new Set())).toEqual([]);
    expect(index.hasHistory(token, undefined, 21)).toBe(false);
    expect(index.coveredFrom(token, pair, 200_006)).toBe(26);
    expect(index.history(token, pair, 200_006, 5).history).toEqual([trade(200_005)]);
    index.close();
  });

  it("keeps serving in memory when the filesystem cannot hold the database", () => {
    const dir = mkdtempSync(join(tmpdir(), "market-"));
    const file = join(dir, "file");
    writeFileSync(file, "");
    const index = createMarketIndex(join(file, "missing", "index.sqlite"));
    try {
      index.record(board, new Map([[token, [trade(19)]]]));
      expect(index.hasHistory(token, undefined, 20)).toBe(true);
    } finally {
      index.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
