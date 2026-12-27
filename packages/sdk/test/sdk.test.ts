import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { encodeAbiParameters, encodeEventTopics, zeroAddress, type Address, type Hash, type Hex, type PublicClient, type WalletClient } from "viem";
import { POOL_ABI } from "../src/abis.js";
import {
  addressToField,
  deriveClaimSecret,
  encodeRecoveryCode,
  getDomainHasher,
  TicketMerkleTree,
} from "@0xfour/circuits";
import { createClient } from "../src/client.js";
import { SdkClientError } from "../src/errors.js";
import { sha256Hex } from "../src/manifest.js";
import { executeProverJob } from "../src/worker.js";
import { pureDomainHasher } from "../src/poseidon2.js";
import type { ProverWorkerMessage, ProverWorkerRequest } from "../src/prover.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const CIRCUITS_DIR = resolve(__dirname, "../../circuits");

const CHAIN_ID = 97;
const REGISTRY = "0x0000000000000000000000000000000000001001" as Address;
const CORE = "0x0000000000000000000000000000000000001002" as Address;
const TOOLS = "0x0000000000000000000000000000000000001003" as Address;
const POOL = "0x0000000000000000000000000000000000001004" as Address;
const WBNB = "0x0000000000000000000000000000000000001005" as Address;
const TOKEN = "0x0000000000000000000000000000000000002001" as Address;
const VAULT = "0x0000000000000000000000000000000000002002" as Address;
const CUSTOM_DATA = "0x0000000000000000000000000000000000002003" as Address;
const TRADE_MOD = "0x0000000000000000000000000000000000002004" as Address;
const CURVE_MOD = "0x0000000000000000000000000000000000002005" as Address;
const MIGRATE_MOD = "0x0000000000000000000000000000000000002006" as Address;
const TOKEN_MOD = "0x0000000000000000000000000000000000002007" as Address;
const VALIDATOR = "0x0000000000000000000000000000000000002008" as Address;

const A1 = "0x00000000000000000000000000000000000000a1" as Address;
const A2 = "0x00000000000000000000000000000000000000a2" as Address;
const A3 = "0x00000000000000000000000000000000000000a3" as Address;
const FRESH_B = "0x00000000000000000000000000000000000000b9" as Address;

const PRESET_ID = 9004001n;
const LAUNCH_ID = BigInt(TOKEN);
const TX_HASH_1 = "0x1111111111111111111111111111111111111111111111111111111111111111" as Hash;
const BLOCK_HASH_100 = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as Hash;
const BLOCK_HASH_CONFLICT = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as Hash;

const MANIFEST_JSON = JSON.stringify({
  circuit: "ZeroXFourClaimV1",
  protocolVersion: 1,
  depth: 12,
  publicSignalsOrder: ["finalRoot", "D_L", "nullifier", "tier", "recipient", "relayerPacked", "bind"],
  nConstraints: 9854,
  nPubInputs: 7,
  nOutputs: 0,
  hashes: {
    wasm: "0x42ff1a1be3b7b673dcebbb576fa72604e0b621128536f83ac65906a0779fc6d9",
    zkey: "0x058c4cb13c837062c4e6fc98f31c89a179ca09f95cf9e89b7a3da439f4a54f18",
    verificationKey: "0xcf9a2d7e3d2c77baffae31f6d7996cdb90c76fb7e6fd6e97d2a94efc0ff7da08",
  },
});

interface MockChainState {
  tipA: bigint;
  tipB: bigint;
  blockHashA: Hash;
  blockHashB: Hash;
  timestamp: bigint;
  settledTime: bigint;
  failRpcA: boolean;
  launchStatus: number; // 1 Active, 2 Settled, 3 Cancelled
  vaultPhase: number;
  paused: boolean;
  startTime: bigint;
  endTime: bigint;
  deadline: bigint;
  domainLaunch: bigint;
  finalRoot: bigint;
  currentRoot: bigint;
  participantCount: number;
  totalDeposited: bigint;
  netSpent: bigint;
  curveQuote: bigint;
  tokensAcquired: bigint;
  tokenPerTicket: bigint;
  refundPerTicket: bigint;
  claimedTokens: bigint;
  unclaimedTokens: bigint;
  paidRefunds: bigint;
  dueRefunds: bigint;
  dustToken: bigint;
  dustBnb: bigint;
  joinedLogs: unknown[];
  claimedLogs: unknown[];
  refundedLogs: unknown[];
  tradeLogs: unknown[];
  hasJoinedSet: Set<string>;
  slot0Empty: boolean;
  slot3Corrupt: boolean;
  recipientBalance: bigint;
  recipientNonce: bigint;
  directNativeEdge: boolean;
  walletAccount: Address;
  walletChainId: number;
  writeCalls: { functionName: string; args: unknown[]; value?: bigint }[];
  receiptLogs: unknown[];
}

function encodeClaimedReceiptLog(params: {
  pool: Address;
  token: Address;
  launchId: bigint;
  nullifier: bigint;
  recipient: Address;
  amount: bigint;
  submitter: Address;
}) {
  const claimedEvent = POOL_ABI.find((e) => e.type === "event" && e.name === "Claimed")!;
  const topics = encodeEventTopics({
    abi: [claimedEvent],
    eventName: "Claimed",
    args: {
      token: params.token,
      launchId: params.launchId,
      nullifier: params.nullifier,
    },
  });
  const data = encodeAbiParameters(
    [
      { name: "recipient", type: "address" },
      { name: "amount", type: "uint256" },
      { name: "submitter", type: "address" },
    ],
    [params.recipient, params.amount, params.submitter]
  );
  return { address: params.pool, topics, data };
}

function makeMockRpc(state: MockChainState, which: "A" | "B"): PublicClient {
  return {
    getChainId: async () => {
      if (which === "A" && state.failRpcA) throw new Error("429 rate limit");
      return CHAIN_ID;
    },
    getBlockNumber: async () => {
      if (which === "A" && state.failRpcA) throw new Error("timeout");
      return which === "A" ? state.tipA : state.tipB;
    },
    getBlock: async ({ blockNumber }: { blockNumber?: bigint }) => {
      if (which === "A" && state.failRpcA) throw new Error("timeout");
      if (blockNumber === 95n) {
        return { number: 95n, hash: BLOCK_HASH_100, timestamp: state.settledTime, transactions: [] };
      }
      return {
        number: blockNumber ?? state.tipA - 2n,
        hash: which === "A" ? state.blockHashA : state.blockHashB,
        timestamp: state.timestamp,
        transactions: [],
      };
    },
    getBalance: async ({ address }: { address: Address }) => {
      if (address.toLowerCase() === FRESH_B.toLowerCase()) return state.recipientBalance;
      return 0n;
    },
    getTransactionCount: async ({ address }: { address: Address }) => {
      if (address.toLowerCase() === FRESH_B.toLowerCase()) return Number(state.recipientNonce);
      return 0;
    },
    getCode: async () => "0x",
    getTransactionReceipt: async ({ hash }: { hash: Hash }) => ({
      transactionHash: hash,
      blockNumber: 100n,
      blockHash: state.blockHashA,
      status: "success",
      logs: state.receiptLogs,
    }),
    getLogs: async ({ address, event }: { address?: Address; event?: { name?: string } }) => {
      const evName = event?.name;
      if (address?.toLowerCase() === POOL.toLowerCase()) {
        if (evName === "Joined") return state.joinedLogs;
        if (evName === "Claimed") return state.claimedLogs;
        if (evName === "Refunded") return state.refundedLogs;
      }
      if (address?.toLowerCase() === CORE.toLowerCase()) {
        if (evName === "TradeExecuted") return state.tradeLogs;
      }
      return [];
    },
    readContract: async ({
      address,
      functionName,
      args,
    }: {
      address: Address;
      functionName: string;
      args?: readonly unknown[];
    }) => {
      const addr = address.toLowerCase();
      if (addr === REGISTRY.toLowerCase()) {
        if (functionName === "openFourCore") return CORE;
        if (functionName === "openFourTool") return TOOLS;
        if (functionName === "isPresetActive") return true;
        if (functionName === "isPresetCreateEnabled") return true;
      }
      if (addr === TOOLS.toLowerCase()) {
        if (functionName === "getTokenBaseSchema") {
          return [{ name: "name", abiType: "string", decimals: 0, optional: false }];
        }
        if (functionName === "getPresetEncodeSchemas") {
          return [
            state.slot0Empty
              ? { kind: "", version: 0, params: [] }
              : { kind: "token", version: 1, params: [] },
            { kind: "", version: 0, params: [] },
            { kind: "curve", version: 1, params: [] },
            { kind: state.slot3Corrupt ? "bogus" : "trade", version: 1, params: [{ name: "pool", abiType: "address", decimals: 0, optional: false }] },
            { kind: "migrate", version: 1, params: [] },
            { kind: "customData", version: 1, params: [{ name: "pool", abiType: "address", decimals: 0, optional: false }] },
          ];
        }
      }
      if (addr === CORE.toLowerCase() && functionName === "tokens") {
        return [
          1,
          A1,
          PRESET_ID,
          TOKEN,
          "TestMeme",
          "TMEME",
          1_000_000_000n * 10n ** 18n,
          800_000_000n * 10n ** 18n,
          2_000_000_000_000_000_000n,
          WBNB,
          VAULT,
          CURVE_MOD,
          TRADE_MOD,
          MIGRATE_MOD,
          TOKEN_MOD,
          CUSTOM_DATA,
          90n,
          true,
          state.paused,
          false,
        ];
      }
      if (addr === VAULT.toLowerCase() && functionName === "phase") {
        return state.vaultPhase;
      }
      if (addr === POOL.toLowerCase()) {
        if (functionName === "wrappedNative") return WBNB;
        if (functionName === "isSettling") return false;
        if (functionName === "hasJoined") {
          return state.hasJoinedSet.has(String(args?.[1] ?? "").toLowerCase());
        }
        if (functionName === "getLaunch") {
          return {
            status: state.launchStatus,
            validator: VALIDATOR,
            tokenModule: TOKEN_MOD,
            vault: VAULT,
            curveModule: CURVE_MOD,
            tradeModule: TRADE_MOD,
            migrateModule: MIGRATE_MOD,
            customData: CUSTOM_DATA,
            presetSnapshotHash: "0x" + "00".repeat(32),
            launchId: LAUNCH_ID,
            domainLaunch: state.domainLaunch,
            initialSaleAmount: 800_000_000n * 10n ** 18n,
            denomination: 50_000_000_000_000_000n,
            tier: 1,
            capWei: 100_000_000_000_000_000n,
            maxParticipants: 256,
            startTime: state.startTime,
            endTime: state.endTime,
            deadline: state.deadline,
            maxPriceWeiPerToken: 1_000_000_000_000_000_000n,
            maxFeeBps: 500,
            participantCount: state.participantCount,
            currentRoot: state.currentRoot,
            finalRoot: state.finalRoot,
            totalDeposited: state.totalDeposited,
            netSpent: state.netSpent,
            curveQuote: state.curveQuote,
            tokensAcquired: state.tokensAcquired,
            tokenPerTicket: state.tokenPerTicket,
            refundPerTicket: state.refundPerTicket,
            claimedTokens: state.claimedTokens,
            unclaimedTokens: state.unclaimedTokens,
            paidRefunds: state.paidRefunds,
            dueRefunds: state.dueRefunds,
            dustToken: state.dustToken,
            dustBnb: state.dustBnb,
            unpaidDustToken: state.dustToken,
            unpaidDustBnb: state.dustBnb,
            settledBlock: 95n,
          };
        }
      }
      if (addr === TOKEN.toLowerCase() || addr === WBNB.toLowerCase()) {
        if (functionName === "balanceOf") return 0n;
      }
      throw new Error(`Unexpected readContract ${address}.${functionName}`);
    },
  } as unknown as PublicClient;
}

function makeMockWallet(state: MockChainState): WalletClient {
  return {
    getChainId: async () => state.walletChainId,
    getAddresses: async () => [state.walletAccount],
    writeContract: async (params: { functionName: string; args?: unknown[]; value?: bigint }) => {
      state.writeCalls.push({
        functionName: params.functionName,
        args: params.args ?? [],
        value: params.value,
      });
      return TX_HASH_1;
    },
  } as unknown as WalletClient;
}

async function buildFixtureState() {
  const hasher = await getDomainHasher();
  const domainLaunch = hasher.domainLaunch(BigInt(CHAIN_ID), POOL, TOKEN, LAUNCH_ID);
  const seeds = [1, 2, 3].map((n) => {
    const b = new Uint8Array(32);
    b[31] = n;
    return b;
  });
  const depositors = [A1, A2, A3] as const;
  const codes = await Promise.all(seeds.map((s) => encodeRecoveryCode(s)));
  const tree = new TicketMerkleTree(hasher);
  const joinedLogs: unknown[] = [];

  for (let i = 0; i < 3; i++) {
    const { secret } = await deriveClaimSecret(seeds[i]!, domainLaunch);
    const commitment = hasher.commitment(domainLaunch, depositors[i]!, secret);
    const leaf = hasher.ticketLeaf(domainLaunch, depositors[i]!, 1, commitment);
    const { root } = tree.insert(leaf);
    joinedLogs.push({
      blockNumber: BigInt(91 + i),
      blockHash: BLOCK_HASH_100,
      transactionHash: TX_HASH_1,
      logIndex: i,
      args: {
        token: TOKEN,
        launchId: LAUNCH_ID,
        participant: depositors[i]!,
        index: i,
        commitment,
        leaf,
        root,
        denomination: 50_000_000_000_000_000n,
      },
    });
  }

  const totalDeposited = 150_000_000_000_000_000n;
  const netSpent = 100_000_000_000_000_000n;
  const curveQuote = 99_000_000_000_000_000n;
  const tokensAcquired = 300_000_000_000_000_000_002n;
  const q = tokensAcquired / 3n;
  const dustToken = tokensAcquired - q * 3n;
  const r = (totalDeposited - netSpent) / 3n;
  const dustBnb = totalDeposited - netSpent - r * 3n;

  const state: MockChainState = {
    tipA: 102n,
    tipB: 102n,
    blockHashA: BLOCK_HASH_100,
    blockHashB: BLOCK_HASH_100,
    timestamp: 1_700_001_000n,
    settledTime: 1_700_000_000n,
    failRpcA: false,
    launchStatus: 2, // Settled
    vaultPhase: 1, // Trading
    paused: false,
    startTime: 1_699_999_000n,
    endTime: 1_699_999_900n,
    deadline: 1_700_005_000n,
    domainLaunch,
    finalRoot: tree.root,
    currentRoot: tree.root,
    participantCount: 3,
    totalDeposited,
    netSpent,
    curveQuote,
    tokensAcquired,
    tokenPerTicket: q,
    refundPerTicket: r,
    claimedTokens: 0n,
    unclaimedTokens: q * 3n,
    paidRefunds: 0n,
    dueRefunds: r * 3n,
    dustToken,
    dustBnb,
    joinedLogs,
    claimedLogs: [],
    refundedLogs: [],
    tradeLogs: [
      {
        blockNumber: 95n,
        blockHash: BLOCK_HASH_100,
        transactionHash: TX_HASH_1,
        logIndex: 0,
        args: { token: TOKEN, trader: POOL, isBuy: true },
      },
    ],
    hasJoinedSet: new Set([A1.toLowerCase(), A2.toLowerCase(), A3.toLowerCase()]),
    slot0Empty: true,
    slot3Corrupt: false,
    recipientBalance: 0n,
    recipientNonce: 0n,
    directNativeEdge: false,
    walletAccount: A1,
    walletChainId: CHAIN_ID,
    writeCalls: [],
    receiptLogs: [],
  };

  const manifestHash = await sha256Hex(new TextEncoder().encode(MANIFEST_JSON));
  const fetchFn: typeof fetch = (async () =>
    new Response(MANIFEST_JSON, { status: 200 })) as unknown as typeof fetch;

  return { state, codes, manifestHash, fetchFn };
}

describe("@0xfour/sdk v1 frozen contract", () => {
  it("normalizes empty slot 0/1 schemas from OpenFourTools and rejects malformed slot 2..5", async () => {
    const { state, manifestHash, fetchFn } = await buildFixtureState();
    const sdk = createClient({
      chainId: CHAIN_ID,
      registry: REGISTRY,
      pool: POOL,
      presetId: PRESET_ID,
      rpc: [makeMockRpc(state, "A"), makeMockRpc(state, "B")],
      manifest: { uri: "https://assets.example/claim-manifest.json", sha256: manifestHash },
      worker: () => ({}) as Worker,
      issue: async () => ({ createArg: "0x", signature: "0x" }),
      relays: [],
      fetchFn,
    });

    const schema = await sdk.schema();
    expect(schema.slots.map((s) => s.kind)).toEqual([
      "token",
      "vault",
      "curve",
      "trade",
      "migrate",
      "customData",
    ]);
    expect(schema.slots[0]?.version).toBe("0");
    expect(schema.slots[1]?.version).toBe("0");
    expect(schema.slots[3]?.params[0]?.name).toBe("pool");
    expect(schema.plans.length).toBe(5);

    // Corrupt slot 3 -> must fail with unsupportedPreset
    state.slot3Corrupt = true;
    await expect(sdk.schema()).rejects.toMatchObject({ code: "unsupportedPreset" });
  });

  it("enforces manifest SHA-256 verification and rejects tampered manifest with assetMismatch (ZK-04)", async () => {
    const { state, fetchFn } = await buildFixtureState();
    const sdk = createClient({
      chainId: CHAIN_ID,
      registry: REGISTRY,
      pool: POOL,
      presetId: PRESET_ID,
      rpc: [makeMockRpc(state, "A"), makeMockRpc(state, "B")],
      manifest: {
        uri: "https://assets.example/claim-manifest.json",
        sha256: ("0x" + "ff".repeat(32)) as Hex,
      },
      worker: () => ({}) as Worker,
      issue: async () => ({ createArg: "0x", signature: "0x" }),
      relays: [],
      fetchFn,
    });

    await expect(sdk.read(TOKEN)).rejects.toMatchObject({ code: "assetMismatch" });
  });

  it("enforces opaque LocalHandle, mandatory exact confirmBackup, and account-change invalidation (UX-02)", async () => {
    const { state, manifestHash, fetchFn } = await buildFixtureState();
    state.launchStatus = 1; // Active
    state.timestamp = 1_699_999_500n; // Within [start, end)
    state.hasJoinedSet.clear();

    const sdk = createClient({
      chainId: CHAIN_ID,
      registry: REGISTRY,
      pool: POOL,
      presetId: PRESET_ID,
      rpc: [makeMockRpc(state, "A"), makeMockRpc(state, "B")],
      wallet: makeMockWallet(state),
      manifest: { uri: "https://assets.example/claim-manifest.json", sha256: manifestHash },
      worker: () => ({}) as Worker,
      issue: async () => ({ createArg: "0x", signature: "0x" }),
      relays: [],
      fetchFn,
    });

    const { ticket, backup } = await sdk.prepare(TOKEN);
    // Opaque non-serializable LocalHandle
    expect(Object.keys(ticket)).toEqual([]);
    expect(JSON.stringify(ticket)).toBe("{}");

    // Joining without confirmBackup MUST fail with backupRequired
    await expect(sdk.join(TOKEN, ticket)).rejects.toMatchObject({ code: "backupRequired" });

    // Wrong recovery code MUST fail with invalidRecovery
    expect(() => sdk.confirmBackup(ticket, "0x4-v1-INVALID")).toThrowError(SdkClientError);

    // Exact saved backup unlocks join
    sdk.confirmBackup(ticket, backup);

    // Switching wallet account MUST invalidate confirmation & reject with accountChanged
    state.walletAccount = A2;
    await expect(sdk.join(TOKEN, ticket)).rejects.toMatchObject({ code: "accountChanged" });

    // Switching back to A1 requires re-confirming backup (invalidated on account switch!)
    state.walletAccount = A1;
    await expect(sdk.join(TOKEN, ticket)).rejects.toMatchObject({ code: "backupRequired" });

    sdk.confirmBackup(ticket, backup);
    const tx = await sdk.join(TOKEN, ticket);
    expect(tx.hash).toBe(TX_HASH_1);
    expect(state.writeCalls.at(-1)?.functionName).toBe("join");
    expect(state.writeCalls.at(-1)?.value).toBe(50_000_000_000_000_000n);

    // release() destroys handle
    sdk.release(ticket);
    await expect(sdk.join(TOKEN, ticket)).rejects.toMatchObject({ code: "invalidRecovery" });
  });

  it("handles dual-RPC failover, blockHash conflict, degraded stale mode, and blocks green light/blind writes (RES-03)", async () => {
    const { state, manifestHash, fetchFn } = await buildFixtureState();
    const rpcA = makeMockRpc(state, "A");
    const rpcB = makeMockRpc(state, "B");
    const rpcC = makeMockRpc(state, "B");

    const sdk = createClient({
      chainId: CHAIN_ID,
      registry: REGISTRY,
      pool: POOL,
      presetId: PRESET_ID,
      rpc: [rpcA, rpcB, rpcC],
      wallet: makeMockWallet(state),
      manifest: { uri: "https://assets.example/claim-manifest.json", sha256: manifestHash },
      worker: () => ({}) as Worker,
      issue: async () => ({ createArg: "0x", signature: "0x" }),
      relays: [],
      fetchFn,
      scanNativeTransfers: async () => ({ transfers: [], complete: true }),
    });

    // Primary RPC fails -> fails over cleanly to RPC B + RPC C (2 healthy nodes -> not degraded!)
    state.failRpcA = true;
    const healthyState = await sdk.read(TOKEN);
    expect(healthyState.stale).toBe(false);
    expect(healthyState.block).toBe(100n);

    // Block hash conflict between RPC A and RPC B -> degraded + stale + hygiene CANNOT be green!
    state.failRpcA = false;
    state.blockHashB = BLOCK_HASH_CONFLICT;
    const conflictState = await sdk.read(TOKEN);
    expect(conflictState.stale).toBe(true);

    const hyg = await sdk.hygiene(TOKEN, FRESH_B);
    expect(hyg.light).toBe("amber");
    expect(hyg.unknown).toContain("rpc_block_hash_conflict");

    // Blind write MUST be blocked when degraded/stale
    await expect(sdk.act(TOKEN, "finalize")).rejects.toMatchObject({ code: "stale" });
  });

  it("reaches Green for a provably fresh recipient without any native-transfer scanner (nonce=0 & balance=0)", async () => {
    const { state, manifestHash, fetchFn } = await buildFixtureState();
    // Push the confirmed block far beyond createBlock (90) so the <=64-block direct
    // RPC scan path is NOT available: h = 200 -> span = 110 blocks.
    state.tipA = 202n;
    state.tipB = 202n;

    const sdk = createClient({
      chainId: CHAIN_ID,
      registry: REGISTRY,
      pool: POOL,
      presetId: PRESET_ID,
      rpc: [makeMockRpc(state, "A"), makeMockRpc(state, "B")],
      manifest: { uri: "https://assets.example/claim-manifest.json", sha256: manifestHash },
      worker: () => ({}) as Worker,
      issue: async () => ({ createArg: "0x", signature: "0x" }),
      relays: [],
      fetchFn,
      // Deliberately NO scanNativeTransfers: this is the production web configuration.
    });

    const green = await sdk.hygiene(TOKEN, FRESH_B);
    expect(green.unknown).toEqual([]);
    expect(green.light).toBe("green");
    expect(green.coverage).toContain(
      "native_value_transfers_provably_none(nonce=0,balance=0,full_history)"
    );

    // A recipient that ever received native value (dust) can no longer use the
    // provable argument, so it must degrade honestly to Amber.
    state.recipientBalance = 1n;
    const amber = await sdk.hygiene(TOKEN, FRESH_B);
    expect(amber.light).toBe("amber");
    expect(amber.reasons).toContain("recipient_nonzero_native_balance");
    expect(amber.reasons).toContain("incomplete_or_degraded_data");
    expect(amber.unknown).toContain("native_transfer_scan_unavailable_for_range");

    // Same for a recipient that ever sent a transaction (nonce > 0).
    state.recipientBalance = 0n;
    state.recipientNonce = 1n;
    const used = await sdk.hygiene(TOKEN, FRESH_B);
    expect(used.light).toBe("amber");
    expect(used.reasons).toContain("recipient_nonzero_nonce");
    expect(used.unknown).toContain("native_transfer_scan_unavailable_for_range");
  });

  it("walletless recover -> prove -> relay failover with identical proof & pre-broadcast Red re-check (RES-01/RES-05/RES-09)", async () => {
    const { state, codes, manifestHash, fetchFn } = await buildFixtureState();
    const seenProofs: Hex[] = [];

    // Mock worker that produces valid encoded Groth16 proof shape matching expected signals
    const mockWorkerFactory = () => {
      const w: Partial<Worker> = {
        terminate: () => {},
        postMessage: (req: ProverWorkerRequest) => {
          setTimeout(() => {
            const msg: ProverWorkerMessage = {
              type: "result",
              jobId: req.jobId,
              proof: {
                pi_a: ["1", "2", "1"],
                pi_b: [["3", "4"], ["5", "6"], ["1", "0"]],
                pi_c: ["7", "8", "1"],
              },
              publicSignals: [
                req.input.finalRoot,
                req.input.D_L,
                req.input.nullifier,
                req.input.tier,
                req.input.recipient,
                req.input.relayerPacked,
                req.input.bind,
              ],
            };
            w.onmessage?.call(w as Worker, { data: msg } as unknown as MessageEvent<ProverWorkerMessage>);
          }, 0);
        },
      };
      return w as Worker;
    };

    const sdk = createClient({
      chainId: CHAIN_ID,
      registry: REGISTRY,
      pool: POOL,
      presetId: PRESET_ID,
      rpc: [makeMockRpc(state, "A"), makeMockRpc(state, "B")],
      // Deliberately NO wallet connected (walletless 0-BNB claim!)
      manifest: { uri: "https://assets.example/claim-manifest.json", sha256: manifestHash },
      worker: mockWorkerFactory,
      issue: async () => ({ createArg: "0x", signature: "0x" }),
      relays: [
        async (req) => {
          seenProofs.push(req.proof);
          throw new SdkClientError("relayUnavailable", { retryable: true });
        },
        async (req) => {
          seenProofs.push(req.proof);
          return TX_HASH_1;
        },
      ],
      fetchFn,
      scanNativeTransfers: async () => ({
        transfers: state.directNativeEdge ? [{ from: A1, to: FRESH_B, value: 1000n }] : [],
        complete: true,
      }),
    });

    // Walletless recover from saved RecoveryCode
    const ticket = await sdk.recover(TOKEN, codes[1]!);
    expect(await sdk.isSpent(ticket)).toBe(false);

    // First hygiene check is Green
    const firstCheck = await sdk.hygiene(TOKEN, FRESH_B);
    expect(firstCheck.light).toBe("green");

    // Generate proof
    const req = await sdk.prove(ticket, FRESH_B);
    expect(req.signals.length).toBe(7);
    expect(req.signals[5]).toBe(0n);

    // Inject direct A1 -> FRESH_B transfer AFTER first check, BEFORE submit (RES-09 Green -> Red re-check!)
    state.directNativeEdge = true;
    await expect(sdk.submit(req, "relay", true)).rejects.toMatchObject({ code: "unsafeRecipient" });
    expect(seenProofs.length).toBe(0); // Never broadcast to any relay!

    // Restore clean recipient -> deterministic business rejections from relay (already_spent, invalidProof, notReady)
    // MUST map to explicit SDK error codes (NEVER relayUnavailable!) and short-circuit without calling backup relay!
    state.directNativeEdge = false;
    for (const [errMsg, expectedCode] of [
      ["already_spent", "alreadySpent"],
      ["nullifier_recipient_conflict", "alreadySpent"],
      ["invalidProof", "proof"],
      ["notReady", "notReady"],
    ] as const) {
      let backupCalls = 0;
      const errSdk = createClient({
        chainId: CHAIN_ID,
        registry: REGISTRY,
        pool: POOL,
        presetId: PRESET_ID,
        rpc: [makeMockRpc(state, "A"), makeMockRpc(state, "B")],
        manifest: { uri: "https://assets.example/claim-manifest.json", sha256: manifestHash },
        worker: mockWorkerFactory,
        issue: async () => ({ createArg: "0x", signature: "0x" }),
        relays: [
          async () => {
            throw new Error(errMsg);
          },
          async () => {
            backupCalls++;
            return TX_HASH_1;
          },
        ],
        fetchFn,
        scanNativeTransfers: async () => ({ transfers: [], complete: true }),
      });
      await expect(errSdk.submit(req, "relay", false)).rejects.toMatchObject({ code: expectedCode });
      expect(backupCalls).toBe(0);
    }

    // Relay returning unrelated succeeded txHash (missing Claimed log) MUST be rejected!
    state.receiptLogs = [];
    await expect(sdk.submit(req, "relay", false)).rejects.toMatchObject({ code: "relayUnavailable" });

    // Now emit matching Claimed(token, nullifier, recipient, amount) from POOL -> relay 1 fails -> relay 2 succeeds with IDENTICAL proof bytes!
    seenProofs.length = 0;
    state.receiptLogs = [
      encodeClaimedReceiptLog({
        pool: POOL,
        token: TOKEN,
        launchId: LAUNCH_ID,
        nullifier: req.signals[2]!,
        recipient: FRESH_B,
        amount: state.tokenPerTicket,
        submitter: A3,
      }),
    ];
    const tx = await sdk.submit(req, "relay", false);
    expect(tx.hash).toBe(TX_HASH_1);
    expect(seenProofs.length).toBe(2);
    expect(seenProofs[0]).toBe(seenProofs[1]);
  });

  it("blocks direct self-pay mode unless acknowledgeRisk === true", async () => {
    const { state, codes, manifestHash, fetchFn } = await buildFixtureState();
    const mockWorkerFactory = () => {
      const w: Partial<Worker> = {
        terminate: () => {},
        postMessage: (req: ProverWorkerRequest) => {
          setTimeout(() => {
            w.onmessage?.call(
              w as Worker,
              {
                data: {
                  type: "result",
                  jobId: req.jobId,
                  proof: {
                    pi_a: ["1", "2", "1"],
                    pi_b: [["3", "4"], ["5", "6"], ["1", "0"]],
                    pi_c: ["7", "8", "1"],
                  },
                  publicSignals: [
                    req.input.finalRoot,
                    req.input.D_L,
                    req.input.nullifier,
                    req.input.tier,
                    req.input.recipient,
                    req.input.relayerPacked,
                    req.input.bind,
                  ],
                },
              } as unknown as MessageEvent<ProverWorkerMessage>
            );
          }, 0);
        },
      };
      return w as Worker;
    };

    const sdk = createClient({
      chainId: CHAIN_ID,
      registry: REGISTRY,
      pool: POOL,
      presetId: PRESET_ID,
      rpc: [makeMockRpc(state, "A"), makeMockRpc(state, "B")],
      wallet: makeMockWallet(state),
      manifest: { uri: "https://assets.example/claim-manifest.json", sha256: manifestHash },
      worker: mockWorkerFactory,
      issue: async () => ({ createArg: "0x", signature: "0x" }),
      relays: [],
      fetchFn,
      scanNativeTransfers: async () => ({ transfers: [], complete: true }),
    });

    const ticket = await sdk.recover(TOKEN, codes[0]!);
    const req = await sdk.prove(ticket, FRESH_B);

    await expect(sdk.submit(req, "direct", false)).rejects.toMatchObject({
      code: "unsafeRecipient",
    });

    state.receiptLogs = [
      encodeClaimedReceiptLog({
        pool: POOL,
        token: TOKEN,
        launchId: LAUNCH_ID,
        nullifier: req.signals[2]!,
        recipient: FRESH_B,
        amount: state.tokenPerTicket,
        submitter: A1,
      }),
    ];
    const tx = await sdk.submit(req, "direct", true);
    expect(tx.hash).toBe(TX_HASH_1);
    expect(state.writeCalls.at(-1)?.functionName).toBe("zkClaim");
  });

  it("verifies ledger conservation & Merkle root via verify()", async () => {
    const { state, manifestHash, fetchFn } = await buildFixtureState();
    const sdk = createClient({
      chainId: CHAIN_ID,
      registry: REGISTRY,
      pool: POOL,
      presetId: PRESET_ID,
      rpc: [makeMockRpc(state, "A"), makeMockRpc(state, "B")],
      manifest: { uri: "https://assets.example/claim-manifest.json", sha256: manifestHash },
      worker: () => ({}) as Worker,
      issue: async () => ({ createArg: "0x", signature: "0x" }),
      relays: [],
      fetchFn,
    });

    const audit = await sdk.verify(TOKEN);
    expect(audit.block).toBe(100n);
    expect(audit.ledger?.N).toBe(3);
    expect(audit.checks.every((c) => c.ok)).toBe(true);
  });

  it("worker rejects tampered WASM/zkey/VK bytes with assetMismatch (ZK-04)", async () => {
    const manifest = JSON.parse(
      readFileSync(resolve(CIRCUITS_DIR, "artifacts/claim-manifest.json"), "utf8")
    );
    const events: ProverWorkerMessage[] = [];
    const tamperedFetch: typeof fetch = (async () =>
      new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 })) as unknown as typeof fetch;

    await executeProverJob(
      {
        type: "prove",
        jobId: "tamper-1",
        input: {
          finalRoot: "1",
          D_L: "1",
          nullifier: "1",
          tier: "1",
          recipient: addressToField(FRESH_B).toString(),
          relayerPacked: "0",
          bind: "1",
          s: "1",
          A: addressToField(A1).toString(),
          indexBits: new Array(12).fill(0),
          siblings: new Array(12).fill("0"),
        },
        assets: {
          wasmUri: "https://assets.example/claim.wasm",
          wasmSha256: manifest.hashes.wasm,
          zkeyUri: "https://assets.example/claim_final.zkey",
          zkeySha256: manifest.hashes.zkey,
          vkUri: "https://assets.example/claim_verification_key.json",
          vkSha256: manifest.hashes.verificationKey,
        },
      },
      (msg) => events.push(msg),
      tamperedFetch
    );

    expect(events.some((e) => e.type === "error" && e.code === "assetMismatch")).toBe(true);
    expect(events.some((e) => e.type === "result")).toBe(false);
  });

  it("browser-safe pure BigInt poseidon2 matches circomlibjs & frozen claim-v1-vectors bit-for-bit", async () => {
    const circomHasher = await getDomainHasher();
    // Test edge inputs + domain hashes
    for (const [a, b] of [
      [0n, 0n],
      [1n, 2n],
      [1000n, 5n],
      [123456789012345678901234567890n, 987654321098765432109876543210n],
    ] as const) {
      expect(pureDomainHasher.p2(a, b)).toBe(circomHasher.p2(a, b));
    }

    const vectors = JSON.parse(
      readFileSync(resolve(CIRCUITS_DIR, "vectors/claim-v1-vectors.json"), "utf8")
    );
    const fx = vectors.fixtures.index2;
    const dl = pureDomainHasher.domainLaunch(
      BigInt(fx.chainId),
      fx.pool,
      fx.token,
      BigInt(fx.launchId)
    );
    expect(dl.toString()).toBe(fx.D_L);
    const tree = TicketMerkleTree.fromLeaves(
      pureDomainHasher,
      fx.leaves.map((l: string) => BigInt(l))
    );
    expect(tree.emptyRoot.toString()).toBe(fx.emptyRoot);
    expect(tree.root.toString()).toBe(fx.finalRoot);
    expect(
      pureDomainHasher
        .nullifier(dl, BigInt(fx.s), fx.depositor)
        .toString()
    ).toBe(fx.nullifier);
    expect(
      pureDomainHasher
        .payoutBind(dl, BigInt(fx.nullifier), fx.tier, fx.recipient, BigInt(fx.relayerPacked))
        .toString()
    ).toBe(fx.bind);
  });

  it("worker executes real Groth16 proof generation & local VK verification against compiled artifacts", async () => {
    const manifest = JSON.parse(
      readFileSync(resolve(CIRCUITS_DIR, "artifacts/claim-manifest.json"), "utf8")
    );
    const vectors = JSON.parse(
      readFileSync(resolve(CIRCUITS_DIR, "vectors/claim-v1-vectors.json"), "utf8")
    );
    const fx = vectors.fixtures.index2;

    const wasmBytes = readFileSync(resolve(CIRCUITS_DIR, "build/claim_js/claim.wasm"));
    const zkeyBytes = readFileSync(resolve(CIRCUITS_DIR, "build/claim_final.zkey"));
    const vkBytes = readFileSync(resolve(CIRCUITS_DIR, "artifacts/claim_verification_key.json"));

    const assetFetch: typeof fetch = (async (url: string) => {
      if (url.endsWith("claim.wasm")) return new Response(wasmBytes, { status: 200 });
      if (url.endsWith("claim_final.zkey")) return new Response(zkeyBytes, { status: 200 });
      if (url.endsWith("claim_verification_key.json")) return new Response(vkBytes, { status: 200 });
      return new Response(null, { status: 404 });
    }) as unknown as typeof fetch;

    const events: ProverWorkerMessage[] = [];
    await executeProverJob(
      {
        type: "prove",
        jobId: "real-groth16-1",
        input: {
          finalRoot: fx.finalRoot,
          D_L: fx.D_L,
          nullifier: fx.nullifier,
          tier: String(fx.tier),
          recipient: addressToField(fx.recipient).toString(),
          relayerPacked: fx.relayerPacked,
          bind: fx.bind,
          s: fx.s,
          A: addressToField(fx.depositor).toString(),
          indexBits: fx.indexBits,
          siblings: fx.siblings,
        },
        assets: {
          wasmUri: "https://assets.example/claim.wasm",
          wasmSha256: manifest.hashes.wasm,
          zkeyUri: "https://assets.example/claim_final.zkey",
          zkeySha256: manifest.hashes.zkey,
          vkUri: "https://assets.example/claim_verification_key.json",
          vkSha256: manifest.hashes.verificationKey,
        },
      },
      (msg) => events.push(msg),
      assetFetch
    );

    const stages = events.filter((e) => e.type === "progress").map((e) => e.stage);
    expect(stages).toEqual(["loading", "proving"]);
    const result = events.find((e) => e.type === "result");
    expect(result).toBeDefined();
    if (result && result.type === "result") {
      expect(result.publicSignals).toEqual(fx.publicSignals);
    }
  });

  it("rejects any mutated createArg field (createFee, antiSniper, partner, supplies, quoteAsset, slots) with zero writeContract calls", async () => {
    const { state, manifestHash, fetchFn } = await buildFixtureState();
    const rpcA = makeMockRpc(state, "A");
    const rpcB = makeMockRpc(state, "B");
    const wallet = makeMockWallet(state);

    function encodeCreateArg(overrides: Record<string, unknown>, customDataParams: Hex): Hex {
      const base = {
        requestId: 1n,
        presetId: 1n,
        validTimestamp: 9999999999n,
        createFee: 0n,
        presaleQuote: 0n,
        antiSniperEnabled: false,
        partner: zeroAddress,
        initParams: {
          name: "Safe Token",
          symbol: "SAFE",
          tokenUri: "https://preview.0xfour.test/api/metadata/aaaaaaaaaaaaaaaaaaaaaaaa.json",
          maxSupply: 1_000_000_000n * 10n ** 18n,
          saleAmount: 800_000_000n * 10n ** 18n,
          raiseAmount: 1_000_000_000_000_000_000n,
          quoteAsset: WBNB,
          tokenSalt: ("0x" + "22".repeat(32)) as Hex,
          tokenParams: "0x" as Hex,
          vaultParams: "0x" as Hex,
          curveParams: "0x" as Hex,
          tradeParams: "0x" as Hex,
          migrateParams: "0x" as Hex,
          customDataParams,
        },
      };
      const merged = {
        ...base,
        ...overrides,
        initParams: { ...base.initParams, ...((overrides.initParams as Record<string, unknown>) ?? {}) },
      };
      return encodeAbiParameters(
        [
          {
            type: "tuple",
            components: [
              { name: "requestId", type: "uint256" },
              { name: "presetId", type: "uint256" },
              { name: "validTimestamp", type: "uint256" },
              { name: "createFee", type: "uint256" },
              { name: "presaleQuote", type: "uint256" },
              { name: "antiSniperEnabled", type: "bool" },
              { name: "partner", type: "address" },
              {
                name: "initParams",
                type: "tuple",
                components: [
                  { name: "name", type: "string" },
                  { name: "symbol", type: "string" },
                  { name: "tokenUri", type: "string" },
                  { name: "maxSupply", type: "uint256" },
                  { name: "saleAmount", type: "uint256" },
                  { name: "raiseAmount", type: "uint256" },
                  { name: "quoteAsset", type: "address" },
                  { name: "tokenSalt", type: "bytes32" },
                  { name: "tokenParams", type: "bytes" },
                  { name: "vaultParams", type: "bytes" },
                  { name: "curveParams", type: "bytes" },
                  { name: "tradeParams", type: "bytes" },
                  { name: "migrateParams", type: "bytes" },
                  { name: "customDataParams", type: "bytes" },
                ],
              },
            ],
          },
        ],
        [merged as never]
      );
    }

    const mutations: Record<string, unknown>[] = [
      { createFee: 1n },
      { presaleQuote: 1n },
      { antiSniperEnabled: true },
      { partner: A2 },
      { initParams: { maxSupply: 999n } },
      { initParams: { saleAmount: 777n } },
      { initParams: { quoteAsset: A3 } },
      { initParams: { tokenParams: "0x1234" as Hex } },
      { initParams: { vaultParams: "0x1234" as Hex } },
      { initParams: { curveParams: "0x1234" as Hex } },
      { initParams: { tradeParams: "0x1234" as Hex } },
      { initParams: { migrateParams: "0x1234" as Hex } },
    ];

    for (const mut of mutations) {
      const sdk = createClient({
        chainId: CHAIN_ID,
        registry: REGISTRY,
        pool: POOL,
        presetId: 1n,
        rpc: [rpcA, rpcB],
        wallet,
        manifest: { uri: "https://assets.example/claim-manifest.json", sha256: manifestHash },
        worker: () => ({ postMessage: () => {}, terminate: () => {} }) as never,
        issue: async (_caller, _req, initParams) => ({
          createArg: encodeCreateArg(mut, initParams[5]!),
          signature: ("0x" + "aa".repeat(65)) as Hex,
        }),
        relays: [],
        fetchFn,
      });

      await expect(
        sdk.create({
          name: "Safe Token",
          symbol: "SAFE",
          iconURI: "https://preview.0xfour.test/api/metadata/aaaaaaaaaaaaaaaaaaaaaaaa.json",
          planId: "micro-001",
          capWei: 10_000_000_000_000_000n,
        })
      ).rejects.toMatchObject({ code: "invalidInput" });
    }
    expect(state.writeCalls.length).toBe(0);
  });
});
