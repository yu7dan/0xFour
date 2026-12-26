/**
 * Permissionless Keeper queue (`ARCHITECTURE.md` §7.2):
 * Separate queue and separate signing account from Relayer and Creation Signer.
 * Handles `finalize`, `cancelExpired`, and per-address `refundFor` using ONLY public chain state.
 */
import { encodeFunctionData, getAddress, type Address, type Hash, type Hex } from "viem";
import { POOL_ABI } from "@0xfour/sdk";
import { sha256HexString } from "./crypto.js";
import { DurableJobStore, sanitizeErrorMessage, type JobRecord } from "./store.js";

export type KeeperAction =
  | { kind: "finalize"; token: Address }
  | { kind: "cancelExpired"; token: Address }
  | { kind: "refundFor"; token: Address; participant: Address };

export interface KeeperChainAdapter {
  senderAddress: Address;
  getPendingNonce(sender: Address): Promise<number>;
  signTransaction(tx: {
    to: Address;
    data: Hex;
    value: bigint;
    nonce: number;
    gasBumpLevel: number;
  }): Promise<{ signedTx: Hex; txHash: Hash }>;
  broadcastRawTransaction(signedTx: Hex): Promise<Hash>;
  getReceiptStatus(txHash: Hash): Promise<"pending" | "confirmed" | "reverted">;
}

export class KeeperService {
  private readonly chainId: number;
  private readonly pool: Address;
  private readonly store: DurableJobStore;
  private readonly chain: KeeperChainAdapter;
  private readonly instanceId: string;
  private readonly leaseMs: number;
  private readonly stuckReplaceMs: number;
  private readonly nowMs: () => number;

  constructor(opts: {
    chainId: number;
    pool: Address;
    store: DurableJobStore;
    chain: KeeperChainAdapter;
    instanceId: string;
    leaseMs?: number;
    stuckReplaceMs?: number;
    nowMs?: () => number;
  }) {
    this.chainId = opts.chainId;
    this.pool = getAddress(opts.pool);
    this.store = opts.store;
    this.chain = opts.chain;
    this.instanceId = opts.instanceId;
    this.leaseMs = opts.leaseMs ?? 30_000;
    this.stuckReplaceMs = opts.stuckReplaceMs ?? 60_000;
    this.nowMs = opts.nowMs ?? (() => Date.now());
  }

  enqueueAction(action: KeeperAction): "enqueued" | "duplicate" | "queue_full" {
    const token = getAddress(action.token);
    const participant = action.kind === "refundFor" ? getAddress(action.participant) : undefined;
    const key = `keeper:${this.chainId}:${this.pool.toLowerCase()}:${token.toLowerCase()}:${action.kind}:${participant?.toLowerCase() ?? ""}`;

    let calldata: Hex;
    if (action.kind === "finalize") {
      calldata = encodeFunctionData({
        abi: POOL_ABI,
        functionName: "finalize",
        args: [token],
      });
    } else if (action.kind === "cancelExpired") {
      calldata = encodeFunctionData({
        abi: POOL_ABI,
        functionName: "cancelExpired",
        args: [token],
      });
    } else {
      calldata = encodeFunctionData({
        abi: POOL_ABI,
        functionName: "refundFor",
        args: [token, participant!],
      });
    }

    const res = this.store.enqueue({
      queue: "keeper",
      idempotencyKey: key,
      sender: this.chain.senderAddress,
      recipientDigest: sha256HexString(key),
      allowRetryFailed: true,
      payload: {
        to: this.pool,
        calldata,
        valueWei: "0",
        summary: {
          chainId: this.chainId,
          token,
          action: action.kind,
          ...(participant ? { participant } : {}),
        },
      },
    });

    if (res.status === "queue_full") return "queue_full";
    if (res.status === "duplicate") return "duplicate";
    return "enqueued";
  }

  async processNextBatch(): Promise<number> {
    let processed = 0;
    while (true) {
      const pendingNonce = await this.chain.getPendingNonce(this.chain.senderAddress);
      const job = this.store.claimNextJob({
        queue: "keeper",
        sender: this.chain.senderAddress,
        leaseOwner: this.instanceId,
        leaseMs: this.leaseMs,
        chainPendingNonce: pendingNonce,
      });
      if (!job) break;
      processed++;
      await this.executeJob(job, 0);
    }
    return processed;
  }

  private async executeJob(job: JobRecord, gasBumpLevel: number): Promise<void> {
    let version = job.version;
    if (job.nonce === null) {
      this.store.markState(job.id, "failed", {
        lastError: "missing_nonce",
        clearLease: true,
        expectedVersion: version,
        expectedLeaseOwner: this.instanceId,
      });
      return;
    }
    try {
      const { signedTx, txHash } = await this.chain.signTransaction({
        to: job.payload.to,
        data: job.payload.calldata,
        value: 0n,
        nonce: job.nonce,
        gasBumpLevel,
      });
      const prevCandidates = job.payload.candidateTxHashes ?? [];
      const candidateTxHashes: Hash[] = prevCandidates.includes(txHash)
        ? [...prevCandidates]
        : [...prevCandidates, txHash];
      if (job.txHash && !candidateTxHashes.includes(job.txHash)) {
        candidateTxHashes.unshift(job.txHash);
      }

      const rec = this.store.recordSignedTx(
        job.id,
        txHash,
        {
          ...job.payload,
          signedTx,
          candidateTxHashes,
          gasBumpLevel,
          lastAttemptAtMs: this.nowMs(),
        },
        { expectedVersion: version, expectedLeaseOwner: this.instanceId }
      );
      if (!rec.ok) return;
      version = rec.version;

      await this.chain.broadcastRawTransaction(signedTx);
      this.store.markState(job.id, "broadcast", {
        txHash,
        expectedVersion: version,
        expectedLeaseOwner: this.instanceId,
      });
    } catch (err) {
      const msg = sanitizeErrorMessage(err) || "keeper_broadcast_error";
      this.store.markState(job.id, "pendingUnknown", {
        lastError: msg,
        expectedVersion: version,
        expectedLeaseOwner: this.instanceId,
      });
    }
  }

  async reconcileInFlight(opts?: { replaceStuckWithGasBump?: boolean }): Promise<void> {
    const jobs = this.store.claimRecoveryJobs({
      queue: "keeper",
      leaseOwner: this.instanceId,
      leaseMs: this.leaseMs,
      states: ["reserved", "broadcast", "pendingUnknown"],
    });
    for (const job of jobs) {
      let version = job.version;
      const fence = () => ({ expectedVersion: version, expectedLeaseOwner: this.instanceId });

      const candidateSet = new Set<Hash>();
      if (job.txHash) candidateSet.add(job.txHash);
      for (const h of job.payload.candidateTxHashes ?? []) candidateSet.add(h);
      const candidates = [...candidateSet];

      if (candidates.length > 0) {
        let confirmedHash: Hash | null = null;
        let revertedHash: Hash | null = null;
        for (const h of candidates) {
          const st = await this.chain.getReceiptStatus(h);
          if (st === "confirmed") {
            confirmedHash = h;
            break;
          }
          if (st === "reverted" && !revertedHash) {
            revertedHash = h;
          }
        }
        if (confirmedHash) {
          this.store.markState(job.id, "confirmed", {
            txHash: confirmedHash,
            clearLease: true,
            ...fence(),
          });
          continue;
        }
        if (revertedHash) {
          this.store.markState(job.id, "failed", {
            lastError: "reverted",
            clearLease: true,
            ...fence(),
          });
          continue;
        }
      }

      const lastAttempt = job.payload.lastAttemptAtMs ?? job.createdAtMs;
      const elapsedSinceAttempt = this.nowMs() - lastAttempt;
      const shouldReplaceWithGasBump =
        Boolean(opts?.replaceStuckWithGasBump) || elapsedSinceAttempt >= this.stuckReplaceMs;

      if (job.state === "pendingUnknown" && job.payload.signedTx && job.txHash && !shouldReplaceWithGasBump) {
        try {
          await this.chain.broadcastRawTransaction(job.payload.signedTx);
          const rec = this.store.recordSignedTx(
            job.id,
            job.txHash,
            { ...job.payload, lastAttemptAtMs: this.nowMs() },
            fence()
          );
          if (!rec.ok) continue;
          version = rec.version;
          this.store.markState(job.id, "broadcast", { txHash: job.txHash, ...fence() });
        } catch (err) {
          this.store.markState(job.id, "pendingUnknown", {
            lastError: sanitizeErrorMessage(err) || "keeper_rebroadcast_error",
            ...fence(),
          });
        }
        continue;
      }

      if (!job.txHash || !job.payload.signedTx || shouldReplaceWithGasBump) {
        const nextGasBump =
          !job.txHash || !job.payload.signedTx
            ? 0
            : Math.min((job.payload.gasBumpLevel ?? 0) + 1, 5);
        await this.executeJob({ ...job, version }, nextGasBump);
      }
    }
  }
}

export interface KeeperScanLaunchState {
  status: number; // 0 Unbound, 1 Active, 2 Settled, 3 Cancelled
  participantCount: number;
  endTime: number;
  deadline: number;
  dueRefunds: bigint;
}

export interface KeeperScannerAdapter {
  listTokens(): Promise<readonly Address[]>;
  nowSec(): Promise<number>;
  getLaunchState(token: Address): Promise<KeeperScanLaunchState | null>;
  getJoinedParticipants(token: Address): Promise<readonly Address[]>;
  hasRefunded(token: Address, participant: Address): Promise<boolean>;
  /** Optional eth_call pre-simulation before enqueueing to prevent spamming guaranteed-reverting txs. */
  simulateAction?(action: KeeperAction): Promise<{ ok: boolean; reason?: string }>;
}

/**
 * Autonomous production Keeper scanner:
 * Discovers all launches (including 0-ticket launches), matches exact contract timing:
 * - `endTime <= t < deadline` -> `finalize(token)` for ALL N (including 0..2 tickets which cancels cleanly)
 * - `t >= deadline` -> `cancelExpired(token)`
 * - Settled/Cancelled with `dueRefunds > 0` -> per-address `Joined \ Refunded` diffs for `refundFor`
 */
export class KeeperScanner {
  private readonly keeper: KeeperService;
  private readonly adapter: KeeperScannerAdapter;
  private running = false;

  constructor(opts: { keeper: KeeperService; adapter: KeeperScannerAdapter }) {
    this.keeper = opts.keeper;
    this.adapter = opts.adapter;
  }

  private async tryEnqueue(action: KeeperAction): Promise<boolean> {
    if (this.adapter.simulateAction) {
      try {
        const sim = await this.adapter.simulateAction(action);
        if (!sim.ok) return false;
      } catch {
        return false;
      }
    }
    return this.keeper.enqueueAction(action) === "enqueued";
  }

  async scanAndProcess(): Promise<{
    scanned: number;
    enqueued: number;
    processed: number;
  }> {
    if (this.running) return { scanned: 0, enqueued: 0, processed: 0 };
    this.running = true;
    try {
      await this.keeper.reconcileInFlight();
      const [tokens, nowSec] = await Promise.all([
        this.adapter.listTokens(),
        this.adapter.nowSec(),
      ]);

      let enqueued = 0;
      for (const token of tokens) {
        let st: KeeperScanLaunchState | null = null;
        try {
          st = await this.adapter.getLaunchState(token);
        } catch {
          continue;
        }
        if (!st) continue;

        // Exact contract rules (`ZeroXFourLaunchPool.sol:351-367, 496-502`):
        // - endTime <= t < deadline -> ALWAYS call finalize() (cancels cleanly when N < 3, settles when N >= 3)
        // - t >= deadline -> call cancelExpired()
        if ((st.status === 0 || st.status === 1) && st.endTime > 0 && nowSec >= st.endTime) {
          const action: KeeperAction =
            st.deadline > 0 && nowSec >= st.deadline
              ? { kind: "cancelExpired", token }
              : { kind: "finalize", token };
          if (await this.tryEnqueue(action)) enqueued++;
          continue;
        }

        // Settled or Cancelled launch with remaining unpaid refunds -> per-address refundFor
        if ((st.status === 2 || st.status === 3) && st.dueRefunds > 0n) {
          let participants: readonly Address[] = [];
          try {
            participants = await this.adapter.getJoinedParticipants(token);
          } catch {
            continue;
          }
          const seen = new Set<string>();
          for (const rawP of participants) {
            const p = getAddress(rawP);
            const key = p.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            try {
              const already = await this.adapter.hasRefunded(token, p);
              if (!already) {
                if (await this.tryEnqueue({ kind: "refundFor", token, participant: p })) {
                  enqueued++;
                }
              }
            } catch {
              // skip on transient RPC error; next scan tick will retry
            }
          }
        }
      }

      const processed = await this.keeper.processNextBatch();
      return { scanned: tokens.length, enqueued, processed };
    } finally {
      this.running = false;
    }
  }
}
