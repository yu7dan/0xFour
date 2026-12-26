import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { keccak256, toHex, type Address, type Hash, type Hex } from "viem";
import {
  CreationSignerService,
  DurableJobStore,
  KeeperScanner,
  KeeperService,
  RelayerService,
  SlidingWindowLimiter,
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

  it("KeeperScanner auto-cancels 0-ticket expired launch, finalizes >=3-ticket launch, refunds Joined\\Refunded diff, and retries failed actions without permanent duplicate lock", async () => {
    const store = new DurableJobStore({
      dbPath: makeTmpDb(),
      encryptionKey: deriveAesKey("pr23-keeper-secret"),
    });

    let nextNonce = 0;
    let failFirstTx = true;
    const broadcasts: { data: Hex; txHash: Hash }[] = [];
    const receipts = new Map<Hash, "pending" | "confirmed" | "reverted">();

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
        listTokens: async () => [TOKEN_A, TOKEN_B, TOKEN_C],
        nowSec: async () => 2000,
        getLaunchState: async (t) => {
          if (t === TOKEN_A) return { status: 0, participantCount: 0, endTime: 1500, deadline: 5000, dueRefunds: 0n }; // 0-ticket expired -> cancelExpired
          if (t === TOKEN_B) return { status: 1, participantCount: 3, endTime: 1500, deadline: 5000, dueRefunds: 0n }; // >=3 tickets -> finalize
          if (t === TOKEN_C) return { status: 2, participantCount: 2, endTime: 1500, deadline: 5000, dueRefunds: 500n }; // Settled -> refundFor USER_2 only!
          return null;
        },
        getJoinedParticipants: async () => [USER_1, USER_2],
        hasRefunded: async (_t, p) => refundedSet.has(p.toLowerCase()),
      },
    });

    try {
      // Tick 1: enqueues cancelExpired(TOKEN_A), finalize(TOKEN_B), refundFor(TOKEN_C, USER_2)
      // First tx (cancelExpired on TOKEN_A) simulates revert!
      const r1 = await scanner.scanAndProcess();
      expect(r1.enqueued).toBe(3);
      expect(r1.processed).toBe(3);
      expect(broadcasts.length).toBe(3);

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
});
