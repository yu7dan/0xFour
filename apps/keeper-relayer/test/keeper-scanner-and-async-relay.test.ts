import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import {
  createPublicClient,
  custom,
  encodeErrorResult,
  keccak256,
  toHex,
  type Address,
  type Hash,
  type Hex,
} from "viem";
import { bscTestnet } from "viem/chains";
import { POOL_ABI, decodeGroth16ProofForSolidity } from "@0xfour/sdk";
import {
  CreationSignerService,
  DurableJobStore,
  KeeperScanner,
  KeeperService,
  RelayerService,
  SlidingWindowLimiter,
  classifyClaimSimulationError,
  createServiceHttpServer,
  deriveAesKey,
  type KeeperChainAdapter,
  type RelayerChainAdapter,
} from "../src/index.js";

const CHAIN_ID = 97;
const POOL = "0x0000000000000000000000000000000000001004" as Address;
const TOKEN_A = "0x0000000000000000000000000000000000002001" as Address;
const TOKEN_B = "0x0000000000000000000000000000000000002002" as Address;
const TOKEN_C = "0x0000000000000000000000000000000000002003" as Address;
const USER_1 = "0x000000000000000000000000000000000000a001" as Address;
const USER_2 = "0x000000000000000000000000000000000000a002" as Address;
const RELAYER_SENDER = "0x0000000000000000000000000000000000003001" as Address;
const KEEPER_SENDER = "0x0000000000000000000000000000000000003002" as Address;
const WBNB = "0x0000000000000000000000000000000000001005" as Address;
const VALID_PROOF = ("0x" + "11".repeat(256)) as Hex;

const tempDirs: string[] = [];
function makeTmpDb(): string {
  const d = mkdtempSync(resolve(tmpdir(), "0xfour-pr23-"));
  tempDirs.push(d);
  return resolve(d, "jobs.sqlite");
}

afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function makeRelayBody(nullifier: bigint, recIdx: number): string {
  return JSON.stringify({
    chainId: CHAIN_ID,
    pool: POOL,
    token: TOKEN_A,
    proof: VALID_PROOF,
    signals: ["1", "2", nullifier.toString(), "0", BigInt(0x20000 + recIdx).toString(), "0", "9"],
  });
}

describe("PR #23: Async Relayer 202 + GET /api/relay/:jobId and Autonomous KeeperScanner", () => {
  it("returns 202 + opaque jobId (never zero hash) when queued under 4 in-flight cap and resolves via GET /api/relay/:jobId", async () => {
    const store = new DurableJobStore({
      dbPath: makeTmpDb(),
      encryptionKey: deriveAesKey("pr23-test-secret"),
    });
    const receipts = new Map<Hash, "pending" | "confirmed" | "reverted">();
    let nonceCounter = 0;

    const chain: RelayerChainAdapter = {
      senderAddress: RELAYER_SENDER,
      getPendingNonce: async () => nonceCounter,
      getLatestNonce: async () => nonceCounter,
      verifyAndSimulateClaim: async () => ({ ok: true }),
      signTransaction: async ({ nonce, data }) => {
        const signedTx = toHex(`${nonce}:${data}`);
        return { signedTx, txHash: keccak256(signedTx) };
      },
      broadcastRawTransaction: async (signedTx) => {
        const h = keccak256(signedTx);
        nonceCounter++;
        receipts.set(h, "pending");
        return h;
      },
      getReceiptStatus: async (h) => receipts.get(h) ?? "pending",
      findClaimedByNullifier: async () => null,
    };

    const relayer = new RelayerService({
      chainId: CHAIN_ID,
      pool: POOL,
      store,
      limiter: new SlidingWindowLimiter(),
      chain,
      instanceId: "r-1",
    });
    const issuer = new CreationSignerService({
      presetId: 1n,
      wrappedNative: WBNB,
      signer: { signCreateTokenPayload: async () => ("0x" + "11".repeat(65)) as Hex },
    });

    const srv = createServiceHttpServer({ store, relayer, issuer });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const port = (srv.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}`;

    try {
      // Fill all 4 in-flight slots (stay pending)
      const inFlightHashes: Hash[] = [];
      for (let i = 1; i <= 4; i++) {
        const res = await relayer.handleSubmission(makeRelayBody(BigInt(i), i), `10.0.0.${i}`);
        expect(res.status).toBe(200);
        if (res.status === 200) {
          expect(res.body.txHash).not.toBe("0x" + "00".repeat(32));
          inFlightHashes.push(res.body.txHash);
        }
      }

      // 5th submission MUST return 202 + jobId and NO fake zero txHash!
      const fifth = await relayer.handleSubmission(makeRelayBody(5n, 5), "10.0.0.5");
      expect(fifth.status).toBe(202);
      if (fifth.status !== 202) throw new Error("expected 202");
      expect(fifth.body.jobId).toMatch(/^[a-f0-9]{32}$/);
      expect("txHash" in fifth.body).toBe(false);

      // Poll GET /api/relay/:jobId while queued
      const poll1 = await fetch(`${base}/api/relay/${fifth.body.jobId}`);
      expect(poll1.status).toBe(200);
      const j1 = (await poll1.json()) as { state: string; txHash?: string };
      expect(j1.state).toBe("queued");
      expect(j1.txHash).toBeUndefined();

      // Confirm 1st in-flight tx -> reconcile + drain -> 5th job broadcasts real txHash!
      receipts.set(inFlightHashes[0]!, "confirmed");
      await relayer.reconcileInFlight();
      await relayer.processNextBatch();

      const poll2 = await fetch(`${base}/api/relay/${fifth.body.jobId}`);
      expect(poll2.status).toBe(200);
      const j2 = (await poll2.json()) as { state: string; txHash?: string };
      expect(j2.state).toBe("broadcast");
      expect(j2.txHash).toMatch(/^0x[a-f0-9]{64}$/);
      expect(j2.txHash).not.toBe("0x" + "00".repeat(32));

      // Malformed jobId returns 400; valid-hex unknown jobId returns 404 (both Cache-Control: no-store)
      const malformed = await fetch(`${base}/api/relay/nonexistent`);
      expect(malformed.status).toBe(400);
      expect(malformed.headers.get("cache-control")).toBe("no-store");

      const notFound = await fetch(`${base}/api/relay/${"0".repeat(32)}`);
      expect(notFound.status).toBe(404);
      expect(notFound.headers.get("cache-control")).toBe("no-store");
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
      store.close();
    }
  });

  it("KeeperScanner matches exact contract timing (finalize for endTime<=t<deadline even N=0..2, cancelExpired only for t>=deadline), blocks reverting simulations, and retries failed actions", async () => {
    const store = new DurableJobStore({
      dbPath: makeTmpDb(),
      encryptionKey: deriveAesKey("pr23-keeper-secret"),
    });

    const TOKEN_D = "0x0000000000000000000000000000000000002004" as Address;
    let nextNonce = 0;
    let failFirstTx = true;
    const broadcasts: { data: Hex; txHash: Hash }[] = [];
    const receipts = new Map<Hash, "pending" | "confirmed" | "reverted">();
    const simulatedActions: string[] = [];

    const chain: KeeperChainAdapter = {
      senderAddress: KEEPER_SENDER,
      getPendingNonce: async () => nextNonce,
      signTransaction: async ({ nonce, data }) => {
        const signedTx = toHex(`${nonce}:${data}`);
        return { signedTx, txHash: keccak256(signedTx) };
      },
      broadcastRawTransaction: async (signedTx) => {
        const h = keccak256(signedTx);
        nextNonce++;
        const decoded = Buffer.from(signedTx.slice(2), "hex").toString("utf8");
        const data = decoded.slice(decoded.indexOf(":") + 1) as Hex;
        broadcasts.push({ data, txHash: h });
        if (failFirstTx) {
          failFirstTx = false;
          receipts.set(h, "reverted");
        } else {
          receipts.set(h, "confirmed");
        }
        return h;
      },
      getReceiptStatus: async (h) => receipts.get(h) ?? "pending",
    };

    const keeper = new KeeperService({
      chainId: CHAIN_ID,
      pool: POOL,
      store,
      chain,
      instanceId: "k-1",
    });

    const refundedSet = new Set<string>([USER_1.toLowerCase()]);
    const scanner = new KeeperScanner({
      keeper,
      adapter: {
        listTokens: async () => [TOKEN_A, TOKEN_B, TOKEN_C, TOKEN_D],
        nowSec: async () => 2000,
        getLaunchState: async (t) => {
          // TOKEN_A: N=0, endTime(1500) <= 2000 < deadline(5000) -> MUST call finalize (NOT cancelExpired!)
          if (t === TOKEN_A) return { status: 0, participantCount: 0, endTime: 1500, deadline: 5000, dueRefunds: 0n };
          // TOKEN_B: N=3, 2000 >= deadline(1900) -> MUST call cancelExpired
          if (t === TOKEN_B) return { status: 1, participantCount: 3, endTime: 1500, deadline: 1900, dueRefunds: 0n };
          // TOKEN_C: Settled -> refundFor USER_2 only!
          if (t === TOKEN_C) return { status: 2, participantCount: 2, endTime: 1500, deadline: 5000, dueRefunds: 500n };
          // TOKEN_D: N=3, endTime <= 2000 < deadline, but simulation fails -> MUST NOT enqueue!
          if (t === TOKEN_D) return { status: 1, participantCount: 3, endTime: 1500, deadline: 5000, dueRefunds: 0n };
          return null;
        },
        getJoinedParticipants: async () => [USER_1, USER_2],
        hasRefunded: async (_t, p) => refundedSet.has(p.toLowerCase()),
        simulateAction: async (action) => {
          simulatedActions.push(`${action.kind}:${action.token}`);
          if (action.token === TOKEN_D) return { ok: false, reason: "paused" };
          return { ok: true };
        },
      },
    });

    try {
      const r1 = await scanner.scanAndProcess();
      expect(r1.enqueued).toBe(3); // TOKEN_D skipped by simulation!
      expect(r1.processed).toBe(3);
      expect(broadcasts.length).toBe(3);
      expect(simulatedActions).toContain(`finalize:${TOKEN_A}`);
      expect(simulatedActions).toContain(`cancelExpired:${TOKEN_B}`);
      expect(simulatedActions).toContain(`refundFor:${TOKEN_C}`);
      expect(simulatedActions).toContain(`finalize:${TOKEN_D}`);

      // Tick 2: reconcile marks TOKEN_A failed -> allowRetryFailed re-enqueues TOKEN_A cleanly -> succeeds!
      const r2 = await scanner.scanAndProcess();
      expect(r2.enqueued).toBe(1);
      expect(r2.processed).toBe(1);
      expect(broadcasts.length).toBe(4);
      expect(store.getQueueCounts("keeper").failed).toBe(0);
    } finally {
      store.close();
    }
  });

  it("re-simulates and re-enqueues after failed/reverted job, returns 202 for pendingUnknown, replays persisted signedTx, enforces atomic recovery lease fencing, and sanitizes stored errors", async () => {
    let now = 10_000;
    const store = new DurableJobStore({
      dbPath: makeTmpDb(),
      encryptionKey: deriveAesKey("pr23-lease-secret"),
      nowMs: () => now,
    });

    const receipts = new Map<Hash, "pending" | "confirmed" | "reverted">();
    let nonceCounter = 0;
    let simCount = 0;
    let signCount = 0;
    let broadcastCount = 0;
    let failBroadcastOnce = true;

    const chain: RelayerChainAdapter = {
      senderAddress: RELAYER_SENDER,
      getPendingNonce: async () => nonceCounter,
      getLatestNonce: async () => nonceCounter,
      verifyAndSimulateClaim: async () => {
        simCount++;
        return { ok: true };
      },
      signTransaction: async ({ nonce, data, gasBumpLevel }) => {
        signCount++;
        const signedTx = toHex(`${nonce}:${gasBumpLevel}:${data}`);
        return { signedTx, txHash: keccak256(signedTx) };
      },
      broadcastRawTransaction: async (signedTx) => {
        broadcastCount++;
        if (failBroadcastOnce) {
          failBroadcastOnce = false;
          throw new Error("RPC timeout at https://secret-rpc.example/v1?key=SECRET123");
        }
        const h = keccak256(signedTx);
        nonceCounter++;
        receipts.set(h, "pending");
        return h;
      },
      getReceiptStatus: async (h) => receipts.get(h) ?? "pending",
      findClaimedByNullifier: async () => null,
    };

    const relayerA = new RelayerService({
      chainId: CHAIN_ID,
      pool: POOL,
      store,
      limiter: new SlidingWindowLimiter(),
      chain,
      instanceId: "relayer-A",
      leaseMs: 30_000,
      stuckReplaceMs: 60_000,
      nowMs: () => now,
    });
    const relayerB = new RelayerService({
      chainId: CHAIN_ID,
      pool: POOL,
      store,
      limiter: new SlidingWindowLimiter(),
      chain,
      instanceId: "relayer-B",
      leaseMs: 30_000,
      stuckReplaceMs: 60_000,
      nowMs: () => now,
    });

    try {
      // 1. Broadcast throws -> job enters pendingUnknown with sanitized error -> MUST return 202 (NOT 200!)
      const r1 = await relayerA.handleSubmission(makeRelayBody(77n, 1), "10.0.1.1");
      expect(r1.status).toBe(202);
      if (r1.status !== 202) throw new Error("expected 202 for pendingUnknown");
      expect(r1.body.state).toBe("pendingUnknown");
      expect(simCount).toBe(1);
      expect(signCount).toBe(1);
      expect(broadcastCount).toBe(1);

      // Persisted error MUST redact RPC URL!
      const stored1 = store.getByPublicJobId(r1.body.jobId)!;
      expect(stored1.lastError).not.toContain("SECRET123");
      expect(stored1.lastError).toContain("[redacted-url]");

      // GET /api/relay/:jobId MUST hide unconfirmed txHash while pendingUnknown
      const st1 = relayerA.getJobStatus(r1.body.jobId);
      expect(st1.status).toBe(200);
      if (st1.status === 200) {
        expect(st1.body.state).toBe("pendingUnknown");
        expect(st1.body.txHash).toBeUndefined();
      }

      // 2. Another worker (relayerB) calling reconcileInFlight while relayerA's lease is active MUST sign 0 and broadcast 0!
      await relayerB.reconcileInFlight();
      expect(signCount).toBe(1);
      expect(broadcastCount).toBe(1);

      // 3. relayerA reconciles its own pendingUnknown -> replays EXACT persisted signedTx (0 extra signing, +1 broadcast!) -> broadcast!
      await relayerA.reconcileInFlight();
      expect(signCount).toBe(1);
      expect(broadcastCount).toBe(2);
      const st2 = relayerA.getJobStatus(r1.body.jobId);
      expect(st2.status).toBe(200);
      if (st2.status !== 200 || !st2.body.txHash) throw new Error("expected broadcast txHash");
      expect(st2.body.state).toBe("broadcast");
      const firstBroadcastHash = st2.body.txHash;

      // 4. Mark first tx reverted -> reconcile marks job failed -> resubmitting MUST re-simulate (simCount=2!) & broadcast fresh tx!
      receipts.set(firstBroadcastHash, "reverted");
      await relayerA.reconcileInFlight();
      expect(store.getByPublicJobId(r1.body.jobId)!.state).toBe("failed");

      const r2 = await relayerA.handleSubmission(makeRelayBody(77n, 1), "10.0.1.2");
      expect(r2.status).toBe(200);
      expect(simCount).toBe(2);
      if (r2.status === 200) {
        expect(r2.body.state).toBe("broadcast");
        expect(r2.body.txHash).not.toBe(firstBroadcastHash);
      }

      // 5. After lease expires, relayerB atomically steals recovery lease & bumps version -> stale relayerA fence fails!
      const beforeSteal = store.getByPublicJobId(r1.body.jobId)!;
      now += 35_000; // exceed 30s lease
      const stolen = store.claimRecoveryJobs({
        queue: "relayer",
        leaseOwner: "relayer-B",
        leaseMs: 30_000,
        states: ["broadcast"],
      });
      expect(stolen.length).toBe(1);
      expect(stolen[0]!.version).toBeGreaterThan(beforeSteal.version);

      const staleWrite = store.markState(beforeSteal.id, "failed", {
        expectedVersion: beforeSteal.version,
        expectedLeaseOwner: "relayer-A",
      });
      expect(staleWrite.ok).toBe(false);
    } finally {
      store.close();
    }
  });

  it("preserves all same-nonce candidate hashes across replacements, confirms if original tx lands when replacement gets nonce-used, backs off by lastAttemptAtMs, and escalates gasBumpLevel monotonically", async () => {
    let now = 50_000;
    const store = new DurableJobStore({
      dbPath: makeTmpDb(),
      encryptionKey: deriveAesKey("pr23-multihash-secret"),
      nowMs: () => now,
    });

    const receipts = new Map<Hash, "pending" | "confirmed" | "reverted">();
    const bumpLevels: number[] = [];
    let failOnReplacement = false;
    let nonceCounter = 0;

    const keeperChain: KeeperChainAdapter = {
      senderAddress: KEEPER_SENDER,
      getPendingNonce: async () => nonceCounter,
      signTransaction: async ({ nonce, data, gasBumpLevel }) => {
        bumpLevels.push(gasBumpLevel);
        const signedTx = toHex(`${nonce}:${gasBumpLevel}:${data}`);
        return { signedTx, txHash: keccak256(signedTx) };
      },
      broadcastRawTransaction: async (signedTx) => {
        const h = keccak256(signedTx);
        if (failOnReplacement) {
          throw new Error("nonce too low / already used");
        }
        receipts.set(h, "pending");
        return h;
      },
      getReceiptStatus: async (h) => receipts.get(h) ?? "pending",
    };

    const keeper = new KeeperService({
      chainId: CHAIN_ID,
      pool: POOL,
      store,
      chain: keeperChain,
      instanceId: "k-multi",
      leaseMs: 30_000,
      stuckReplaceMs: 60_000,
      nowMs: () => now,
    });

    try {
      // 1. Initial broadcast succeeds with H1 (gasBumpLevel = 0)
      keeper.enqueueAction({ kind: "finalize", token: TOKEN_A });
      await keeper.processNextBatch();
      expect(bumpLevels).toEqual([0]);
      const j1 = store.listByQueueAndStates("keeper", ["broadcast"])[0]!;
      const h1 = j1.txHash!;
      expect(j1.payload.candidateTxHashes).toEqual([h1]);

      // 2. Before 60s backoff -> reconcile does NOT re-sign
      now += 20_000;
      await keeper.reconcileInFlight();
      expect(bumpLevels).toEqual([0]);

      // 3. Past 60s -> escalates to gasBumpLevel = 1 (H2), but H1 lands on-chain right as H2 fails with "nonce already used"!
      now += 45_000;
      failOnReplacement = true;
      await keeper.reconcileInFlight();
      expect(bumpLevels).toEqual([0, 1]);
      const j2 = store.listByQueueAndStates("keeper", ["pendingUnknown"])[0]!;
      const h2 = j2.txHash!;
      expect(h2).not.toBe(h1);
      expect(j2.payload.candidateTxHashes).toContain(h1);
      expect(j2.payload.candidateTxHashes).toContain(h2);

      // Simulate H1 confirmed on-chain while H2 stays pending!
      receipts.set(h1, "confirmed");
      await keeper.reconcileInFlight();
      // MUST confirm via H1, free in-flight slot immediately, and NOT re-sign!
      expect(bumpLevels).toEqual([0, 1]);
      expect(store.getQueueCounts("keeper").inFlight).toBe(0);
      expect(store.getQueueCounts("keeper").confirmed).toBe(1);

      // 4. Separate job: stays pending through 2 backoff windows -> escalates monotonically 0 -> 1 -> 2 (never stuck at 1 or spamming every tick!)
      nonceCounter = 1;
      failOnReplacement = false;
      bumpLevels.length = 0;
      keeper.enqueueAction({ kind: "finalize", token: TOKEN_B });
      await keeper.processNextBatch();
      expect(bumpLevels).toEqual([0]);

      now += 65_000;
      await keeper.reconcileInFlight();
      expect(bumpLevels).toEqual([0, 1]);

      // 10s after bump 1 -> still inside backoff window -> 0 extra signs!
      now += 10_000;
      await keeper.reconcileInFlight();
      expect(bumpLevels).toEqual([0, 1]);

      // 65s after bump 1 -> monotonically escalates to gasBumpLevel = 2!
      now += 55_000;
      await keeper.reconcileInFlight();
      expect(bumpLevels).toEqual([0, 1, 2]);
    } finally {
      store.close();
    }
  });

  it("decodes raw JSON-RPC code 3 custom error selectors via POOL_ABI (AlreadySpent, NotSettled, InvalidProof) and maps RPC timeouts to 503 rpc_unavailable", async () => {
    const store = new DurableJobStore({
      dbPath: makeTmpDb(),
      encryptionKey: deriveAesKey("pr23-selector-secret"),
    });

    let mode: "alreadySpent" | "alreadySpentSameRec" | "notSettled" | "invalidProof" | "timeout" = "alreadySpent";
    const selectorAlreadySpent = encodeErrorResult({ abi: POOL_ABI, errorName: "AlreadySpent" });
    const selectorNotSettled = encodeErrorResult({ abi: POOL_ABI, errorName: "NotSettled" });
    const selectorInvalidProof = encodeErrorResult({ abi: POOL_ABI, errorName: "InvalidProof" });
    const expectedRecipient = "0x0000000000000000000000000000000000020001" as Address;
    const reconciledTx = ("0x" + "aa".repeat(32)) as Hash;

    const mockClient = createPublicClient({
      chain: bscTestnet,
      transport: custom(
        {
          request: async () => {
            if (mode === "timeout") {
              throw new Error("HTTP request failed: fetch timeout ETIMEDOUT");
            }
            const data =
              mode === "alreadySpent" || mode === "alreadySpentSameRec"
                ? selectorAlreadySpent
                : mode === "notSettled"
                  ? selectorNotSettled
                  : selectorInvalidProof;
            const rpcErr = Object.assign(new Error("execution reverted"), { code: 3, data });
            throw rpcErr;
          },
        },
        { retryCount: 0 }
      ),
    });

    const relayer = new RelayerService({
      chainId: CHAIN_ID,
      pool: POOL,
      store,
      limiter: new SlidingWindowLimiter({ maxPerIp: 100, maxPerLaunch: 100 }),
      instanceId: "selector-test",
      chain: {
        senderAddress: RELAYER_SENDER,
        getPendingNonce: async () => 0,
        getLatestNonce: async () => 0,
        verifyAndSimulateClaim: async ({ token, proof, signals }) => {
          try {
            const decoded = decodeGroth16ProofForSolidity(proof);
            await mockClient.simulateContract({
              address: POOL,
              abi: POOL_ABI,
              functionName: "zkClaim",
              args: [token, decoded.pA, decoded.pB, decoded.pC, signals],
              account: RELAYER_SENDER,
            });
            return { ok: true };
          } catch (err) {
            return classifyClaimSimulationError(err);
          }
        },
        signTransaction: async ({ nonce, data }) => {
          const signedTx = toHex(`${nonce}:${data}`);
          return { signedTx, txHash: keccak256(signedTx) };
        },
        broadcastRawTransaction: async (signedTx) => keccak256(signedTx),
        getReceiptStatus: async () => "pending",
        findClaimedByNullifier: async () =>
          mode === "alreadySpentSameRec"
            ? { txHash: reconciledTx, recipient: expectedRecipient }
            : null,
      },
    });

    try {
      // 1. Raw code 3 AlreadySpent() selector with different/unknown recipient -> 409 already_spent (NOT 400 invalidProof!)
      mode = "alreadySpent";
      const rSpent = await relayer.handleSubmission(makeRelayBody(101n, 1), "10.2.0.1");
      expect(rSpent.status).toBe(409);
      if (rSpent.status === 409) expect(rSpent.body.error).toBe("already_spent");

      // 2. Raw code 3 AlreadySpent() selector with SAME on-chain recipient -> reconciles to 200 confirmed!
      mode = "alreadySpentSameRec";
      const rReconciled = await relayer.handleSubmission(makeRelayBody(102n, 1), "10.2.0.2");
      expect(rReconciled.status).toBe(200);
      if (rReconciled.status === 200) {
        expect(rReconciled.body.txHash).toBe(reconciledTx);
        expect(rReconciled.body.state).toBe("confirmed");
      }

      // 3. Raw code 3 NotSettled() selector -> 400 notReady (NOT invalidProof!)
      mode = "notSettled";
      const rNotSettled = await relayer.handleSubmission(makeRelayBody(103n, 1), "10.2.0.3");
      expect(rNotSettled.status).toBe(400);
      if (rNotSettled.status === 400) expect(rNotSettled.body.error).toBe("notReady");

      // 4. Raw code 3 InvalidProof() selector -> 400 invalidProof
      mode = "invalidProof";
      const rProof = await relayer.handleSubmission(makeRelayBody(104n, 1), "10.2.0.4");
      expect(rProof.status).toBe(400);
      if (rProof.status === 400) expect(rProof.body.error).toBe("invalidProof");

      // 5. RPC timeout -> 503 rpc_unavailable + switchRelay (NOT 400 invalidProof!)
      mode = "timeout";
      const rTimeout = await relayer.handleSubmission(makeRelayBody(105n, 1), "10.2.0.5");
      expect(rTimeout.status).toBe(503);
      if (rTimeout.status === 503) {
        expect(rTimeout.body.error).toBe("rpc_unavailable");
        expect(rTimeout.body.switchRelay).toBe(true);
      }
    } finally {
      store.close();
    }
  });
});
