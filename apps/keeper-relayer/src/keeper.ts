/**
 * Permissionless Keeper queue (`ARCHITECTURE.md` §7.2):
 * Separate queue and separate signing account from Relayer and Creation Signer.
 * Handles `finalize`, `cancelExpired`, and per-address `refundFor` using ONLY public chain state.
 */
import { encodeFunctionData, getAddress, type Address, type Hash, type Hex } from "viem";
import { POOL_ABI } from "@0xfour/sdk";
import { sha256HexString } from "./crypto.js";
import { DurableJobStore, type JobRecord } from "./store.js";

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

  constructor(opts: {
    chainId: number;
    pool: Address;
    store: DurableJobStore;
    chain: KeeperChainAdapter;
    instanceId: string;
    leaseMs?: number;
  }) {
    this.chainId = opts.chainId;
    this.pool = getAddress(opts.pool);
    this.store = opts.store;
    this.chain = opts.chain;
    this.instanceId = opts.instanceId;
    this.leaseMs = opts.leaseMs ?? 30_000;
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
    if (job.nonce === null) {
      this.store.markState(job.id, "failed", { lastError: "missing_nonce", clearLease: true });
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
      this.store.recordSignedTx(job.id, txHash, { ...job.payload, signedTx });
      await this.chain.broadcastRawTransaction(signedTx);
      this.store.markState(job.id, "broadcast", { txHash });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "keeper_broadcast_error";
      this.store.markState(job.id, "pendingUnknown", { lastError: msg });
    }
  }

  async reconcileInFlight(opts?: { replaceStuckWithGasBump?: boolean }): Promise<void> {
    const jobs = this.store.listByQueueAndStates("keeper", [
      "reserved",
      "broadcast",
      "pendingUnknown",
    ]);
    for (const job of jobs) {
      if (job.txHash) {
        const st = await this.chain.getReceiptStatus(job.txHash);
        if (st === "confirmed") {
          this.store.markState(job.id, "confirmed", { clearLease: true });
          continue;
        }
        if (st === "reverted") {
          this.store.markState(job.id, "failed", { lastError: "reverted", clearLease: true });
          continue;
        }
      }
      if (!job.txHash || opts?.replaceStuckWithGasBump) {
        await this.executeJob(job, job.txHash ? 1 : 0);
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
}

/**
 * Autonomous production Keeper scanner:
 * Discovers all launches (including 0-ticket launches), enqueues `finalize` / `cancelExpired`
 * on window close or expiry, and computes per-address `Joined \ Refunded` diffs for `refundFor`.
 */
export class KeeperScanner {
  private readonly keeper: KeeperService;
  private readonly adapter: KeeperScannerAdapter;
  private running = false;

  constructor(opts: { keeper: KeeperService; adapter: KeeperScannerAdapter }) {
    this.keeper = opts.keeper;
    this.adapter = opts.adapter;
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

        // Unbound (0 tickets) or Active launch past endTime
        if ((st.status === 0 || st.status === 1) && st.endTime > 0 && nowSec >= st.endTime) {
          if (st.participantCount >= 3 && nowSec <= st.deadline) {
            const res = this.keeper.enqueueAction({ kind: "finalize", token });
            if (res === "enqueued") enqueued++;
          } else if (st.participantCount < 3 || nowSec > st.deadline) {
            const res = this.keeper.enqueueAction({ kind: "cancelExpired", token });
            if (res === "enqueued") enqueued++;
          }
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
                const res = this.keeper.enqueueAction({ kind: "refundFor", token, participant: p });
                if (res === "enqueued") enqueued++;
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
