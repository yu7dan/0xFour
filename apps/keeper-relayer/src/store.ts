/**
 * Cross-process durable SQLite job & nonce-lock store using Node 24's built-in `node:sqlite`.
 * - Enforces UNIQUE(idempotency_key), per-queue caps (4 in-flight, 256 queued), and per-sender nonce lock.
 * - Stores signed tx & public summary encrypted with AES-256-GCM; NEVER stores IPs, cookies, or private witness.
 */
import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import type { Address, Hash, Hex } from "viem";
import { decryptJson, encryptJson } from "./crypto.js";

export type QueueName = "relayer" | "keeper";
export type JobState =
  | "queued"
  | "reserved"
  | "broadcast"
  | "confirmed"
  | "pendingUnknown"
  | "retryable"
  | "failed";

export interface StoredJobPayload {
  to: Address;
  calldata: Hex;
  valueWei: string;
  signedTx?: Hex;
  /** Append-only list of all txHashes ever signed/broadcast for this job's nonce so replacements never lose an earlier mined tx. */
  candidateTxHashes?: Hash[];
  /** Highest gas-bump level used so far for this job's nonce. */
  gasBumpLevel?: number;
  /** Timestamp (ms) of the last sign/broadcast attempt, used for per-attempt backoff before escalating gas bump. */
  lastAttemptAtMs?: number;
  summary: Record<string, string | number | boolean>;
}

export function sanitizeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? "");
  return raw
    .replace(/https?:\/\/[^\s"'`]+/gi, "[redacted-url]")
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .slice(0, 120);
}

export interface JobRecord {
  id: number;
  publicJobId: string;
  queue: QueueName;
  idempotencyKey: string;
  sender: Address;
  state: JobState;
  recipientDigest: string;
  nonce: number | null;
  txHash: Hash | null;
  payload: StoredJobPayload;
  leaseOwner: string | null;
  leaseUntilMs: number | null;
  version: number;
  attempts: number;
  lastError: string | null;
  createdAtMs: number;
  updatedAtMs: number;
}

export const DEFAULT_MAX_IN_FLIGHT = 4;
export const DEFAULT_MAX_QUEUED = 256;

export class DurableJobStore {
  private readonly db: DatabaseSync;
  private readonly encKey: Buffer;
  private readonly maxInFlight: number;
  private readonly maxQueued: number;
  private readonly nowMs: () => number;

  constructor(opts: {
    dbPath: string;
    encryptionKey: Buffer;
    maxInFlight?: number;
    maxQueued?: number;
    nowMs?: () => number;
  }) {
    this.encKey = opts.encryptionKey;
    this.maxInFlight = opts.maxInFlight ?? DEFAULT_MAX_IN_FLIGHT;
    this.maxQueued = opts.maxQueued ?? DEFAULT_MAX_QUEUED;
    this.nowMs = opts.nowMs ?? (() => Date.now());

    this.db = new DatabaseSync(opts.dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS jobs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        public_job_id TEXT NOT NULL UNIQUE,
        queue TEXT NOT NULL,
        idempotency_key TEXT NOT NULL UNIQUE,
        sender TEXT NOT NULL,
        state TEXT NOT NULL,
        recipient_digest TEXT NOT NULL,
        nonce INTEGER,
        tx_hash TEXT,
        encrypted_payload TEXT NOT NULL,
        lease_owner TEXT,
        lease_until_ms INTEGER,
        version INTEGER NOT NULL DEFAULT 1,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_jobs_queue_state ON jobs(queue, state, id);

      CREATE TABLE IF NOT EXISTS sender_nonces (
        sender TEXT PRIMARY KEY,
        next_nonce INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );
    `);

    // Backward-compatible migrations for existing SQLite DBs
    const cols = this.db.prepare("PRAGMA table_info(jobs)").all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === "public_job_id")) {
      this.db.exec("ALTER TABLE jobs ADD COLUMN public_job_id TEXT;");
      const rows = this.db.prepare("SELECT id FROM jobs WHERE public_job_id IS NULL").all() as Array<{ id: number }>;
      const upd = this.db.prepare("UPDATE jobs SET public_job_id = ? WHERE id = ?");
      for (const r of rows) {
        upd.run(randomBytes(16).toString("hex"), r.id);
      }
    }
    if (!cols.some((c) => c.name === "version")) {
      this.db.exec("ALTER TABLE jobs ADD COLUMN version INTEGER NOT NULL DEFAULT 1;");
    }
    this.db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_public_id ON jobs(public_job_id);");
  }

  close(): void {
    this.db.close();
  }

  private withImmediateTx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // Ignore secondary rollback error.
      }
      throw err;
    }
  }

  private hydrate(row: Record<string, unknown>): JobRecord {
    return {
      id: Number(row.id),
      publicJobId: String(row.public_job_id),
      queue: row.queue as QueueName,
      idempotencyKey: String(row.idempotency_key),
      sender: String(row.sender) as Address,
      state: row.state as JobState,
      recipientDigest: String(row.recipient_digest),
      nonce: row.nonce === null || row.nonce === undefined ? null : Number(row.nonce),
      txHash: row.tx_hash === null || row.tx_hash === undefined ? null : (String(row.tx_hash) as Hash),
      payload: decryptJson<StoredJobPayload>(this.encKey, String(row.encrypted_payload)),
      leaseOwner: row.lease_owner ? String(row.lease_owner) : null,
      leaseUntilMs:
        row.lease_until_ms === null || row.lease_until_ms === undefined
          ? null
          : Number(row.lease_until_ms),
      version: Number(row.version ?? 1),
      attempts: Number(row.attempts),
      lastError: row.last_error ? String(row.last_error) : null,
      createdAtMs: Number(row.created_at_ms),
      updatedAtMs: Number(row.updated_at_ms),
    };
  }

  enqueue(input: {
    queue: QueueName;
    idempotencyKey: string;
    sender: Address;
    recipientDigest: string;
    payload: StoredJobPayload;
    allowRetryFailed?: boolean;
  }):
    | { status: "enqueued"; job: JobRecord }
    | { status: "duplicate"; job: JobRecord }
    | { status: "conflict"; job: JobRecord }
    | { status: "queue_full" } {
    return this.withImmediateTx(() => {
      const existing = this.db
        .prepare("SELECT * FROM jobs WHERE idempotency_key = ?")
        .get(input.idempotencyKey) as Record<string, unknown> | undefined;

      if (existing) {
        const job = this.hydrate(existing);
        if (job.recipientDigest !== input.recipientDigest) {
          return { status: "conflict", job };
        }
        if (input.allowRetryFailed && job.state === "failed") {
          const queuedRow = this.db
            .prepare(
              "SELECT COUNT(*) AS cnt FROM jobs WHERE queue = ? AND state IN ('queued','retryable')"
            )
            .get(input.queue) as { cnt: number };
          if (Number(queuedRow.cnt) >= this.maxQueued) {
            return { status: "queue_full" };
          }
          const now = this.nowMs();
          const encrypted = encryptJson(this.encKey, input.payload);
          this.db
            .prepare(
              `UPDATE jobs
               SET state = 'queued',
                   nonce = NULL,
                   tx_hash = NULL,
                   encrypted_payload = ?,
                   lease_owner = NULL,
                   lease_until_ms = NULL,
                   version = version + 1,
                   last_error = NULL,
                   updated_at_ms = ?
               WHERE id = ?`
            )
            .run(encrypted, now, job.id);
          const refreshed = this.db
            .prepare("SELECT * FROM jobs WHERE id = ?")
            .get(job.id) as Record<string, unknown>;
          return { status: "enqueued", job: this.hydrate(refreshed) };
        }
        return { status: "duplicate", job };
      }

      const queuedRow = this.db
        .prepare(
          "SELECT COUNT(*) AS cnt FROM jobs WHERE queue = ? AND state IN ('queued','retryable')"
        )
        .get(input.queue) as { cnt: number };

      if (Number(queuedRow.cnt) >= this.maxQueued) {
        return { status: "queue_full" };
      }

      const now = this.nowMs();
      const publicJobId = randomBytes(16).toString("hex");
      const encrypted = encryptJson(this.encKey, input.payload);
      const info = this.db
        .prepare(
          `INSERT INTO jobs (
            public_job_id, queue, idempotency_key, sender, state, recipient_digest,
            nonce, tx_hash, encrypted_payload, lease_owner, lease_until_ms,
            attempts, last_error, created_at_ms, updated_at_ms
          ) VALUES (?, ?, ?, ?, 'queued', ?, NULL, NULL, ?, NULL, NULL, 0, NULL, ?, ?)`
        )
        .run(
          publicJobId,
          input.queue,
          input.idempotencyKey,
          input.sender.toLowerCase(),
          input.recipientDigest,
          encrypted,
          now,
          now
        );

      const inserted = this.db
        .prepare("SELECT * FROM jobs WHERE id = ?")
        .get(Number(info.lastInsertRowid)) as Record<string, unknown>;

      return { status: "enqueued", job: this.hydrate(inserted) };
    });
  }

  /**
   * Atomically claims the next runnable job in `queue`, enforcing `maxInFlight <= 4`
   * and per-sender cross-process nonce locking. Reuses an already-reserved nonce if present.
   */
  claimNextJob(params: {
    queue: QueueName;
    sender: Address;
    leaseOwner: string;
    leaseMs: number;
    chainPendingNonce: number;
  }): JobRecord | null {
    return this.withImmediateTx(() => {
      const now = this.nowMs();
      const senderLower = params.sender.toLowerCase();

      const inFlightRow = this.db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM jobs
           WHERE queue = ? AND state IN ('reserved','broadcast','pendingUnknown')`
        )
        .get(params.queue) as { cnt: number };

      if (Number(inFlightRow.cnt) >= this.maxInFlight) {
        return null;
      }

      const candidate = this.db
        .prepare(
          `SELECT * FROM jobs
           WHERE queue = ? AND sender = ?
             AND state IN ('queued','retryable')
             AND (lease_until_ms IS NULL OR lease_until_ms <= ?)
           ORDER BY id ASC LIMIT 1`
        )
        .get(params.queue, senderLower, now) as Record<string, unknown> | undefined;

      if (!candidate) return null;

      const existingNonce =
        candidate.nonce === null || candidate.nonce === undefined
          ? null
          : Number(candidate.nonce);

      let assignedNonce: number;
      if (existingNonce !== null) {
        // NEVER allocate a new nonce for a job that already has one!
        assignedNonce = existingNonce;
      } else {
        const nonceRow = this.db
          .prepare("SELECT next_nonce FROM sender_nonces WHERE sender = ?")
          .get(senderLower) as { next_nonce: number } | undefined;

        const storedNext = nonceRow ? Number(nonceRow.next_nonce) : 0;
        assignedNonce = Math.max(storedNext, params.chainPendingNonce);

        this.db
          .prepare(
            `INSERT INTO sender_nonces (sender, next_nonce, updated_at_ms)
             VALUES (?, ?, ?)
             ON CONFLICT(sender) DO UPDATE SET next_nonce = excluded.next_nonce, updated_at_ms = excluded.updated_at_ms`
          )
          .run(senderLower, assignedNonce + 1, now);
      }

      this.db
        .prepare(
          `UPDATE jobs
           SET state = 'reserved',
               nonce = ?,
               lease_owner = ?,
               lease_until_ms = ?,
               version = version + 1,
               attempts = attempts + 1,
               updated_at_ms = ?
           WHERE id = ?`
        )
        .run(assignedNonce, params.leaseOwner, now + params.leaseMs, now, Number(candidate.id));

      const updated = this.db
        .prepare("SELECT * FROM jobs WHERE id = ?")
        .get(Number(candidate.id)) as Record<string, unknown>;

      return this.hydrate(updated);
    });
  }

  /**
   * Atomically acquires recovery leases for in-flight jobs whose lease is expired OR already held by `leaseOwner`.
   * Prevents another worker from concurrently signing/broadcasting while a valid lease is active,
   * and bumps `version` so any stale worker holding an older version fails its conditional write.
   */
  claimRecoveryJobs(params: {
    queue: QueueName;
    leaseOwner: string;
    leaseMs: number;
    states: readonly JobState[];
  }): JobRecord[] {
    if (params.states.length === 0) return [];
    return this.withImmediateTx(() => {
      const now = this.nowMs();
      const placeholders = params.states.map(() => "?").join(",");
      const rows = this.db
        .prepare(
          `SELECT id FROM jobs
           WHERE queue = ?
             AND state IN (${placeholders})
             AND (lease_until_ms IS NULL OR lease_until_ms <= ? OR lease_owner = ?)
           ORDER BY id ASC`
        )
        .all(params.queue, ...params.states, now, params.leaseOwner) as Array<{ id: number }>;

      const claimed: JobRecord[] = [];
      const upd = this.db.prepare(
        `UPDATE jobs
         SET lease_owner = ?, lease_until_ms = ?, version = version + 1, updated_at_ms = ?
         WHERE id = ?`
      );
      const sel = this.db.prepare("SELECT * FROM jobs WHERE id = ?");

      for (const r of rows) {
        upd.run(params.leaseOwner, now + params.leaseMs, now, r.id);
        const refreshed = sel.get(r.id) as Record<string, unknown> | undefined;
        if (refreshed) claimed.push(this.hydrate(refreshed));
      }
      return claimed;
    });
  }

  /**
   * Persists the signed transaction & precomputed txHash BEFORE broadcasting over RPC,
   * with optional atomic version + leaseOwner fencing.
   */
  recordSignedTx(
    id: number,
    txHash: Hash,
    payload: StoredJobPayload,
    fence?: { expectedVersion: number; expectedLeaseOwner: string }
  ): { ok: boolean; version: number } {
    return this.withImmediateTx(() => {
      const now = this.nowMs();
      const enc = encryptJson(this.encKey, payload);
      if (fence) {
        const res = this.db
          .prepare(
            `UPDATE jobs
             SET tx_hash = ?, encrypted_payload = ?, version = version + 1, updated_at_ms = ?
             WHERE id = ? AND version = ? AND lease_owner = ?`
          )
          .run(txHash, enc, now, id, fence.expectedVersion, fence.expectedLeaseOwner);
        if (Number(res.changes) === 0) {
          return { ok: false, version: fence.expectedVersion };
        }
        return { ok: true, version: fence.expectedVersion + 1 };
      }
      const res = this.db
        .prepare(
          `UPDATE jobs
           SET tx_hash = ?, encrypted_payload = ?, version = version + 1, updated_at_ms = ?
           WHERE id = ?`
        )
        .run(txHash, enc, now, id);
      const row = this.db.prepare("SELECT version FROM jobs WHERE id = ?").get(id) as { version: number } | undefined;
      return { ok: Number(res.changes) > 0, version: Number(row?.version ?? 1) };
    });
  }

  markState(
    id: number,
    state: JobState,
    opts?: {
      txHash?: Hash;
      lastError?: string | null;
      clearLease?: boolean;
      expectedVersion?: number;
      expectedLeaseOwner?: string;
    }
  ): { ok: boolean; version: number } {
    return this.withImmediateTx(() => {
      const now = this.nowMs();
      const row = this.db
        .prepare("SELECT tx_hash, lease_owner, lease_until_ms, version FROM jobs WHERE id = ?")
        .get(id) as Record<string, unknown> | undefined;
      if (!row) return { ok: false, version: opts?.expectedVersion ?? 0 };

      const currentVersion = Number(row.version ?? 1);
      if (opts?.expectedVersion !== undefined && currentVersion !== opts.expectedVersion) {
        return { ok: false, version: currentVersion };
      }
      if (
        opts?.expectedLeaseOwner !== undefined &&
        String(row.lease_owner ?? "") !== opts.expectedLeaseOwner
      ) {
        return { ok: false, version: currentVersion };
      }

      const nextTxHash = opts?.txHash ?? (row.tx_hash ? String(row.tx_hash) : null);
      const nextLeaseOwner = opts?.clearLease ? null : (row.lease_owner ? String(row.lease_owner) : null);
      const nextLeaseUntil =
        opts?.clearLease
          ? null
          : row.lease_until_ms === null || row.lease_until_ms === undefined
            ? null
            : Number(row.lease_until_ms);
      const safeErr =
        opts?.lastError === null || opts?.lastError === undefined
          ? null
          : sanitizeErrorMessage(opts.lastError);

      const res = this.db
        .prepare(
          `UPDATE jobs
           SET state = ?, tx_hash = ?, lease_owner = ?, lease_until_ms = ?,
               version = version + 1, last_error = ?, updated_at_ms = ?
           WHERE id = ? AND version = ?`
        )
        .run(
          state,
          nextTxHash,
          nextLeaseOwner,
          nextLeaseUntil,
          safeErr,
          now,
          id,
          currentVersion
        );
      return { ok: Number(res.changes) > 0, version: currentVersion + 1 };
    });
  }

  getByIdempotencyKey(key: string): JobRecord | null {
    const row = this.db
      .prepare("SELECT * FROM jobs WHERE idempotency_key = ?")
      .get(key) as Record<string, unknown> | undefined;
    return row ? this.hydrate(row) : null;
  }

  getByPublicJobId(publicJobId: string): JobRecord | null {
    if (!/^[a-f0-9]{32}$/.test(publicJobId)) return null;
    const row = this.db
      .prepare("SELECT * FROM jobs WHERE public_job_id = ?")
      .get(publicJobId) as Record<string, unknown> | undefined;
    return row ? this.hydrate(row) : null;
  }

  listByQueueAndStates(queue: QueueName, states: readonly JobState[]): JobRecord[] {
    if (states.length === 0) return [];
    const placeholders = states.map(() => "?").join(",");
    const rows = this.db
      .prepare(`SELECT * FROM jobs WHERE queue = ? AND state IN (${placeholders}) ORDER BY id ASC`)
      .all(queue, ...states) as Record<string, unknown>[];
    return rows.map((r) => this.hydrate(r));
  }

  getQueueCounts(queue: QueueName): {
    queued: number;
    inFlight: number;
    confirmed: number;
    failed: number;
  } {
    const rows = this.db
      .prepare("SELECT state, COUNT(*) AS cnt FROM jobs WHERE queue = ? GROUP BY state")
      .all(queue) as { state: JobState; cnt: number }[];

    let queued = 0;
    let inFlight = 0;
    let confirmed = 0;
    let failed = 0;

    for (const r of rows) {
      const c = Number(r.cnt);
      if (r.state === "queued" || r.state === "retryable") queued += c;
      else if (r.state === "reserved" || r.state === "broadcast" || r.state === "pendingUnknown")
        inFlight += c;
      else if (r.state === "confirmed") confirmed += c;
      else if (r.state === "failed") failed += c;
    }

    return { queued, inFlight, confirmed, failed };
  }
}
