/**
 * Sponsored 0-fee Relayer queue (`ARCHITECTURE.md` §7.2, `RES-06`, `RES-07`):
 * 1. Cheap format check (size, canonical Fr, relayerPacked == 0, valid recipient != pool)
 * 2. In-memory sliding-window rate limit (10/min/IP, 60/min/launch -> 429 + Retry-After)
 * 3. Pre-validation (chain state, Groth16 VK verify, eth_call simulation) BEFORE persistence or nonce lock
 * 4. Cross-process durable queue (max 4 in-flight, max 256 queued), pre-broadcast signedTx persistence,
 *    crash/restart reconciliation & same-nonce gas-bump replacement
 */
import {
  decodeErrorResult,
  encodeFunctionData,
  getAddress,
  isAddress,
  zeroAddress,
  type Address,
  type Hash,
  type Hex,
} from "viem";
import { POOL_ABI, decodeGroth16ProofForSolidity } from "@0xfour/sdk";
import { sha256HexString } from "./crypto.js";
import { SlidingWindowLimiter } from "./rate-limit.js";
import { DurableJobStore, sanitizeErrorMessage, type JobRecord } from "./store.js";

export type ClaimSimulationFailureReason =
  | "alreadySpent"
  | "invalidProof"
  | "notReady"
  | "rpcUnavailable";

const PROOF_REVERT_ERRORS = new Set([
  "InvalidProof",
  "NonCanonicalSignal",
  "RootMismatch",
  "DomainMismatch",
  "TierMismatch",
  "InvalidRecipient",
  "InvalidRelayerPacked",
  "InvalidPayoutBind",
  "UntrustedToken",
  "ZeroAddress",
]);

/**
 * Classifies `simulateContract(zkClaim)` errors using decoded ABI custom errors, raw 4-byte revert selectors,
 * and transport/RPC fault detection so AlreadySpent / NotSettled / RPC timeouts NEVER collapse into `invalidProof`.
 */
export function classifyClaimSimulationError(err: unknown): {
  ok: false;
  reason: ClaimSimulationFailureReason;
} {
  let decodedName: string | undefined;
  let revertData: Hex | undefined;
  let sawContractRevert = false;
  const messages: string[] = [];

  // Walk viem error cause chain cleanly
  const visited = new Set<unknown>();
  let cur: unknown = err;
  while (cur && typeof cur === "object" && !visited.has(cur)) {
    visited.add(cur);
    const rec = cur as Record<string, unknown>;
    if (typeof rec.shortMessage === "string") messages.push(rec.shortMessage);
    if (typeof rec.message === "string") messages.push(rec.message);
    if (typeof rec.details === "string") messages.push(rec.details);
    if (rec.name === "ContractFunctionRevertedError" || rec.code === 3) {
      sawContractRevert = true;
    }
    const data = rec.data;
    if (data && typeof data === "object" && typeof (data as Record<string, unknown>).errorName === "string") {
      decodedName = String((data as Record<string, unknown>).errorName);
      sawContractRevert = true;
      break;
    }
    if (typeof data === "string" && /^0x[0-9a-fA-F]{8,}$/.test(data)) {
      revertData = data as Hex;
      sawContractRevert = true;
    }
    cur = rec.cause;
  }

  if (!decodedName && revertData) {
    try {
      const decoded = decodeErrorResult({ abi: POOL_ABI, data: revertData });
      decodedName = decoded.errorName;
    } catch {
      // Unknown revert selector
    }
  }

  if (decodedName === "AlreadySpent") return { ok: false, reason: "alreadySpent" };
  if (decodedName === "NotSettled") return { ok: false, reason: "notReady" };
  if (decodedName && PROOF_REVERT_ERRORS.has(decodedName)) {
    return { ok: false, reason: "invalidProof" };
  }

  const combined = messages.join(" ").toLowerCase();
  if (combined.includes("alreadyspent")) return { ok: false, reason: "alreadySpent" };
  if (combined.includes("notsettled")) return { ok: false, reason: "notReady" };
  if (
    sawContractRevert ||
    combined.includes("invalidproof") ||
    combined.includes("execution reverted") ||
    combined.includes("rootmismatch") ||
    combined.includes("domainmismatch") ||
    combined.includes("invalidpayoutbind")
  ) {
    return { ok: false, reason: "invalidProof" };
  }

  return { ok: false, reason: "rpcUnavailable" };
}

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
  }): Promise<{ ok: true } | { ok: false; reason: ClaimSimulationFailureReason }>;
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
  private readonly stuckReplaceMs: number;
  private readonly nowMs: () => number;

  constructor(opts: {
    chainId: number;
    pool: Address;
    store: DurableJobStore;
    limiter: SlidingWindowLimiter;
    chain: RelayerChainAdapter;
    instanceId: string;
    leaseMs?: number;
    stuckReplaceMs?: number;
    nowMs?: () => number;
  }) {
    this.chainId = opts.chainId;
    this.pool = getAddress(opts.pool);
    this.store = opts.store;
    this.limiter = opts.limiter;
    this.chain = opts.chain;
    this.instanceId = opts.instanceId;
    this.leaseMs = opts.leaseMs ?? 30_000;
    this.stuckReplaceMs = opts.stuckReplaceMs ?? 60_000;
    this.nowMs = opts.nowMs ?? (() => Date.now());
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

    // Fast path for already persisted idempotent or conflicting nullifier (ALWAYS inspect state BEFORE txHash!)
    const existing = this.store.getByIdempotencyKey(idempotencyKey);
    if (existing) {
      if (existing.recipientDigest !== recipientDigest) {
        return { status: 409, body: { error: "nullifier_recipient_conflict" } };
      }
      if ((existing.state === "confirmed" || existing.state === "broadcast") && existing.txHash) {
        return { status: 200, body: { jobId: existing.publicJobId, txHash: existing.txHash, state: existing.state } };
      }
      if (
        existing.state === "queued" ||
        existing.state === "reserved" ||
        existing.state === "retryable" ||
        existing.state === "pendingUnknown"
      ) {
        return { status: 202, body: { jobId: existing.publicJobId, state: existing.state } };
      }
      // If existing.state === "failed", fall through to fresh pre-validation & re-enqueue!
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
      if (sim.reason === "rpcUnavailable") {
        return { status: 503, retryAfterSeconds: 5, body: { error: "rpc_unavailable", switchRelay: true } };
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
    if (
      enq.status === "duplicate" &&
      (enq.job.state === "confirmed" || enq.job.state === "broadcast") &&
      enq.job.txHash
    ) {
      return { status: 200, body: { jobId: enq.job.publicJobId, txHash: enq.job.txHash, state: enq.job.state } };
    }

    // Trigger immediate worker drain for low latency
    await this.processNextBatch();

    const updated = this.store.getByIdempotencyKey(idempotencyKey);
    if (
      updated &&
      (updated.state === "broadcast" || updated.state === "confirmed") &&
      updated.txHash
    ) {
      return { status: 200, body: { jobId: updated.publicJobId, txHash: updated.txHash, state: updated.state } };
    }
    if (updated?.state === "failed") {
      return {
        status: 503,
        body: { error: updated.lastError ? sanitizeErrorMessage(updated.lastError) : "relay_failed", switchRelay: true },
      };
    }
    // Queued or pendingUnknown under in-flight cap: return 202 + jobId (NEVER a fake zero hash or unconfirmed failed hash!)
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
        ? sanitizeErrorMessage(job.lastError)
        : undefined;
    const exposeTxHash =
      (job.state === "broadcast" || job.state === "confirmed") && job.txHash
        ? job.txHash
        : undefined;
    return {
      status: 200,
      body: {
        jobId: job.publicJobId,
        state: job.state,
        ...(exposeTxHash ? { txHash: exposeTxHash } : {}),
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
      // Pre-sign and persist signedTx + append-only candidateTxHashes BEFORE broadcasting (crash-safe & fenced!)
      const { signedTx, txHash } = await this.chain.signTransaction({
        to: job.payload.to,
        data: job.payload.calldata,
        value: BigInt(job.payload.valueWei),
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
      if (!rec.ok) return; // Lost lease/version fence — NEVER broadcast stale tx!
      version = rec.version;

      await this.chain.broadcastRawTransaction(signedTx);
      this.store.markState(job.id, "broadcast", {
        txHash,
        expectedVersion: version,
        expectedLeaseOwner: this.instanceId,
      });
    } catch (err) {
      const msg = sanitizeErrorMessage(err) || "broadcast_error";
      // Never allocate a new nonce on unknown broadcast failure -> enter pendingUnknown for replay/reconciliation!
      this.store.markState(job.id, "pendingUnknown", {
        lastError: msg,
        expectedVersion: version,
        expectedLeaseOwner: this.instanceId,
      });
    }
  }

  /**
   * Crash/restart reconciliation:
   * - Atomically acquires recovery leases (never races with another active lease owner!)
   * - Checks receipts across ALL candidate txHashes ever signed for the job's nonce
   * - Replays persisted signedTx for pendingUnknown jobs on the EXACT SAME nonce
   * - Replaces stuck pending txs with monotonically escalated gas-bump using lastAttemptAtMs backoff
   */
  async reconcileInFlight(opts?: { replaceStuckWithGasBump?: boolean }): Promise<void> {
    const jobs = this.store.claimRecoveryJobs({
      queue: "relayer",
      leaseOwner: this.instanceId,
      leaseMs: this.leaseMs,
      states: ["reserved", "broadcast", "pendingUnknown"],
    });

    for (const job of jobs) {
      let version = job.version;
      const fence = () => ({ expectedVersion: version, expectedLeaseOwner: this.instanceId });

      // Collect ALL candidate txHashes for this job's nonce (including earlier hashes superseded by gas-bump!)
      const candidateSet = new Set<Hash>();
      if (job.txHash) candidateSet.add(job.txHash);
      for (const h of job.payload.candidateTxHashes ?? []) candidateSet.add(h);
      const candidates = [...candidateSet];

      if (candidates.length > 0) {
        let confirmedHash: Hash | null = null;
        let revertedHash: Hash | null = null;
        for (const h of candidates) {
          const status = await this.chain.getReceiptStatus(h);
          if (status === "confirmed") {
            confirmedHash = h;
            break;
          }
          if (status === "reverted" && !revertedHash) {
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
          // Verify whether nullifier was already spent for the same recipient by a concurrent submitter
          const token = job.payload.summary.token as Address;
          const nullifier = BigInt(String(job.payload.summary.nullifier));
          const expectedRecipient = String(job.payload.summary.recipient);
          const onChain = await this.chain.findClaimedByNullifier(token, nullifier);
          if (onChain && onChain.recipient.toLowerCase() === expectedRecipient.toLowerCase()) {
            this.store.markState(job.id, "confirmed", {
              txHash: onChain.txHash,
              clearLease: true,
              ...fence(),
            });
          } else {
            this.store.markState(job.id, "failed", {
              lastError: onChain ? "conflict_other_recipient_won" : "reverted",
              clearLease: true,
              ...fence(),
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
            ...fence(),
          });
        } else {
          this.store.markState(job.id, "failed", {
            lastError: "conflict_other_recipient_won",
            clearLease: true,
            ...fence(),
          });
        }
        continue;
      }

      const lastAttempt = job.payload.lastAttemptAtMs ?? job.createdAtMs;
      const elapsedSinceAttempt = this.nowMs() - lastAttempt;
      const shouldReplaceWithGasBump =
        Boolean(opts?.replaceStuckWithGasBump) || elapsedSinceAttempt >= this.stuckReplaceMs;

      // For pendingUnknown with persisted signedTx (when not yet eligible for gas-bump replacement):
      // Re-broadcast the EXACT persisted signedTx on the exact same nonce (zero re-signing!)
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
            lastError: sanitizeErrorMessage(err) || "rebroadcast_error",
            ...fence(),
          });
        }
        continue;
      }

      // If crashed before signing/broadcast (no txHash/signedTx) or stuck past per-attempt backoff / bump requested:
      // Reuse the EXACT SAME nonce & calldata with monotonically escalating gasBumpLevel!
      if (!job.txHash || !job.payload.signedTx || shouldReplaceWithGasBump) {
        const nextGasBump =
          !job.txHash || !job.payload.signedTx
            ? 0
            : Math.min((job.payload.gasBumpLevel ?? 0) + 1, 5);
        await this.executeClaimedJob({ ...job, version }, nextGasBump);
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
