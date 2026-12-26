import type { Address, Hash, Log, PublicClient, TransactionReceipt } from "viem";
import { SdkClientError, asSdkError, assertNotAborted } from "./errors.js";

export interface ConfirmedSnapshot {
  block: bigint;
  blockHash: Hash;
  timestamp: bigint;
  fetchedAtMs: number;
  degraded: boolean;
  stale: boolean;
  unknown: string[];
  primaryClient: PublicClient;
  secondaryClient?: PublicClient;
}

export interface RpcManagerOptions {
  chainId: number;
  clients: readonly [PublicClient, PublicClient, ...PublicClient[]];
  timeoutMs?: number;
  maxSnapshotAgeMs?: number;
  nowMs?: () => number;
}

const DEFAULT_TIMEOUT_MS = 8_000;
const DEFAULT_MAX_SNAPSHOT_AGE_MS = 30_000;
const MAX_FAILOVER_ATTEMPTS = 3;
const LOG_CHUNK_SIZE = 5_000n;

async function withTimeout<T>(promise: Promise<T>, ms: number, signal?: AbortSignal): Promise<T> {
  assertNotAborted(signal);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;

  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new SdkClientError("rpcUnavailable", { retryable: true })), ms);
    if (signal) {
      onAbort = () => reject(new SdkClientError("cancelled", { retryable: false }));
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener("abort", onAbort);
  }
}

export class DualRpcManager {
  private readonly chainId: number;
  private readonly clients: readonly PublicClient[];
  private readonly timeoutMs: number;
  private readonly maxSnapshotAgeMs: number;
  private readonly nowMs: () => number;
  private lastSnapshot?: ConfirmedSnapshot;

  constructor(opts: RpcManagerOptions) {
    if (opts.clients.length < 2) {
      throw new SdkClientError("invalidInput", { retryable: false });
    }
    this.chainId = opts.chainId;
    this.clients = opts.clients;
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxSnapshotAgeMs = opts.maxSnapshotAgeMs ?? DEFAULT_MAX_SNAPSHOT_AGE_MS;
    this.nowMs = opts.nowMs ?? (() => Date.now());
  }

  get primary(): PublicClient {
    return this.clients[0]!;
  }

  async verifyChainId(signal?: AbortSignal): Promise<void> {
    const chainId = await this.callWithFailover((client) => client.getChainId(), signal);
    if (Number(chainId) !== this.chainId) {
      throw new SdkClientError("wrongChain", { retryable: false });
    }
  }

  /**
   * Computes a 3-confirmation snapshot across two healthy RPCs (`min(tipA, tipB) - 2`)
   * and verifies both agree on `blockHash`. Falls back transparently to degraded mode when
   * only one RPC is healthy or block hashes conflict.
   */
  async getConfirmedSnapshot(signal?: AbortSignal): Promise<ConfirmedSnapshot> {
    assertNotAborted(signal);
    const healthy: { client: PublicClient; tip: bigint; index: number }[] = [];
    const errors: string[] = [];

    for (let i = 0; i < this.clients.length; i++) {
      const client = this.clients[i]!;
      let tip: bigint | undefined;
      for (let attempt = 0; attempt < MAX_FAILOVER_ATTEMPTS; attempt++) {
        assertNotAborted(signal);
        try {
          const cid = await withTimeout(client.getChainId(), this.timeoutMs, signal);
          if (Number(cid) !== this.chainId) {
            throw new SdkClientError("wrongChain", { retryable: false });
          }
          tip = await withTimeout(client.getBlockNumber(), this.timeoutMs, signal);
          break;
        } catch (err) {
          if (err instanceof SdkClientError && (err.code === "wrongChain" || err.code === "cancelled")) {
            throw err;
          }
          if (attempt === MAX_FAILOVER_ATTEMPTS - 1) {
            errors.push(`rpc_${i}_unavailable`);
          }
        }
      }
      if (tip !== undefined) {
        healthy.push({ client, tip, index: i });
        if (healthy.length >= 2) break;
      }
    }

    if (healthy.length === 0) {
      if (this.lastSnapshot) {
        const age = this.nowMs() - this.lastSnapshot.fetchedAtMs;
        return {
          ...this.lastSnapshot,
          degraded: true,
          stale: true,
          unknown: [
            ...new Set([
              ...this.lastSnapshot.unknown,
              "rpc_all_unavailable",
              ...(age > this.maxSnapshotAgeMs ? ["snapshot_stale"] : []),
            ]),
          ],
        };
      }
      throw new SdkClientError("rpcUnavailable", { retryable: true });
    }

    if (healthy.length === 1) {
      const single = healthy[0]!;
      const h = single.tip >= 2n ? single.tip - 2n : 0n;
      const blk = await withTimeout(single.client.getBlock({ blockNumber: h }), this.timeoutMs, signal);
      const snap: ConfirmedSnapshot = {
        block: h,
        blockHash: blk.hash as Hash,
        timestamp: blk.timestamp,
        fetchedAtMs: this.nowMs(),
        degraded: true,
        stale: true,
        unknown: ["single_rpc_degraded", ...errors],
        primaryClient: single.client,
      };
      this.lastSnapshot = snap;
      return snap;
    }

    const a = healthy[0]!;
    const b = healthy[1]!;
    const minTip = a.tip < b.tip ? a.tip : b.tip;
    const h = minTip >= 2n ? minTip - 2n : 0n;

    const [blkA, blkB] = await Promise.all([
      withTimeout(a.client.getBlock({ blockNumber: h }), this.timeoutMs, signal),
      withTimeout(b.client.getBlock({ blockNumber: h }), this.timeoutMs, signal),
    ]);

    const hashMatch =
      typeof blkA.hash === "string" &&
      typeof blkB.hash === "string" &&
      blkA.hash.toLowerCase() === blkB.hash.toLowerCase();

    const unknown: string[] = [];
    if (!hashMatch) {
      unknown.push("rpc_block_hash_conflict");
    }

    const snap: ConfirmedSnapshot = {
      block: h,
      blockHash: blkA.hash as Hash,
      timestamp: blkA.timestamp,
      fetchedAtMs: this.nowMs(),
      degraded: !hashMatch,
      stale: !hashMatch,
      unknown,
      primaryClient: a.client,
      secondaryClient: b.client,
    };
    this.lastSnapshot = snap;
    return snap;
  }

  isSnapshotFresh(snap: ConfirmedSnapshot): boolean {
    return !snap.degraded && !snap.stale && this.nowMs() - snap.fetchedAtMs <= this.maxSnapshotAgeMs;
  }

  /**
   * Executes a read call with up to 3 failover attempts across configured RPC endpoints.
   */
  async callWithFailover<T>(
    fn: (client: PublicClient) => Promise<T>,
    signal?: AbortSignal,
    preferred?: PublicClient
  ): Promise<T> {
    const ordered = preferred
      ? [preferred, ...this.clients.filter((c) => c !== preferred)]
      : [...this.clients];

    let lastErr: unknown;
    let attempts = 0;

    for (const client of ordered) {
      for (let retry = 0; retry < 2 && attempts < MAX_FAILOVER_ATTEMPTS; retry++) {
        assertNotAborted(signal);
        attempts++;
        try {
          return await withTimeout(fn(client), this.timeoutMs, signal);
        } catch (err) {
          if (err instanceof SdkClientError && (err.code === "cancelled" || err.code === "wrongChain")) {
            throw err;
          }
          lastErr = err;
          // If it's a deterministic contract revert rather than transport/rate-limit error, don't mask it.
          const msg = err instanceof Error ? err.message.toLowerCase() : "";
          if (
            msg.includes("execution reverted") ||
            msg.includes("contractfunctionexecutionerror")
          ) {
            throw asSdkError(err, "reverted");
          }
        }
      }
      if (attempts >= MAX_FAILOVER_ATTEMPTS) break;
    }

    throw asSdkError(lastErr, "rpcUnavailable");
  }

  /**
   * Scans logs across [fromBlock, toBlock] in bounded chunks and deduplicates by (blockHash, txHash, logIndex).
   * Returns `{ logs, complete }` so callers can surface missing-page `unknown` entries cleanly.
   */
  async getLogsPaginated<TLog extends Log = Log>(params: {
    address: Address;
    event: unknown;
    args?: Record<string, unknown>;
    fromBlock: bigint;
    toBlock: bigint;
    signal?: AbortSignal;
    preferredClient?: PublicClient;
  }): Promise<{ logs: TLog[]; complete: boolean; missingRanges: string[] }> {
    const { address, event, args, fromBlock, toBlock, signal, preferredClient } = params;
    if (toBlock < fromBlock) {
      return { logs: [], complete: true, missingRanges: [] };
    }

    const dedup = new Map<string, TLog>();
    const missingRanges: string[] = [];

    let cursor = fromBlock;
    while (cursor <= toBlock) {
      assertNotAborted(signal);
      const end = cursor + LOG_CHUNK_SIZE - 1n < toBlock ? cursor + LOG_CHUNK_SIZE - 1n : toBlock;
      try {
        const chunk = await this.callWithFailover(
          (client) =>
            client.getLogs({
              address,
              event: event as never,
              args: args as never,
              fromBlock: cursor,
              toBlock: end,
            }) as Promise<TLog[]>,
          signal,
          preferredClient
        );
        for (const log of chunk) {
          const key = `${log.blockHash ?? "0x"}:${log.transactionHash ?? "0x"}:${String(log.logIndex ?? 0)}`;
          if (!dedup.has(key)) {
            dedup.set(key, log);
          }
        }
      } catch (err) {
        if (err instanceof SdkClientError && err.code === "cancelled") {
          throw err;
        }
        missingRanges.push(`${cursor.toString()}..${end.toString()}`);
      }
      cursor = end + 1n;
    }

    const logs = [...dedup.values()].sort((a, b) => {
      const blkA = a.blockNumber ?? 0n;
      const blkB = b.blockNumber ?? 0n;
      if (blkA !== blkB) return blkA < blkB ? -1 : 1;
      const idxA = Number(a.logIndex ?? 0);
      const idxB = Number(b.logIndex ?? 0);
      return idxA - idxB;
    });

    return {
      logs,
      complete: missingRanges.length === 0,
      missingRanges,
    };
  }

  /**
   * Waits for a transaction to reach 3 confirmations (tx block + 2 subsequent blocks) and verifies
   * the tx block hash matches canonical chain (detecting reorgs) and status === "success".
   */
  async waitForThreeConfirmations(
    hash: Hash,
    options?: { signal?: AbortSignal; nonce?: number; timeoutMs?: number }
  ): Promise<{ receipt: TransactionReceipt; confirmedBlock: bigint }> {
    const signal = options?.signal;
    const waitTimeout = options?.timeoutMs ?? 60_000;
    const deadlineMs = this.nowMs() + waitTimeout;

    let receipt: TransactionReceipt | undefined;

    while (this.nowMs() <= deadlineMs) {
      assertNotAborted(signal);
      try {
        receipt = await this.callWithFailover(
          (client) => client.getTransactionReceipt({ hash }),
          signal
        );
        if (receipt) break;
      } catch (err) {
        if (err instanceof SdkClientError && err.code === "cancelled") {
          throw err;
        }
        // Receipt not yet mined; keep polling until timeout.
      }
      await sleep(500, signal);
    }

    if (!receipt) {
      throw new SdkClientError("pendingUnknown", {
        retryable: true,
        txHash: hash,
        nonce: options?.nonce,
      });
    }

    if (receipt.status === "reverted") {
      throw new SdkClientError("reverted", {
        retryable: false,
        txHash: hash,
        nonce: options?.nonce,
      });
    }

    const targetBlock = receipt.blockNumber + 2n;
    while (this.nowMs() <= deadlineMs) {
      assertNotAborted(signal);
      try {
        const tip = await this.callWithFailover((client) => client.getBlockNumber(), signal);
        if (tip >= targetBlock) {
          // Verify block hash still matches canonical chain (reorg check)
          const canonical = await this.callWithFailover(
            (client) => client.getBlock({ blockNumber: receipt!.blockNumber }),
            signal
          );
          if (
            typeof canonical.hash === "string" &&
            canonical.hash.toLowerCase() !== receipt.blockHash.toLowerCase()
          ) {
            throw new SdkClientError("reorg", {
              retryable: true,
              txHash: hash,
              nonce: options?.nonce,
            });
          }
          return { receipt, confirmedBlock: receipt.blockNumber };
        }
      } catch (err) {
        if (err instanceof SdkClientError && (err.code === "reorg" || err.code === "cancelled")) {
          throw err;
        }
      }
      await sleep(500, signal);
    }

    throw new SdkClientError("pendingUnknown", {
      retryable: true,
      txHash: hash,
      nonce: options?.nonce,
    });
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new SdkClientError("cancelled", { retryable: false }));
      return;
    }
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new SdkClientError("cancelled", { retryable: false }));
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
  });
}
