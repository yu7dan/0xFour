/**
 * Sponsored 0-fee Relayer queue (`ARCHITECTURE.md` §7.2, `RES-06`, `RES-07`):
 * 1. Cheap format check (size, canonical Fr, relayerPacked == 0, valid recipient != pool)
 * 2. In-memory sliding-window rate limit (10/min/IP, 60/min/launch -> 429 + Retry-After)
 * 3. Pre-validation (chain state, Groth16 VK verify, eth_call simulation) BEFORE persistence or nonce lock
 * 4. Cross-process durable queue (max 4 in-flight, max 256 queued), pre-broadcast signedTx persistence,
 *    crash/restart reconciliation & same-nonce gas-bump replacement
 */
import { encodeFunctionData, getAddress, isAddress, zeroAddress, type Address, type Hash, type Hex } from "viem";
import { POOL_ABI, decodeGroth16ProofForSolidity } from "@0xfour/sdk";
import { sha256HexString } from "./crypto.js";
import { SlidingWindowLimiter } from "./rate-limit.js";
import { DurableJobStore, type JobRecord } from "./store.js";

const BN254_FR =
  21888242871839275222246405745257275088548364400416034343698204186575808495617n;
const MAX_BODY_BYTES = 32_768;

export interface IncomingRelayPayload {
  chainId: number;
  pool: Address;
  token: Address;
  proof: Hex;
  signals: readonly (string | bigint)[];
}

export interface RelayerChainAdapter {
  senderAddress: Address;
  getPendingNonce(sender: Address): Promise<number>;
  getLatestNonce(sender: Address): Promise<number>;
  verifyAndSimulateClaim(req: {
    token: Address;
    proof: Hex;
    signals: readonly [bigint, bigint, bigint, bigint, bigint, bigint, bigint];
  }): Promise<{ ok: true } | { ok: false; reason: "alreadySpent" | "invalidProof" | "notReady" }>;
  signTransaction(tx: {
    to: Address;
    data: Hex;
    value: bigint;
    nonce: number;
    gasBumpLevel: number;
  }): Promise<{ signedTx: Hex; txHash: Hash }>;
  broadcastRawTransaction(signedTx: Hex): Promise<Hash>;
  getReceiptStatus(txHash: Hash): Promise<"pending" | "confirmed" | "reverted">;
  findClaimedByNullifier(
    token: Address,
    nullifier: bigint
  ): Promise<{ txHash: Hash; recipient: Address } | null>;
}

export type RelayHttpResult =
  | { status: 200; body: { jobId?: string; txHash: Hash; state: string } }
  | { status: 202; body: { jobId: string; state: string } }
  | { status: 400 | 404 | 409 | 429 | 503; retryAfterSeconds?: number; body: { error: string; switchRelay?: boolean } };

export class RelayerService {
  private readonly chainId: number;
  private readonly pool: Address;
  private readonly store: DurableJobStore;
  private readonly limiter: SlidingWindowLimiter;
  private readonly chain: RelayerChainAdapter;
  private readonly instanceId: string;
  private readonly leaseMs: number;

  constructor(opts: {
    chainId: number;
    pool: Address;
    store: DurableJobStore;
    limiter: SlidingWindowLimiter;
    chain: RelayerChainAdapter;
    instanceId: string;
    leaseMs?: number;
  }) {
    this.chainId = opts.chainId;
    this.pool = getAddress(opts.pool);
    this.store = opts.store;
    this.limiter = opts.limiter;
    this.chain = opts.chain;
    this.instanceId = opts.instanceId;
    this.leaseMs = opts.leaseMs ?? 30_000;
  }

  /**
   * Validates, rate-limits, verifies, enqueues, and attempts immediate processing of a sponsored claim.
   * Client IP is ONLY used in RAM by `SlidingWindowLimiter` and is NEVER persisted or logged.
   */
  async handleSubmission(rawBody: string, clientIp: string): Promise<RelayHttpResult> {
    // 1. Cheap size & format check BEFORE rate-limiting or persistence
    if (Buffer.byteLength(rawBody, "utf8") > MAX_BODY_BYTES) {
      return { status: 400, body: { error: "payload_too_large" } };
    }

    let parsed: IncomingRelayPayload;
    try {
      parsed = JSON.parse(rawBody) as IncomingRelayPayload;
    } catch {
      return { status: 400, body: { error: "malformed_json" } };
    }

    const validated = this.validateShape(parsed);
    if (!validated.ok) {
      return { status: 400, body: { error: validated.error } };
    }

    const { token, proof, signals, recipient, nullifier } = validated;

    // 2. Sliding-window rate limit (10/min/IP, 60/min/launch -> 429 + Retry-After; 0 DB/nonce impact!)
    const limit = this.limiter.consume(clientIp, token);
    if (!limit.allowed) {
      return {
        status: 429,
        retryAfterSeconds: limit.retryAfterSeconds,
        body: { error: `rate_limited_${limit.scope}`, switchRelay: true },
      };
    }

    const idempotencyKey = `relay:${this.chainId}:${this.pool.toLowerCase()}:${token.toLowerCase()}:${nullifier.toString()}`;
    const recipientDigest = sha256HexString(`${token.toLowerCase()}:${recipient.toLowerCase()}`);

    // Fast path for already persisted idempotent or conflicting nullifier
    const existing = this.store.getByIdempotencyKey(idempotencyKey);
    if (existing) {
      if (existing.recipientDigest !== recipientDigest) {
        return { status: 409, body: { error: "nullifier_recipient_conflict" } };
      }
      if (existing.txHash) {
        return { status: 200, body: { jobId: existing.publicJobId, txHash: existing.txHash, state: existing.state } };
      }
      if (existing.state === "queued" || existing.state === "reserved" || existing.state === "retryable") {
        return { status: 202, body: { jobId: existing.publicJobId, state: existing.state } };
      }
    }

    // 3. Full proof & eth_call pre-validation BEFORE persisting or allocating any nonce (RES-07!)
    const sim = await this.chain.verifyAndSimulateClaim({ token, proof, signals });
    if (!sim.ok) {
      if (sim.reason === "alreadySpent") {
        // Check if on-chain winner paid the exact same recipient vs conflict!
        const onChain = await this.chain.findClaimedByNullifier(token, nullifier);
        if (onChain && onChain.recipient.toLowerCase() === recipient.toLowerCase()) {
          return { status: 200, body: { txHash: onChain.txHash, state: "confirmed" } };
        }
        return { status: 409, body: { error: "already_spent" } };
      }
      return { status: 400, body: { error: sim.reason } };
    }

    const decoded = decodeGroth16ProofForSolidity(proof);
    const calldata = encodeFunctionData({
      abi: POOL_ABI,
      functionName: "zkClaim",
      args: [token, decoded.pA, decoded.pB, decoded.pC, signals],
    });

    // 4. Durable idempotent enqueue (respects 256 queued cap; zero IP/plaintext request stored!)
    const enq = this.store.enqueue({
      queue: "relayer",
      idempotencyKey,
      sender: this.chain.senderAddress,
      recipientDigest,
      allowRetryFailed: true,
      payload: {
        to: this.pool,
        calldata,
        valueWei: "0",
        summary: {
          chainId: this.chainId,
          token,
          nullifier: nullifier.toString(),
          recipient,
        },
      },
    });

    if (enq.status === "queue_full") {
      return {
        status: 503,
        retryAfterSeconds: 10,
        body: { error: "queue_full", switchRelay: true },
      };
    }
    if (enq.status === "conflict") {
      return { status: 409, body: { error: "nullifier_recipient_conflict" } };
    }
    if (enq.status === "duplicate" && enq.job.txHash) {
      return { status: 200, body: { jobId: enq.job.publicJobId, txHash: enq.job.txHash, state: enq.job.state } };
    }

    // Trigger immediate worker drain for low latency
    await this.processNextBatch();

    const updated = this.store.getByIdempotencyKey(idempotencyKey);
    if (updated?.txHash) {
      return { status: 200, body: { jobId: updated.publicJobId, txHash: updated.txHash, state: updated.state } };
    }
    // Queued cleanly under in-flight cap (<= 4 in-flight): return 202 + jobId (NEVER a fake zero hash!)
    return {
      status: 202,
      body: {
        jobId: updated?.publicJobId ?? enq.job.publicJobId,
        state: updated?.state ?? "queued",
      },
    };
  }

  /**
   * Public status lookup by opaque random jobId (zero IP / witness / depositor data).
   */
  getJobStatus(jobId: string):
    | { status: 200; body: { jobId: string; state: string; txHash?: Hash; error?: string } }
    | { status: 404; body: { error: "job_not_found" } } {
    const job = this.store.getByPublicJobId(jobId);
    if (!job || job.queue !== "relayer") {
      return { status: 404, body: { error: "job_not_found" } };
    }
    const safeError =
      job.state === "failed" && job.lastError
        ? job.lastError.replace(/https?:\/\/[^\s"'`]+/gi, "[redacted-url]").slice(0, 120)
        : undefined;
    return {
      status: 200,
      body: {
        jobId: job.publicJobId,
        state: job.state,
        ...(job.txHash ? { txHash: job.txHash } : {}),
        ...(safeError ? { error: safeError } : {}),
      },
    };
  }

  /**
   * Claims and broadcasts queued relayer jobs up to the 4 in-flight concurrency cap.
   */
  async processNextBatch(): Promise<number> {
    let processed = 0;
    while (true) {
      const pendingNonce = await this.chain.getPendingNonce(this.chain.senderAddress);
      const job = this.store.claimNextJob({
        queue: "relayer",
        sender: this.chain.senderAddress,
        leaseOwner: this.instanceId,
        leaseMs: this.leaseMs,
        chainPendingNonce: pendingNonce,
      });
      if (!job) break;
      processed++;
      await this.executeClaimedJob(job, 0);
    }
    return processed;
  }

  private async executeClaimedJob(job: JobRecord, gasBumpLevel: number): Promise<void> {
    if (job.nonce === null) {
      this.store.markState(job.id, "failed", { lastError: "missing_nonce", clearLease: true });
      return;
    }

    try {
      // Pre-sign and persist signedTx + txHash BEFORE broadcasting (crash-safe!)
      const { signedTx, txHash } = await this.chain.signTransaction({
        to: job.payload.to,
        data: job.payload.calldata,
        value: BigInt(job.payload.valueWei),
        nonce: job.nonce,
        gasBumpLevel,
      });

      this.store.recordSignedTx(job.id, txHash, {
        ...job.payload,
        signedTx,
      });

      await this.chain.broadcastRawTransaction(signedTx);
      this.store.markState(job.id, "broadcast", { txHash });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "broadcast_error";
      // Never allocate a new nonce on unknown broadcast failure -> enter pendingUnknown for reconciliation!
      this.store.markState(job.id, "pendingUnknown", { lastError: msg });
    }
  }

  /**
   * Crash/restart reconciliation: inspects every reserved/broadcast/pendingUnknown job against chain state.
   * Re-broadcasts or replaces ONLY with the EXACT SAME nonce and calldata if still stuck.
   */
  async reconcileInFlight(opts?: { replaceStuckWithGasBump?: boolean }): Promise<void> {
    const jobs = this.store.listByQueueAndStates("relayer", [
      "reserved",
      "broadcast",
      "pendingUnknown",
    ]);

    for (const job of jobs) {
      if (job.txHash) {
        const status = await this.chain.getReceiptStatus(job.txHash);
        if (status === "confirmed") {
          this.store.markState(job.id, "confirmed", { clearLease: true });
          continue;
        }
        if (status === "reverted") {
          // Verify whether nullifier was already spent for the same recipient by a concurrent submitter
          const token = job.payload.summary.token as Address;
          const nullifier = BigInt(String(job.payload.summary.nullifier));
          const expectedRecipient = String(job.payload.summary.recipient);
          const onChain = await this.chain.findClaimedByNullifier(token, nullifier);
          if (onChain && onChain.recipient.toLowerCase() === expectedRecipient.toLowerCase()) {
            this.store.markState(job.id, "confirmed", {
              txHash: onChain.txHash,
              clearLease: true,
            });
          } else {
            this.store.markState(job.id, "failed", {
              lastError: onChain ? "conflict_other_recipient_won" : "reverted",
              clearLease: true,
            });
          }
          continue;
        }
      }

      // Still pending or crashed right after reserving nonce before broadcast:
      // Check if on-chain claim already settled via another tx first
      const token = job.payload.summary.token as Address;
      const nullifier = BigInt(String(job.payload.summary.nullifier));
      const expectedRecipient = String(job.payload.summary.recipient);
      const onChain = await this.chain.findClaimedByNullifier(token, nullifier);
      if (onChain) {
        if (onChain.recipient.toLowerCase() === expectedRecipient.toLowerCase()) {
          this.store.markState(job.id, "confirmed", {
            txHash: onChain.txHash,
            clearLease: true,
          });
        } else {
          this.store.markState(job.id, "failed", {
            lastError: "conflict_other_recipient_won",
            clearLease: true,
          });
        }
        continue;
      }

      // If crashed before broadcast (state === 'reserved' without txHash) or stuck and bump requested:
      // Reuse the EXACT SAME nonce & calldata (NEVER allocate a new nonce!)
      if (!job.txHash || opts?.replaceStuckWithGasBump) {
        await this.executeClaimedJob(job, job.txHash ? 1 : 0);
      }
    }
  }

  private validateShape(
    parsed: IncomingRelayPayload
  ):
    | {
        ok: true;
        token: Address;
        proof: Hex;
        signals: readonly [bigint, bigint, bigint, bigint, bigint, bigint, bigint];
        recipient: Address;
        nullifier: bigint;
      }
    | { ok: false; error: string } {
    if (!parsed || typeof parsed !== "object") {
      return { ok: false, error: "invalid_body" };
    }
    if (Number(parsed.chainId) !== this.chainId) {
      return { ok: false, error: "wrong_chain" };
    }
    if (!isAddress(parsed.pool) || getAddress(parsed.pool).toLowerCase() !== this.pool.toLowerCase()) {
      return { ok: false, error: "wrong_pool" };
    }
    if (!isAddress(parsed.token) || parsed.token.toLowerCase() === zeroAddress) {
      return { ok: false, error: "invalid_token" };
    }
    if (typeof parsed.proof !== "string" || !/^0x[0-9a-fA-F]{512}$/.test(parsed.proof)) {
      return { ok: false, error: "invalid_proof_hex" };
    }
    if (!Array.isArray(parsed.signals) || parsed.signals.length !== 7) {
      return { ok: false, error: "invalid_signals_length" };
    }

    const signals: bigint[] = [];
    for (const raw of parsed.signals) {
      let v: bigint;
      try {
        v = typeof raw === "bigint" ? raw : BigInt(String(raw));
      } catch {
        return { ok: false, error: "invalid_signal_integer" };
      }
      if (v < 0n || v >= BN254_FR) {
        return { ok: false, error: "non_canonical_signal" };
      }
      signals.push(v);
    }

    // v1 sponsored zero-fee: relayerPacked MUST be 0
    if (signals[5] !== 0n) {
      return { ok: false, error: "nonzero_relayer_packed" };
    }

    const nullifier = signals[2]!;
    if (nullifier === 0n) {
      return { ok: false, error: "zero_nullifier" };
    }

    const recVal = signals[4]!;
    if (recVal <= 0n || recVal >= 1n << 160n) {
      return { ok: false, error: "invalid_recipient" };
    }
    const recipient = getAddress(`0x${recVal.toString(16).padStart(40, "0")}`);
    if (
      recipient.toLowerCase() === zeroAddress ||
      recipient.toLowerCase() === this.pool.toLowerCase()
    ) {
      return { ok: false, error: "unsafe_recipient" };
    }

    return {
      ok: true,
      token: getAddress(parsed.token),
      proof: parsed.proof as Hex,
      signals: signals as unknown as readonly [
        bigint,
        bigint,
        bigint,
        bigint,
        bigint,
        bigint,
        bigint,
      ],
      recipient,
      nullifier,
    };
  }
}
