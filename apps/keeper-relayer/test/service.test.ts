import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { keccak256, toHex, type Address, type Hash, type Hex } from "viem";
import {
  CreationSignerService,
  DurableJobStore,
  KeeperService,
  RelayerService,
  SlidingWindowLimiter,
  createServiceHttpServer,
  deriveAesKey,
  type RelayerChainAdapter,
} from "../src/index.js";

const CHAIN_ID = 97;
const POOL = "0x0000000000000000000000000000000000001004" as Address;
const TOKEN = "0x0000000000000000000000000000000000002001" as Address;
const RELAYER_SENDER = "0x0000000000000000000000000000000000003001" as Address;
const KEEPER_SENDER = "0x0000000000000000000000000000000000003002" as Address;
const WBNB = "0x0000000000000000000000000000000000001005" as Address;
const VALID_PROOF = ("0x" + "11".repeat(256)) as Hex; // 512 hex chars

const tempDirs: string[] = [];

function makeTempDbPath(): string {
  const dir = mkdtempSync(resolve(tmpdir(), "0xfour-relayer-test-"));
  tempDirs.push(dir);
  return resolve(dir, "jobs.sqlite");
}

function makeValidPayload(nullifier: bigint, recipientNum: number, overrides?: Record<string, unknown>): string {
  const recipient = BigInt(0x10000 + recipientNum);
  return JSON.stringify({
    chainId: CHAIN_ID,
    pool: POOL,
    token: TOKEN,
    proof: VALID_PROOF,
    signals: [
      "12345",
      "67890",
      nullifier.toString(),
      "1",
      recipient.toString(),
      "0",
      "999999",
    ],
    ...(overrides ?? {}),
  });
}

class MockRelayerChain implements RelayerChainAdapter {
  senderAddress = RELAYER_SENDER;
  nextChainNonce = 0;
  broadcasts: { nonce: number; txHash: Hash; gasBumpLevel: number; data: Hex }[] = [];
  receipts = new Map<Hash, "pending" | "confirmed" | "reverted">();
  claimedByNullifier = new Map<string, { txHash: Hash; recipient: Address }>();
  rejectProofNullifiers = new Set<string>();
  spentNullifiers = new Set<string>();
  failNextBroadcast = false;
  autoConfirm = true;

  async getPendingNonce(): Promise<number> {
    return this.nextChainNonce;
  }
  async getLatestNonce(): Promise<number> {
    return this.nextChainNonce;
  }
  async verifyAndSimulateClaim(req: {
    token: Address;
    proof: Hex;
    signals: readonly [bigint, bigint, bigint, bigint, bigint, bigint, bigint];
  }) {
    const nul = req.signals[2].toString();
    if (this.spentNullifiers.has(nul)) return { ok: false as const, reason: "alreadySpent" as const };
    if (this.rejectProofNullifiers.has(nul)) return { ok: false as const, reason: "invalidProof" as const };
    return { ok: true as const };
  }
  async signTransaction(tx: {
    to: Address;
    data: Hex;
    value: bigint;
    nonce: number;
    gasBumpLevel: number;
  }): Promise<{ signedTx: Hex; txHash: Hash }> {
    const signedTx = toHex(`${tx.nonce}:${tx.gasBumpLevel}:${tx.data}`);
    const txHash = keccak256(signedTx);
    return { signedTx, txHash };
  }
  async broadcastRawTransaction(signedTx: Hex): Promise<Hash> {
    if (this.failNextBroadcast) {
      this.failNextBroadcast = false;
      throw new Error("rpc_connection_drop");
    }
    const txHash = keccak256(signedTx);
    const decoded = Buffer.from(signedTx.slice(2), "hex").toString("utf8");
    const [nonceStr, bumpStr, data] = decoded.split(":");
    const nonce = Number(nonceStr);
    this.broadcasts.push({ nonce, txHash, gasBumpLevel: Number(bumpStr), data: data as Hex });
    if (nonce >= this.nextChainNonce) this.nextChainNonce = nonce + 1;
    this.receipts.set(txHash, this.autoConfirm ? "confirmed" : "pending");
    return txHash;
  }
  async getReceiptStatus(txHash: Hash): Promise<"pending" | "confirmed" | "reverted"> {
    return this.receipts.get(txHash) ?? "pending";
  }
  async findClaimedByNullifier(_token: Address, nullifier: bigint) {
    return this.claimedByNullifier.get(nullifier.toString()) ?? null;
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("RES-06 & RES-07: Durable Keeper/Relayer Concurrency, Nonce Reconciliation, Rate Limits & Privacy", () => {
  it("RES-06: two instances sharing SQLite execute 20 concurrent valid jobs + duplicates exactly once with <= 4 in-flight cap", async () => {
    const dbPath = makeTempDbPath();
    const encKey = deriveAesKey("0x" + "ab".repeat(32));
    const storeA = new DurableJobStore({ dbPath, encryptionKey: encKey });
    const storeB = new DurableJobStore({ dbPath, encryptionKey: encKey });

    const chain = new MockRelayerChain();
    chain.autoConfirm = false; // Keep in-flight so we can assert maxInFlight <= 4!

    const limiter = new SlidingWindowLimiter({ maxPerIp: 100, maxPerLaunch: 100 });
    const svcA = new RelayerService({
      chainId: CHAIN_ID,
      pool: POOL,
      store: storeA,
      limiter,
      chain,
      instanceId: "inst-A",
    });
    const svcB = new RelayerService({
      chainId: CHAIN_ID,
      pool: POOL,
      store: storeB,
      limiter,
      chain,
      instanceId: "inst-B",
    });

    // Concurrently submit 20 distinct jobs + duplicate redeliveries across BOTH instances
    const submissions: Promise<unknown>[] = [];
    for (let i = 1; i <= 20; i++) {
      const body = makeValidPayload(BigInt(i), i);
      submissions.push(svcA.handleSubmission(body, `10.0.0.${i}`));
      submissions.push(svcB.handleSubmission(body, `10.0.1.${i}`)); // Duplicate!
    }
    await Promise.all(submissions);

    // At most 4 jobs may be in-flight at once (RES-06 cap <= 4)
    const midCounts = storeA.getQueueCounts("relayer");
    expect(midCounts.inFlight).toBeLessThanOrEqual(4);
    expect(midCounts.inFlight).toBe(4);
    expect(midCounts.queued).toBe(16);

    // Confirm batches iteratively across both instances until drained
    let rounds = 0;
    while (storeA.getQueueCounts("relayer").confirmed < 20 && rounds < 20) {
      rounds++;
      for (const b of chain.broadcasts) {
        chain.receipts.set(b.txHash, "confirmed");
      }
      await svcA.reconcileInFlight();
      await Promise.all([svcA.processNextBatch(), svcB.processNextBatch()]);
    }
    for (const b of chain.broadcasts) {
      chain.receipts.set(b.txHash, "confirmed");
    }
    await svcB.reconcileInFlight();

    const finalCounts = storeA.getQueueCounts("relayer");
    expect(finalCounts.confirmed).toBe(20);
    expect(finalCounts.inFlight).toBe(0);
    expect(finalCounts.queued).toBe(0);

    // Exactly 20 unique broadcasts, 20 distinct sequential nonces 0..19 (0 duplicate pays, 0 nonce collisions!)
    expect(chain.broadcasts.length).toBe(20);
    const nonces = chain.broadcasts.map((b) => b.nonce).sort((a, b) => a - b);
    expect(nonces).toEqual(Array.from({ length: 20 }, (_, i) => i));

    // Privacy disk check: client IP strings MUST NEVER appear anywhere in SQLite file bytes!
    const rawDbBytes = readFileSync(dbPath).toString("latin1");
    expect(rawDbBytes).not.toContain("10.0.0.1");
    expect(rawDbBytes).not.toContain("10.0.1.20");

    storeA.close();
    storeB.close();
  });

  it("RES-06: crash before/after broadcast reconciles on restart with SAME nonce (gas-bump replacement, zero new nonce)", async () => {
    const dbPath = makeTempDbPath();
    const encKey = deriveAesKey("0x" + "cd".repeat(32));
    let clockMs = 1_000_000;
    const store1 = new DurableJobStore({ dbPath, encryptionKey: encKey, nowMs: () => clockMs });
    const chain = new MockRelayerChain();
    chain.autoConfirm = false;
    chain.failNextBroadcast = true; // Simulate crash/disconnect during first broadcast!

    const svc1 = new RelayerService({
      chainId: CHAIN_ID,
      pool: POOL,
      store: store1,
      limiter: new SlidingWindowLimiter(),
      chain,
      instanceId: "before-crash",
      leaseMs: 30_000,
      nowMs: () => clockMs,
    });

    await svc1.handleSubmission(makeValidPayload(500n, 1), "192.168.1.5");
    expect(store1.getQueueCounts("relayer").inFlight).toBe(1);
    expect(chain.broadcasts.length).toBe(0); // First broadcast dropped!
    store1.close();

    // Restart new instance pointing at same SQLite DB
    const store2 = new DurableJobStore({ dbPath, encryptionKey: encKey, nowMs: () => clockMs });
    const svc2 = new RelayerService({
      chainId: CHAIN_ID,
      pool: POOL,
      store: store2,
      limiter: new SlidingWindowLimiter(),
      chain,
      instanceId: "after-restart",
      leaseMs: 30_000,
      nowMs: () => clockMs,
    });

    // While previous instance's 30s lease is still active, svc2 MUST NOT duplicate-broadcast
    await svc2.reconcileInFlight({ replaceStuckWithGasBump: true });
    expect(chain.broadcasts.length).toBe(0);

    // Once the crashed instance's lease expires -> svc2 atomically acquires recovery lease & reuses nonce 0 with gasBumpLevel 1!
    clockMs += 31_000;
    await svc2.reconcileInFlight({ replaceStuckWithGasBump: true });
    expect(chain.broadcasts.length).toBe(1);
    expect(chain.broadcasts[0]?.nonce).toBe(0);
    expect(chain.broadcasts[0]?.gasBumpLevel).toBe(1);

    chain.receipts.set(chain.broadcasts[0]!.txHash, "confirmed");
    await svc2.reconcileInFlight();
    expect(store2.getQueueCounts("relayer").confirmed).toBe(1);
    store2.close();
  });

  it("RES-06: enforces max 256 queued cap and returns 503 with switchRelay hint on 257th queued job", async () => {
    const dbPath = makeTempDbPath();
    const encKey = deriveAesKey("0x" + "ef".repeat(32));
    const store = new DurableJobStore({ dbPath, encryptionKey: encKey });
    const chain = new MockRelayerChain();
    chain.autoConfirm = false;

    const svc = new RelayerService({
      chainId: CHAIN_ID,
      pool: POOL,
      store,
      limiter: new SlidingWindowLimiter({ maxPerIp: 500, maxPerLaunch: 500 }),
      chain,
      instanceId: "cap-test",
    });

    // 4 go in-flight (200 + txHash) + 256 go queued (202 + jobId, NEVER a fake zero hash) = 260 accepted
    for (let i = 1; i <= 260; i++) {
      const res = await svc.handleSubmission(makeValidPayload(BigInt(1000 + i), i), `10.1.${i >> 8}.${i & 255}`);
      expect(res.status).toBe(i <= 4 ? 200 : 202);
      if (res.status === 202) {
        expect(res.body.jobId.length).toBeGreaterThanOrEqual(16);
        expect(res.body.state).toBe("queued");
      }
    }

    // 261st (257th queued) MUST be rejected with 503 + switchRelay
    const overflow = await svc.handleSubmission(makeValidPayload(9999n, 999), "10.9.9.9");
    expect(overflow.status).toBe(503);
    if (overflow.status === 503) {
      expect(overflow.body.switchRelay).toBe(true);
    }
    store.close();
  });

  it("RES-07: blocks malformed/invalid/spent proofs with 0 broadcasts/nonces/DB rows, and enforces 10/min/IP & 60/min/launch 429", async () => {
    const dbPath = makeTempDbPath();
    const encKey = deriveAesKey("0x" + "22".repeat(32));
    const store = new DurableJobStore({ dbPath, encryptionKey: encKey });
    const chain = new MockRelayerChain();
    chain.rejectProofNullifiers.add("777");
    chain.spentNullifiers.add("888");

    let clockMs = 1_700_000_000_000;
    const limiter = new SlidingWindowLimiter({
      windowMs: 60_000,
      maxPerIp: 10,
      maxPerLaunch: 60,
      nowMs: () => clockMs,
    });

    const svc = new RelayerService({
      chainId: CHAIN_ID,
      pool: POOL,
      store,
      limiter,
      chain,
      instanceId: "res07",
    });

    // 1. Cheap format failures -> 400, 0 broadcasts, 0 DB rows
    expect((await svc.handleSubmission("{bad json", "1.1.1.1")).status).toBe(400);
    expect(
      (
        await svc.handleSubmission(
          JSON.stringify({
            chainId: CHAIN_ID,
            pool: POOL,
            token: TOKEN,
            proof: VALID_PROOF,
            signals: ["1", "2", "3", "1", "65537", "1", "9"], // nonzero relayerPacked!
          }),
          "1.1.1.1"
        )
      ).status
    ).toBe(400);

    // 2. Invalid Groth16 proof & already spent -> rejected BEFORE persistence or nonce allocation
    expect((await svc.handleSubmission(makeValidPayload(777n, 1), "2.2.2.1")).status).toBe(400);
    expect((await svc.handleSubmission(makeValidPayload(888n, 2), "2.2.2.2")).status).toBe(409);
    expect(chain.broadcasts.length).toBe(0);
    expect(store.getQueueCounts("relayer")).toEqual({ queued: 0, inFlight: 0, confirmed: 0, failed: 0 });

    // 3. Per-IP sliding window: 10 requests in 60s pass; 11th returns 429 + Retry-After and allocates 0 nonces!
    for (let i = 1; i <= 10; i++) {
      const r = await svc.handleSubmission(makeValidPayload(BigInt(2000 + i), i), "5.5.5.5");
      expect(r.status).toBe(200);
      await svc.reconcileInFlight();
    }
    const eleventh = await svc.handleSubmission(makeValidPayload(2011n, 11), "5.5.5.5");
    expect(eleventh.status).toBe(429);
    if (eleventh.status === 429) {
      expect(eleventh.retryAfterSeconds).toBeGreaterThan(0);
      expect(eleventh.body.switchRelay).toBe(true);
    }
    expect(store.getByIdempotencyKey(`relay:${CHAIN_ID}:${POOL.toLowerCase()}:${TOKEN.toLowerCase()}:2011`)).toBeNull();

    // 4. Conflicting recipient for already-persisted nullifier -> 409 Conflict
    const conflict = await svc.handleSubmission(makeValidPayload(2001n, 999), "6.6.6.6");
    expect(conflict.status).toBe(409);

    // 5. Per-launch sliding window: across fresh IPs, requests up to 60 pass (we already consumed 13 on TOKEN above -> 47 more); 61st returns 429!
    for (let i = 1; i <= 47; i++) {
      const r = await svc.handleSubmission(
        makeValidPayload(BigInt(3000 + i), 100 + i),
        `7.7.${Math.floor(i / 5)}.${i % 5}`
      );
      expect(r.status).toBe(200);
      await svc.reconcileInFlight();
    }
    const sixtyFirst = await svc.handleSubmission(makeValidPayload(3999n, 999), "8.8.8.8");
    expect(sixtyFirst.status).toBe(429);
    if (sixtyFirst.status === 429) {
      expect(sixtyFirst.body.error).toBe("rate_limited_launch");
      expect(sixtyFirst.retryAfterSeconds).toBeGreaterThan(0);
    }

    // Advance clock past 60s window -> requests allowed again!
    clockMs += 61_000;
    const afterWindow = await svc.handleSubmission(makeValidPayload(4000n, 998), "5.5.5.5");
    expect(afterWindow.status).toBe(200);

    store.close();
  });

  it("role isolation: disabling CreationSigner blocks /api/issue (503) without impacting Relayer or Keeper", async () => {
    const dbPath = makeTempDbPath();
    const encKey = deriveAesKey("0x" + "33".repeat(32));
    const store = new DurableJobStore({ dbPath, encryptionKey: encKey });
    const chain = new MockRelayerChain();

    const relayer = new RelayerService({
      chainId: CHAIN_ID,
      pool: POOL,
      store,
      limiter: new SlidingWindowLimiter(),
      chain,
      instanceId: "iso-relayer",
    });

    const keeper = new KeeperService({
      chainId: CHAIN_ID,
      pool: POOL,
      store,
      instanceId: "iso-keeper",
      chain: {
        senderAddress: KEEPER_SENDER,
        getPendingNonce: async () => 0,
        signTransaction: async ({ nonce, data }) => {
          const signedTx = toHex(`k:${nonce}:${data}`);
          return { signedTx, txHash: keccak256(signedTx) };
        },
        broadcastRawTransaction: async (signedTx) => keccak256(signedTx),
        getReceiptStatus: async () => "confirmed",
      },
    });

    const issuer = new CreationSignerService({
      presetId: 9004001n,
      wrappedNative: WBNB,
      signer: { signCreateTokenPayload: async () => ("0x" + "aa".repeat(65)) as Hex },
    });
    issuer.setEnabled(false); // Simulate Creation Signer outage!

    const server = createServiceHttpServer({ store, relayer, issuer });
    await new Promise<void>((resolveReady) => server.listen(0, resolveReady));
    const port = (server.address() as { port: number }).port;

    try {
      // /api/issue returns 503
      const issueRes = await fetch(`http://127.0.0.1:${port}/api/issue`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          caller: "0x00000000000000000000000000000000000000a1",
          request: {
            name: "Demo",
            symbol: "DEMO",
            iconURI: "https://example.com/a.png",
            planId: "micro-001",
            capWei: "100000000000000000",
          },
          initParams: ["0x", "0x", "0x", "0x", "0x", "0x"],
        }),
      });
      expect(issueRes.status).toBe(503);

      // /api/relay STILL succeeds 200!
      const relayRes = await fetch(`http://127.0.0.1:${port}/api/relay`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: makeValidPayload(9001n, 1),
      });
      expect(relayRes.status).toBe(200);

      // Keeper STILL runs independently on its separate queue!
      expect(keeper.enqueueAction({ kind: "finalize", token: TOKEN })).toBe("enqueued");
      expect(await keeper.processNextBatch()).toBe(1);
    } finally {
      server.close();
      store.close();
    }
  });
});
