import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import type * as SQLite from "node:sqlite";
import { getAddress, keccak256, type Address, type Hash, type Hex, type PublicClient } from "viem";
import { classicEvents, core, manager, openEvents } from "../src/lib/bsc.ts";
import { issuedToken, type Draft } from "../src/lib/issue.ts";
import { issuedOpenToken } from "../src/lib/openIssue.ts";
import { fourIconPath } from "./icons.ts";

type Source = "Classic" | "OpenFour";
type Profile = {
  name: string; symbol: string; description: string; image?: string;
  website?: string; twitter?: string; telegram?: string;
};
export type PublicLaunch = Profile & {
  address: Address; creator: Address; source: Source; tx: Hash; block: number; launchedAt: number;
};
type Intent = {
  source: Source; request: string; creator: Address; digest: Hash; value: string;
  start: number; cursor: number; profile: string;
};
type Chain = Pick<PublicClient, "getChainId" | "getBlockNumber" | "getBlock" | "getLogs" | "getTransaction" | "getTransactionReceipt">;
const venues: Record<Source, Address> = { Classic: manager as Address, OpenFour: core as Address };
const confirmations = 12;
// The wallet review lasts 30 seconds. Retain a much wider inclusion window for slow signers.
const inclusionBlocks = 12_000;

// Only the signed prepare handlers may write an intent. The browser never supplies a
// transaction hash for inclusion. Keep a commitment to the call, not a replayable signature.
export class LaunchStore {
  private db: SQLite.DatabaseSync;
  private snapshot?: { version: number; launches: PublicLaunch[] };
  private syncing?: Promise<void>;
  constructor(path: string) {
    const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof SQLite;
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA busy_timeout = 3000; PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS launches56 (
        source TEXT NOT NULL, request TEXT NOT NULL, creator TEXT NOT NULL,
        digest TEXT NOT NULL, value TEXT NOT NULL, profile TEXT NOT NULL,
        start INTEGER NOT NULL, cursor INTEGER NOT NULL,
        address TEXT UNIQUE, tx TEXT UNIQUE, block INTEGER, blockHash TEXT, launchedAt INTEGER,
        PRIMARY KEY(source, request)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS pending56 ON launches56(cursor) WHERE address IS NULL;
      CREATE TABLE IF NOT EXISTS checkpoint56 (id INTEGER PRIMARY KEY, block INTEGER, hash TEXT) STRICT;`);
  }
  close() { this.db.close(); }

  prepare(source: Source, creator: Address, call: { requestId: string; data: Hex; value: bigint },
    draft: Draft, image: string, tip: bigint) {
    const profile: Profile = {
      name: draft.name, symbol: draft.symbol, description: draft.desc, image,
      website: draft.webUrl || undefined, twitter: draft.twitterUrl || undefined,
      telegram: draft.telegramUrl || undefined,
    };
    const digest = keccak256(call.data);
    const saved = this.db.prepare(`INSERT INTO launches56
      (source, request, creator, digest, value, profile, start, cursor) VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(source,request) DO NOTHING`).run(source, call.requestId, getAddress(creator), digest,
        String(call.value), JSON.stringify(profile), tip + 1n, tip + 1n);
    if (!saved.changes && !this.db.prepare(`SELECT 1 FROM launches56 WHERE source=? AND request=?
        AND creator=? AND digest=? AND value=? AND address IS NULL`)
      .get(source, call.requestId, getAddress(creator), digest, String(call.value))) throw Error("launch_conflict");
  }

  list(): PublicLaunch[] {
    const version = Number(this.db.prepare("PRAGMA data_version").get()!.data_version);
    if (this.snapshot?.version === version) return this.snapshot.launches;
    const launches = this.db.prepare(`SELECT address, creator, source, tx, block, launchedAt, profile
      FROM launches56 WHERE address IS NOT NULL ORDER BY block DESC, tx`).all().map((row) => {
        const { profile, ...proof } = row;
        const data: Profile = JSON.parse(String(profile));
        return { ...data, ...proof, image: data.image && fourIconPath(data.image) } as PublicLaunch;
      });
    this.snapshot = { version, launches };
    return launches;
  }

  reconcile(chain: Chain) {
    return this.syncing ??= this.scan(chain).finally(() => { this.syncing = undefined; });
  }

  private async scan(chain: Chain) {
    if (!this.db.prepare("SELECT 1 FROM launches56 LIMIT 1").get()) return;
    if (await chain.getChainId() !== 56) throw Error("wrong_launch_chain");
    const tip = Number(await chain.getBlockNumber({ cacheTime: 0 })) - confirmations;
    const previous = this.db.prepare("SELECT block, hash FROM checkpoint56 WHERE id=1").get();
    if (previous) {
      if (tip < Number(previous.block)) return;
      const checkpoint = await chain.getBlock({ blockNumber: BigInt(Number(previous.block)) });
      if (checkpoint.hash !== previous.hash) {
        // A changed ancestor invalidates the scan cursor. Remove orphaned launches before replay.
        const rows = this.db.prepare("SELECT block, blockHash FROM launches56 WHERE address IS NOT NULL GROUP BY block, blockHash ORDER BY block DESC").all();
        for (const row of rows) {
          const block = await chain.getBlock({ blockNumber: BigInt(Number(row.block)) });
          if (block.hash === row.blockHash) break;
          this.snapshot = undefined;
          this.db.prepare(`UPDATE launches56 SET address=NULL, tx=NULL, block=NULL, blockHash=NULL,
            launchedAt=NULL WHERE blockHash=?`).run(row.blockHash!);
        }
        this.db.exec("UPDATE launches56 SET cursor=start WHERE address IS NULL; DELETE FROM checkpoint56");
      }
    }
    const pending = this.db.prepare("SELECT * FROM launches56 WHERE address IS NULL AND cursor<=? ORDER BY cursor").all(tip) as unknown as Intent[];
    if (!pending.length) return;
    const end = Math.min(tip, pending[0]!.cursor + 999);
    const anchor = await chain.getBlock({ blockNumber: BigInt(end) });
    const verified: { source: Source; address: Address; tx: Hash; block: number; launchedAt: number }[] = [];
    const matches = new Map<Hash, { intent: Intent; address: Address; block: number; hash: Hash }>();
    for (const source of ["Classic", "OpenFour"] as const) {
      const records = pending.filter(p => p.source === source && p.cursor <= end);
      if (!records.length) continue;
      const byId = new Map(records.map(p => [p.request, p]));
      const logs = await chain.getLogs({ address: venues[source], strict: true,
        event: source === "Classic" ? classicEvents[0] : openEvents[0],
        fromBlock: BigInt(records[0]!.cursor), toBlock: BigInt(end) });
      for (const log of logs) {
        const intent = byId.get(String(log.args.requestId));
        const block = Number(log.blockNumber);
        if (!intent || block < intent.cursor || block >= intent.start + inclusionBlocks || log.removed ||
            getAddress(log.args.creator) !== intent.creator) continue;
        matches.set(log.transactionHash, { intent, address: getAddress(log.args.token), block, hash: log.blockHash });
      }
    }
    for (const [tx, { intent, address, block, hash }] of matches) {
      const [transaction, receipt, canonical] = await Promise.all([
        chain.getTransaction({ hash: tx }), chain.getTransactionReceipt({ hash: tx }),
        chain.getBlock({ blockNumber: BigInt(block) }),
      ]);
      if (canonical.hash !== hash || receipt.blockHash !== hash || transaction.blockHash !== hash ||
          receipt.transactionHash !== tx || transaction.hash !== tx) throw Error("inconsistent_launch_block");
      const verify = intent.source === "Classic" ? issuedToken : issuedOpenToken;
      if (verify(receipt, intent.creator, intent.request) !== address ||
          transaction.to?.toLowerCase() !== venues[intent.source].toLowerCase() ||
          getAddress(transaction.from) !== intent.creator || keccak256(transaction.input) !== intent.digest ||
          String(transaction.value) !== intent.value) continue;
      verified.push({ source: intent.source, address, tx, block, launchedAt: Number(canonical.timestamp) });
    }
    if ((await chain.getBlock({ blockNumber: BigInt(end) })).hash !== anchor.hash) throw Error("launch_reorg");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const launch of verified) {
        const { intent, hash } = matches.get(launch.tx)!;
        this.db.prepare(`UPDATE launches56 SET address=?,tx=?,block=?,blockHash=?,launchedAt=?
          WHERE source=? AND request=? AND address IS NULL`)
          .run(launch.address, launch.tx, launch.block, hash, launch.launchedAt, launch.source, intent.request);
      }
      const advance = this.db.prepare("UPDATE launches56 SET cursor=? WHERE source=? AND request=? AND address IS NULL AND cursor=?");
      for (const p of pending) if (p.cursor <= end) advance.run(end + 1, p.source, p.request, p.cursor);
      this.db.prepare("DELETE FROM launches56 WHERE address IS NULL AND cursor-start>=?").run(inclusionBlocks);
      this.db.prepare("INSERT OR REPLACE INTO checkpoint56 VALUES (1,?,?)").run(end, anchor.hash);
      this.db.exec("COMMIT");
      if (verified.length) this.snapshot = undefined;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
}

let store: LaunchStore | undefined;
export function launchStore() {
  if (store) return store;
  const { CAT_LAUNCH_DB, RAILWAY_VOLUME_MOUNT_PATH, RAILWAY_ENVIRONMENT_ID, VITEST } = process.env;
  if (RAILWAY_ENVIRONMENT_ID && (!RAILWAY_VOLUME_MOUNT_PATH && !CAT_LAUNCH_DB || CAT_LAUNCH_DB === ":memory:")) {
    throw Error("launch_volume_required");
  }
  const path = VITEST ? ":memory:" : CAT_LAUNCH_DB || resolve(
    RAILWAY_VOLUME_MOUNT_PATH || resolve(tmpdir(), "0xcat"), "launches-56.sqlite");
  return store = new LaunchStore(path);
}
export function registeredLaunches() { return launchStore().list(); }
export function reconcileLaunches(chain: Chain) { return launchStore().reconcile(chain); }
