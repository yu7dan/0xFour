import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import type * as SQLite from "node:sqlite";
import type { Listing, Snapshot, Trade } from "../src/lib/spot.ts";
import type { PublicLaunch } from "./launches.ts";

type Address = Listing["address"];
type Checkpoint = { block: number; hash: string };
type Archived = Listing & { observedAt: number };
const retentionBlocks = 200_000;
type LaunchIdentity = Pick<PublicLaunch, "address" | "source" | "tx" | "block">;

function open(path: string): SQLite.DatabaseSync {
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof SQLite;
  let db: SQLite.DatabaseSync | undefined;
  try {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    db = new DatabaseSync(path);
    db.exec(`
      PRAGMA busy_timeout = 1000;
      CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY, block INTEGER, hash TEXT, high INTEGER, revision INTEGER);
      INSERT OR IGNORE INTO state VALUES (1, NULL, NULL, 0, 0);
      CREATE TABLE IF NOT EXISTS listings (address TEXT PRIMARY KEY, tip INTEGER, data TEXT);
      CREATE INDEX IF NOT EXISTS latest ON listings(tip DESC);
      CREATE TABLE IF NOT EXISTS scans (market TEXT, first INTEGER, last INTEGER, PRIMARY KEY(market, first));
      CREATE INDEX IF NOT EXISTS expiry ON scans(last);
      CREATE TABLE IF NOT EXISTS trades (
        market TEXT, tx TEXT COLLATE NOCASE, idx INTEGER, block INTEGER, time INTEGER, buy INTEGER,
        price TEXT, amount TEXT, bnb TEXT, revision INTEGER, PRIMARY KEY(market, tx, idx)
      );
      CREATE INDEX IF NOT EXISTS timeline ON trades(market, block, idx);
      CREATE INDEX IF NOT EXISTS age ON trades(block);
    `);
    return db;
  } catch (error) {
    db?.close();
    const { code, errcode } = error as NodeJS.ErrnoException & { errcode?: number };
    // Read-only deployments may reject mkdir, opening the file, or the first SQLite write.
    if (path !== ":memory:" && (["EACCES", "EPERM", "EROFS", "ENOTDIR"].includes(code ?? "") ||
      (errcode !== undefined && [8, 14].includes(errcode & 255)))) return open(":memory:");
    throw error;
  }
}

function marketKey(address: Address, pair?: Address) {
  return pair ? `${address}:${pair}`.toLowerCase() : address.toLowerCase();
}

// Persist only public board fields. In particular, signed image URLs expire.
function archived(l: Listing, observedAt: number): Archived {
  const { address, launchTx, name, symbol, source, presetId, graduated, raised, target, price, trades, volume, block, created, trend } = l;
  return { address, launchTx, name, symbol, source, presetId, graduated, raised, target, price, trades, volume, block, created, trend, observedAt };
}

export interface MarketIndex {
  checkpoint(): Checkpoint | undefined;
  record(snapshot: Snapshot, trades: Map<Address, Trade[]>, parent?: Checkpoint, tipHash?: string, pairs?: Map<Address, Address>): void;
  recordRange(address: Address, pair: Address | undefined, from: number, to: number, trades: Trade[]): void;
  archive(launches: readonly LaunchIdentity[], exclude: Set<Address>): Archived[];
  hasHistory(address: Address, pair: Address | undefined, before: number): boolean;
  coveredFrom(address: Address, pair: Address | undefined, before: number): number;
  history(address: Address, pair: Address | undefined, before: number, limit: number): {
    history: Trade[];
    hasOlder: boolean;
    gap: boolean;
    before: number;
  };
  close(): void;
}

export function createMarketIndex(path: string): MarketIndex {
  let connection: SQLite.DatabaseSync | undefined;
  const database = () => (connection ??= open(path));

  function checkpoint(): Checkpoint | undefined {
    const row = database().prepare("SELECT block, hash FROM state WHERE hash IS NOT NULL").get();
    return row && { block: Number(row.block), hash: String(row.hash) };
  }

  function write(to: number, apply: (db: SQLite.DatabaseSync, scan: (key: string, from: number, trades: Trade[]) => void) => void) {
    const db = database();
    db.exec("BEGIN IMMEDIATE");
    try {
      const state = db.prepare("UPDATE state SET high = max(high, ?), revision = revision + 1 RETURNING high, revision").get(to)!;
      const cutoff = Number(state.high) - retentionBlocks + 1;
      const merge = db.prepare("DELETE FROM scans WHERE market = ? AND last >= ? AND first <= ? RETURNING first, last");
      const cover = db.prepare("INSERT INTO scans VALUES (?, ?, ?)");
      const save = db.prepare(`INSERT INTO trades VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(market, tx, idx) DO UPDATE SET block = excluded.block,
          time = CASE WHEN excluded.time = 0 AND block = excluded.block THEN time ELSE excluded.time END,
          buy = excluded.buy, price = excluded.price, amount = excluded.amount, bnb = excluded.bnb, revision = excluded.revision`);
      const removeStale = db.prepare("DELETE FROM trades WHERE market = ? AND block BETWEEN ? AND ? AND revision <> ?");
      apply(db, (key, start, trades) => {
        const from = Math.max(start, cutoff);
        if (to < from) return;
        // A successful scan replaces the entire interval, even if it returned no logs.
        for (const t of trades) {
          if (t.block < from || t.block > to) continue;
          save.run(key, t.tx, t.index, t.block, t.time || 0, Number(t.buy), t.price, t.amount, t.bnb, state.revision!);
        }
        removeStale.run(key, from, to, state.revision!);
        let first = from, last = to;
        for (const span of merge.all(key, from - 1, to + 1)) {
          first = Math.min(first, Number(span.first));
          last = Math.max(last, Number(span.last));
        }
        cover.run(key, first, last);
      });
      db.prepare("DELETE FROM trades WHERE block < ?").run(cutoff);
      db.prepare("DELETE FROM scans WHERE last < ?").run(cutoff);
      db.prepare("DELETE FROM listings WHERE tip < ?").run(cutoff);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  function recordRange(address: Address, pair: Address | undefined, from: number, to: number, trades: Trade[]): void {
    write(to, (_, scan) => scan(marketKey(address, pair), from, trades));
  }

  function coveredFrom(address: Address, pair: Address | undefined, before: number): number {
    const row = database().prepare(`SELECT first, high FROM scans CROSS JOIN state
      WHERE market = ? AND first < ? AND last >= ? ORDER BY first DESC LIMIT 1`)
      .get(marketKey(address, pair), before, before - 1);
    return row ? Math.min(before, Math.max(Number(row.first), Number(row.high) - retentionBlocks + 1)) : before;
  }

  return {
    checkpoint,
    recordRange,
    coveredFrom,
    close() {
      connection?.close();
      connection = undefined;
    },
    record(snapshot, trades, parent, tipHash, pairs) {
      const { from, to, timestamp, listings } = snapshot;
      write(to, (db, scan) => {
        const prior = checkpoint();
        if (prior && prior.block > to) return;
        const verified = prior?.block === parent?.block ? parent?.hash : undefined;
        if (prior && ((verified && prior.hash.toLowerCase() !== verified.toLowerCase()) ||
          (prior.block === to && tipHash && prior.hash.toLowerCase() !== tipHash.toLowerCase()))) {
          // No common ancestor is known. Never splice either venue onto an orphaned branch.
          db.exec("DELETE FROM trades; DELETE FROM scans; DELETE FROM listings;");
        }
        const save = db.prepare("INSERT OR REPLACE INTO listings VALUES (?, ?, ?)");
        const activity = new Map<string, Trade[]>();
        for (const [address, ticks] of trades) activity.set(marketKey(address), ticks);
        for (const listing of listings) {
          if (!listing.launchTx) continue;
          const key = marketKey(listing.address);
          save.run(key, to, JSON.stringify(archived(listing, timestamp)));
          const pair = pairs?.get(listing.address);
          if (!listing.graduated || pair) scan(marketKey(listing.address, pair), from, activity.get(key) ?? []);
        }
        db.prepare("UPDATE state SET block = ?, hash = ?").run(to, tipHash ?? null);
      });
    },
    archive(launches, exclude) {
      const rows: Archived[] = [];
      const wanted = new Map(launches.map((l) => [marketKey(l.address), l]));
      for (const address of exclude) wanted.delete(marketKey(address));
      if (!wanted.size) return rows;
      // Old databases may also contain observations from unrelated public launches.
      const find = database().prepare("SELECT data FROM listings WHERE address = ?");
      for (const [key, launch] of wanted) {
        const row = find.get(key);
        if (!row) continue;
        const item = JSON.parse(String(row.data)) as Archived;
        if (item.launchTx?.toLowerCase() !== launch.tx.toLowerCase() || marketKey(item.address) !== key ||
            item.source !== launch.source || item.block !== launch.block) continue;
        rows.push(archived(item, item.observedAt));
      }
      return rows.sort((a, b) => b.observedAt - a.observedAt);
    },
    hasHistory(address, pair, before) {
      return !!database().prepare("SELECT 1 FROM trades WHERE market = ? AND block < ? LIMIT 1").get(marketKey(address, pair), before);
    },
    history(address, pair, before, limit) {
      const db = database();
      const key = marketKey(address, pair);
      const query = db.prepare(`SELECT tx, idx, block, time, buy, price, amount, bnb FROM trades
        WHERE market = ? AND block < ? ORDER BY block DESC, idx DESC`);
      const history: Trade[] = [];
      let hasOlder = false;
      let cursor = before;
      for (const row of query.iterate(key, before)) {
        if (history.length >= limit && row.block !== cursor) {
          hasOlder = true;
          break;
        }
        cursor = Number(row.block);
        history.push({
          tx: row.tx as Trade["tx"], index: Number(row.idx), block: cursor, time: Number(row.time), buy: Boolean(row.buy),
          price: String(row.price), amount: String(row.amount), bnb: String(row.bnb),
        });
      }
      const gap = coveredFrom(address, pair, before) > Math.min(cursor, before - 1);
      return { history: history.reverse(), hasOlder, gap, before: cursor };
    },
  };
}
