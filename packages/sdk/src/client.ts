import {
  decodeAbiParameters,
  decodeEventLog,
  getAddress,
  isAddress,
  zeroAddress,
  type Address,
  type Hash,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
} from "viem";
import { addressToField, DENOMINATIONS_WEI } from "@0xfour/circuits/constants";
import { TicketMerkleTree } from "@0xfour/circuits/merkle";
import {
  decodeRecoveryCode,
  deriveClaimSecret,
  encodeRecoveryCode,
  generateRandomSeed,
} from "@0xfour/circuits/recovery";
import { pureDomainHasher } from "./poseidon2.js";
import {
  CORE_ABI,
  CUSTOM_DATA_ABI,
  ERC20_ABI,
  PCS_V2_FACTORY_ABI,
  PCS_V2_PAIR_ABI,
  POOL_ABI,
  REGISTRY_ABI,
  TOOLS_ABI,
  VAULT_ABI,
} from "./abis.js";
import { SdkClientError, asSdkError, assertNotAborted } from "./errors.js";
import { evaluateHygiene } from "./hygiene.js";
import {
  fetchAndVerifyManifest,
  resolveSiblingUri,
  type VerifiedCircuitManifest,
} from "./manifest.js";
import { DEFAULT_PLANS, encodeLaunchConfigParams, encodeTradeInitParams } from "./plans.js";
import { decodeGroth16ProofForSolidity, runProverInWorker } from "./prover.js";
import { DualRpcManager, type ConfirmedSnapshot } from "./rpc.js";
import type {
  Action,
  Config,
  Create,
  ExtendedConfig,
  Field,
  Hygiene,
  Ledger,
  LocalHandle,
  Op,
  Plan,
  PoolStatus,
  RecoveryCode,
  RelayRequest,
  Schema,
  SDK,
  SdkError,
  State,
  TicketStatus,
  Tx,
  VaultPhase,
} from "./types.js";
import { TicketVault, constantTimeEqualBytes } from "./vault.js";

const VAULT_PHASES: readonly VaultPhase[] = [
  "Created",
  "Trading",
  "MigratePending",
  "Migrated",
  "Terminal",
  "SoldOut",
] as const;

const SLOT_KINDS: readonly Schema["kind"][] = [
  "token",
  "vault",
  "curve",
  "trade",
  "migrate",
  "customData",
] as const;

const ZERO_BYTES32 =
  "0x0000000000000000000000000000000000000000000000000000000000000000" as const;

const DEFAULT_BSC_TESTNET_PCS_V2_FACTORY =
  "0x6725F303b657a9451d8BA641348b6761A6CC7a17" as Address;

const DEFAULT_BSC_MAINNET_PCS_V2_FACTORY =
  "0xcA143Ce32Fe78f1f7019d7d551a6402fC5350c73" as Address;

interface RawLaunchState {
  status: number;
  validator: Address;
  tokenModule: Address;
  vault: Address;
  curveModule: Address;
  tradeModule: Address;
  migrateModule: Address;
  customData: Address;
  presetSnapshotHash: Hex;
  launchId: bigint;
  domainLaunch: bigint;
  initialSaleAmount: bigint;
  denomination: bigint;
  tier: number;
  capWei: bigint;
  maxParticipants: number;
  startTime: bigint;
  endTime: bigint;
  deadline: bigint;
  maxPriceWeiPerToken: bigint;
  maxFeeBps: number;
  participantCount: number;
  currentRoot: bigint;
  finalRoot: bigint;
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
  unpaidDustToken: bigint;
  unpaidDustBnb: bigint;
  settledBlock: bigint;
}

interface RawCoreToken {
  version: number;
  creator: Address;
  presetId: bigint;
  tokenAddr: Address;
  name: string;
  symbol: string;
  maxSupply: bigint;
  saleAmount: bigint;
  raiseAmount: bigint;
  quoteAsset: Address;
  vault: Address;
  curveModule: Address;
  tradeModule: Address;
  migrateModule: Address;
  tokenModule: Address;
  customData: Address;
  createBlock: bigint;
  exists: boolean;
  paused: boolean;
  antiSniperEnabled: boolean;
}

interface JoinedLogItem {
  token: Address;
  launchId: bigint;
  participant: Address;
  index: number;
  commitment: bigint;
  leaf: bigint;
  root: bigint;
  denomination: bigint;
  blockNumber: bigint;
}

interface ClaimedLogItem {
  token: Address;
  launchId: bigint;
  nullifier: bigint;
  recipient: Address;
  amount: bigint;
  submitter: Address;
  blockNumber: bigint;
  transactionHash: Hash;
}

function getAbiEvent(abi: readonly unknown[], name: string): unknown {
  const found = abi.find(
    (item) => typeof item === "object" && item !== null && (item as { type?: string; name?: string }).type === "event" && (item as { name?: string }).name === name
  );
  if (!found) {
    throw new Error(`Missing ABI event ${name}`);
  }
  return found;
}

const TOKEN_CREATED_EVENT = getAbiEvent(CORE_ABI, "TokenCreated");
const TRADE_EXECUTED_EVENT = getAbiEvent(CORE_ABI, "TradeExecuted");
const MIGRATE_EXECUTED_EVENT = getAbiEvent(CORE_ABI, "MigrateExecuted");
const JOINED_EVENT = getAbiEvent(POOL_ABI, "Joined");
const SETTLED_EVENT = getAbiEvent(POOL_ABI, "Settled");
const CANCELLED_EVENT = getAbiEvent(POOL_ABI, "Cancelled");
const REFUNDED_EVENT = getAbiEvent(POOL_ABI, "Refunded");
const CLAIMED_EVENT = getAbiEvent(POOL_ABI, "Claimed");
const ERC20_TRANSFER_EVENT = getAbiEvent(ERC20_ABI, "Transfer");

function isValidUri(uri: string, chainId?: number): boolean {
  const trimmed = uri.trim();
  if (/^https:\/\/.+/.test(trimmed) || /^ipfs:\/\/.+/.test(trimmed)) return true;
  if ((chainId === 97 || chainId === 31337) && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/.+/.test(trimmed)) {
    return true;
  }
  return false;
}

function mapVaultPhase(raw: number): VaultPhase {
  return VAULT_PHASES[raw] ?? "Created";
}

function derivePoolStatus(params: {
  rawStatus: number;
  isSettling: boolean;
  nowSec: bigint;
  start: bigint;
  end: bigint;
  N: number;
  maxParticipants: number;
}): PoolStatus {
  if (params.isSettling) return "Settling";
  if (params.rawStatus === 2) return "Settled";
  if (params.rawStatus === 3) return "Cancelled";
  if (params.nowSec < params.start) return "Upcoming";
  if (params.nowSec >= params.end) return "AwaitingSettlement";
  if (params.N >= params.maxParticipants) return "Full";
  return "Open";
}

function toRawCoreToken(tuple: readonly unknown[]): RawCoreToken {
  return {
    version: Number(tuple[0]),
    creator: getAddress(tuple[1] as Address),
    presetId: BigInt(tuple[2] as bigint),
    tokenAddr: getAddress(tuple[3] as Address),
    name: String(tuple[4]),
    symbol: String(tuple[5]),
    maxSupply: BigInt(tuple[6] as bigint),
    saleAmount: BigInt(tuple[7] as bigint),
    raiseAmount: BigInt(tuple[8] as bigint),
    quoteAsset: getAddress(tuple[9] as Address),
    vault: getAddress(tuple[10] as Address),
    curveModule: getAddress(tuple[11] as Address),
    tradeModule: getAddress(tuple[12] as Address),
    migrateModule: getAddress(tuple[13] as Address),
    tokenModule: getAddress(tuple[14] as Address),
    customData: getAddress(tuple[15] as Address),
    createBlock: BigInt(tuple[16] as bigint),
    exists: Boolean(tuple[17]),
    paused: Boolean(tuple[18]),
    antiSniperEnabled: Boolean(tuple[19]),
  };
}

function toRawLaunchState(raw: Record<string, unknown>): RawLaunchState {
  return {
    status: Number(raw.status),
    validator: getAddress((raw.validator as Address) || zeroAddress),
    tokenModule: getAddress((raw.tokenModule as Address) || zeroAddress),
    vault: getAddress((raw.vault as Address) || zeroAddress),
    curveModule: getAddress((raw.curveModule as Address) || zeroAddress),
    tradeModule: getAddress((raw.tradeModule as Address) || zeroAddress),
    migrateModule: getAddress((raw.migrateModule as Address) || zeroAddress),
    customData: getAddress((raw.customData as Address) || zeroAddress),
    presetSnapshotHash: (raw.presetSnapshotHash as Hex) ?? ZERO_BYTES32,
    launchId: BigInt((raw.launchId as bigint) ?? 0n),
    domainLaunch: BigInt((raw.domainLaunch as bigint) ?? 0n),
    initialSaleAmount: BigInt((raw.initialSaleAmount as bigint) ?? 0n),
    denomination: BigInt((raw.denomination as bigint) ?? 0n),
    tier: Number(raw.tier ?? 0),
    capWei: BigInt((raw.capWei as bigint) ?? 0n),
    maxParticipants: Number(raw.maxParticipants ?? 0),
    startTime: BigInt((raw.startTime as bigint) ?? 0n),
    endTime: BigInt((raw.endTime as bigint) ?? 0n),
    deadline: BigInt((raw.deadline as bigint) ?? 0n),
    maxPriceWeiPerToken: BigInt((raw.maxPriceWeiPerToken as bigint) ?? 0n),
    maxFeeBps: Number(raw.maxFeeBps ?? 0),
    participantCount: Number(raw.participantCount ?? 0),
    currentRoot: BigInt((raw.currentRoot as bigint) ?? 0n),
    finalRoot: BigInt((raw.finalRoot as bigint) ?? 0n),
    totalDeposited: BigInt((raw.totalDeposited as bigint) ?? 0n),
    netSpent: BigInt((raw.netSpent as bigint) ?? 0n),
    curveQuote: BigInt((raw.curveQuote as bigint) ?? 0n),
    tokensAcquired: BigInt((raw.tokensAcquired as bigint) ?? 0n),
    tokenPerTicket: BigInt((raw.tokenPerTicket as bigint) ?? 0n),
    refundPerTicket: BigInt((raw.refundPerTicket as bigint) ?? 0n),
    claimedTokens: BigInt((raw.claimedTokens as bigint) ?? 0n),
    unclaimedTokens: BigInt((raw.unclaimedTokens as bigint) ?? 0n),
    paidRefunds: BigInt((raw.paidRefunds as bigint) ?? 0n),
    dueRefunds: BigInt((raw.dueRefunds as bigint) ?? 0n),
    dustToken: BigInt((raw.dustToken as bigint) ?? 0n),
    dustBnb: BigInt((raw.dustBnb as bigint) ?? 0n),
    unpaidDustToken: BigInt((raw.unpaidDustToken as bigint) ?? 0n),
    unpaidDustBnb: BigInt((raw.unpaidDustBnb as bigint) ?? 0n),
    settledBlock: BigInt((raw.settledBlock as bigint) ?? 0n),
  };
}

export function createClient(rawConfig: Config | ExtendedConfig): SDK {
  const config = rawConfig as ExtendedConfig;

  if (
    !Number.isInteger(config.chainId) ||
    config.chainId <= 0 ||
    !isAddress(config.registry) ||
    !isAddress(config.pool) ||
    config.presetId < 0n ||
    !Array.isArray(config.rpc) ||
    config.rpc.length < 2
  ) {
    throw new SdkClientError("invalidInput", { retryable: false });
  }

  const poolAddress = getAddress(config.pool);
  const registryAddress = getAddress(config.registry);
  const fetchFn = config.fetchFn ?? globalThis.fetch;
  const nowMs = config.nowMs ?? (() => Date.now());
  const plans: readonly Plan[] = config.plans ?? DEFAULT_PLANS;

  const rpc = new DualRpcManager({
    chainId: config.chainId,
    clients: config.rpc,
    timeoutMs: config.rpcTimeoutMs,
    maxSnapshotAgeMs: config.maxSnapshotAgeMs,
    nowMs,
  });

  const vault = new TicketVault();

  let verifiedManifestPromise: Promise<VerifiedCircuitManifest> | undefined;
  let coreAddressCache: Address | undefined;
  let wrappedNativeCache: Address | undefined;
  let chainVerified = false;

  async function ensurePreflight(signal?: AbortSignal, forceManifest = false): Promise<VerifiedCircuitManifest> {
    assertNotAborted(signal);
    if (!chainVerified) {
      await rpc.verifyChainId(signal);
      chainVerified = true;
    }
    if (forceManifest || !verifiedManifestPromise) {
      verifiedManifestPromise = fetchAndVerifyManifest(config.manifest, fetchFn, signal).catch((err) => {
        verifiedManifestPromise = undefined;
        throw err;
      });
    }
    return verifiedManifestPromise;
  }

  async function getCoreAddress(signal?: AbortSignal, client?: PublicClient): Promise<Address> {
    if (coreAddressCache) return coreAddressCache;
    const addr = await rpc.callWithFailover(
      (c) =>
        c.readContract({
          address: registryAddress,
          abi: REGISTRY_ABI,
          functionName: "openFourCore",
        }) as Promise<Address>,
      signal,
      client
    );
    coreAddressCache = getAddress(addr);
    return coreAddressCache;
  }

  async function getWrappedNative(signal?: AbortSignal, client?: PublicClient): Promise<Address> {
    if (wrappedNativeCache) return wrappedNativeCache;
    const addr = await rpc.callWithFailover(
      (c) =>
        c.readContract({
          address: poolAddress,
          abi: POOL_ABI,
          functionName: "wrappedNative",
        }) as Promise<Address>,
      signal,
      client
    );
    wrappedNativeCache = getAddress(addr);
    return wrappedNativeCache;
  }

  async function requireWallet(signal?: AbortSignal): Promise<{ account: Address }> {
    assertNotAborted(signal);
    if (!config.wallet) {
      throw new SdkClientError("walletRequired", { retryable: false });
    }
    const walletChainId = await config.wallet.getChainId();
    if (Number(walletChainId) !== config.chainId) {
      throw new SdkClientError("wrongChain", { retryable: false });
    }
    let account: Address | undefined = config.wallet.account?.address;
    if (!account) {
      const addresses = await config.wallet.getAddresses();
      account = addresses[0];
    }
    if (!account) {
      throw new SdkClientError("walletRequired", { retryable: false });
    }
    return { account: getAddress(account) };
  }

  async function getConnectedWalletOptional(): Promise<Address | undefined> {
    if (!config.wallet) return undefined;
    try {
      if (config.wallet.account?.address) {
        return getAddress(config.wallet.account.address);
      }
      const addrs = await config.wallet.getAddresses();
      return addrs[0] ? getAddress(addrs[0]) : undefined;
    } catch {
      return undefined;
    }
  }

  async function readLaunchInternal(
    tokenRaw: Address,
    snap: ConfirmedSnapshot,
    signal?: AbortSignal
  ): Promise<{
    state: State;
    rawLaunch: RawLaunchState;
    coreToken: RawCoreToken;
    coreAddress: Address;
  }> {
    if (!isAddress(tokenRaw) || tokenRaw.toLowerCase() === zeroAddress) {
      throw new SdkClientError("invalidInput", { retryable: false });
    }
    const token = getAddress(tokenRaw);
    const coreAddress = await getCoreAddress(signal, snap.primaryClient);

    const [coreTuple, rawLaunchObj, isSettling] = await Promise.all([
      rpc.callWithFailover(
        (c) =>
          c.readContract({
            address: coreAddress,
            abi: CORE_ABI,
            functionName: "tokens",
            args: [token],
            blockNumber: snap.block,
          }) as Promise<readonly unknown[]>,
        signal,
        snap.primaryClient
      ),
      rpc.callWithFailover(
        (c) =>
          c.readContract({
            address: poolAddress,
            abi: POOL_ABI,
            functionName: "getLaunch",
            args: [token],
            blockNumber: snap.block,
          }) as Promise<Record<string, unknown>>,
        signal,
        snap.primaryClient
      ),
      rpc.callWithFailover(
        (c) =>
          c.readContract({
            address: poolAddress,
            abi: POOL_ABI,
            functionName: "isSettling",
            args: [token],
            blockNumber: snap.block,
          }) as Promise<boolean>,
        signal,
        snap.primaryClient
      ),
    ]);

    const coreToken = toRawCoreToken(coreTuple);
    if (!coreToken.exists || coreToken.presetId !== config.presetId) {
      throw new SdkClientError("unsupportedPreset", { retryable: false });
    }

    const rawLaunch = toRawLaunchState(rawLaunchObj);

    let start = rawLaunch.startTime;
    let end = rawLaunch.endTime;
    let deadline = rawLaunch.deadline;
    let d = rawLaunch.denomination;
    let capWei = rawLaunch.capWei;
    let maxParticipants = rawLaunch.maxParticipants;

    // If Pool has not been bound yet (`status === 0`), read immutable schedule/limits from CustomData.
    if (rawLaunch.status === 0 && coreToken.customData.toLowerCase() !== zeroAddress) {
      const [cdStart, cdEnd, cdDeadline, cdDenom, cdCap, cdMaxP] = await Promise.all([
        rpc.callWithFailover(
          (c) =>
            c.readContract({
              address: coreToken.customData,
              abi: CUSTOM_DATA_ABI,
              functionName: "startTime",
              blockNumber: snap.block,
            }) as Promise<bigint>,
          signal,
          snap.primaryClient
        ),
        rpc.callWithFailover(
          (c) =>
            c.readContract({
              address: coreToken.customData,
              abi: CUSTOM_DATA_ABI,
              functionName: "endTime",
              blockNumber: snap.block,
            }) as Promise<bigint>,
          signal,
          snap.primaryClient
        ),
        rpc.callWithFailover(
          (c) =>
            c.readContract({
              address: coreToken.customData,
              abi: CUSTOM_DATA_ABI,
              functionName: "deadline",
              blockNumber: snap.block,
            }) as Promise<bigint>,
          signal,
          snap.primaryClient
        ),
        rpc.callWithFailover(
          (c) =>
            c.readContract({
              address: coreToken.customData,
              abi: CUSTOM_DATA_ABI,
              functionName: "denomination",
              blockNumber: snap.block,
            }) as Promise<bigint>,
          signal,
          snap.primaryClient
        ),
        rpc.callWithFailover(
          (c) =>
            c.readContract({
              address: coreToken.customData,
              abi: CUSTOM_DATA_ABI,
              functionName: "capWei",
              blockNumber: snap.block,
            }) as Promise<bigint>,
          signal,
          snap.primaryClient
        ),
        rpc.callWithFailover(
          (c) =>
            c.readContract({
              address: coreToken.customData,
              abi: CUSTOM_DATA_ABI,
              functionName: "maxParticipants",
              blockNumber: snap.block,
            }) as Promise<number>,
          signal,
          snap.primaryClient
        ),
      ]);
      start = BigInt(cdStart);
      end = BigInt(cdEnd);
      deadline = BigInt(cdDeadline);
      d = BigInt(cdDenom);
      capWei = BigInt(cdCap);
      maxParticipants = Number(cdMaxP);
    }

    const vaultPhaseRaw = await rpc.callWithFailover(
      (c) =>
        c.readContract({
          address: coreToken.vault,
          abi: VAULT_ABI,
          functionName: "phase",
          blockNumber: snap.block,
        }) as Promise<number>,
      signal,
      snap.primaryClient
    );
    const vaultPhase = mapVaultPhase(Number(vaultPhaseRaw));

    const poolStatus = derivePoolStatus({
      rawStatus: rawLaunch.status,
      isSettling,
      nowSec: snap.timestamp,
      start,
      end,
      N: rawLaunch.participantCount,
      maxParticipants,
    });

    // Verified trade route logic:
    // - NEVER expose a trade route on Cancelled, MigratePending, or Terminal.
    // - On Settled + Migrated: require BOTH verified MigrateExecuted log AND positive-reserve PCS V2 pair!
    // - On Settled + Trading: only expose `four` route if `verifiedFourBaseUrl` is explicitly verified.
    let route: State["route"] = undefined;
    if (poolStatus === "Settled" && !coreToken.paused) {
      if (vaultPhase === "Migrated") {
        const verifiedPair = await verifyMigratedPcsV2Pair(
          token,
          coreAddress,
          coreToken.createBlock,
          snap,
          signal
        );
        if (verifiedPair) {
          const base =
            config.pcsV2SwapBaseUrl ??
            (config.chainId === 56
              ? "https://pancakeswap.finance/swap"
              : "https://pancakeswap.finance/swap?chain=bscTestnet");
          const sep = base.includes("?") ? "&" : "?";
          route = {
            kind: "pcsV2",
            url: `${base}${sep}outputCurrency=${token}`,
          };
        }
      } else if (vaultPhase === "Trading" && config.verifiedFourBaseUrl) {
        const base = config.verifiedFourBaseUrl.replace(/\/+$/, "");
        route = {
          kind: "four",
          url: `${base}/token/${token}`,
        };
      }
    }

    const state: State = {
      token,
      chainId: config.chainId,
      block: snap.block,
      blockHash: snap.blockHash,
      poolStatus,
      vaultPhase,
      paused: coreToken.paused,
      stale: snap.stale || snap.degraded || !rpc.isSnapshotFresh(snap),
      start,
      end,
      deadline,
      N: rawLaunch.participantCount,
      maxParticipants,
      d,
      capWei,
      q: rawLaunch.tokenPerTicket,
      r: rawLaunch.refundPerTicket,
      ...(route ? { route } : {}),
    };

    return { state, rawLaunch, coreToken, coreAddress };
  }

  async function verifyMigratedPcsV2Pair(
    token: Address,
    coreAddress: Address,
    fromBlock: bigint,
    snap: ConfirmedSnapshot,
    signal?: AbortSignal
  ): Promise<Address | undefined> {
    try {
      const migrateLogs = await rpc.getLogsPaginated({
        address: coreAddress,
        event: MIGRATE_EXECUTED_EVENT,
        args: { token },
        fromBlock,
        toBlock: snap.block,
        signal,
        preferredClient: snap.primaryClient,
      });
      if (migrateLogs.logs.length === 0) return undefined;

      const factory =
        config.pcsV2Factory ??
        (config.chainId === 56
          ? DEFAULT_BSC_MAINNET_PCS_V2_FACTORY
          : DEFAULT_BSC_TESTNET_PCS_V2_FACTORY);
      const wbnb = await getWrappedNative(signal, snap.primaryClient);

      const pair = await rpc.callWithFailover(
        (c) =>
          c.readContract({
            address: factory,
            abi: PCS_V2_FACTORY_ABI,
            functionName: "getPair",
            args: [token, wbnb],
            blockNumber: snap.block,
          }) as Promise<Address>,
        signal,
        snap.primaryClient
      );
      if (!pair || pair.toLowerCase() === zeroAddress) return undefined;

      const reserves = await rpc.callWithFailover(
        (c) =>
          c.readContract({
            address: pair,
            abi: PCS_V2_PAIR_ABI,
            functionName: "getReserves",
            blockNumber: snap.block,
          }) as Promise<readonly [bigint, bigint, number]>,
        signal,
        snap.primaryClient
      );
      if (BigInt(reserves[0]) > 0n && BigInt(reserves[1]) > 0n) {
        return getAddress(pair);
      }
      return undefined;
    } catch {
      return undefined;
    }
  }

  async function fetchAllJoinedLogs(
    token: Address,
    fromBlock: bigint,
    toBlock: bigint,
    snap: ConfirmedSnapshot,
    signal?: AbortSignal
  ): Promise<{ items: JoinedLogItem[]; complete: boolean; missingRanges: string[] }> {
    const res = await rpc.getLogsPaginated({
      address: poolAddress,
      event: JOINED_EVENT,
      args: { token },
      fromBlock,
      toBlock,
      signal,
      preferredClient: snap.primaryClient,
    });

    const items: JoinedLogItem[] = res.logs.map((log) => {
      const a = (log as unknown as { args: Record<string, unknown> }).args;
      return {
        token: getAddress(a.token as Address),
        launchId: BigInt(a.launchId as bigint),
        participant: getAddress(a.participant as Address),
        index: Number(a.index),
        commitment: BigInt(a.commitment as bigint),
        leaf: BigInt(a.leaf as bigint),
        root: BigInt(a.root as bigint),
        denomination: BigInt(a.denomination as bigint),
        blockNumber: log.blockNumber ?? 0n,
      };
    });

    items.sort((a, b) => a.index - b.index);
    return { items, complete: res.complete, missingRanges: res.missingRanges };
  }

  async function fetchAllClaimedLogs(
    token: Address,
    fromBlock: bigint,
    toBlock: bigint,
    snap: ConfirmedSnapshot,
    signal?: AbortSignal
  ): Promise<{ items: ClaimedLogItem[]; complete: boolean; missingRanges: string[] }> {
    const res = await rpc.getLogsPaginated({
      address: poolAddress,
      event: CLAIMED_EVENT,
      args: { token },
      fromBlock,
      toBlock,
      signal,
      preferredClient: snap.primaryClient,
    });

    const items: ClaimedLogItem[] = res.logs.map((log) => {
      const a = (log as unknown as { args: Record<string, unknown> }).args;
      return {
        token: getAddress(a.token as Address),
        launchId: BigInt(a.launchId as bigint),
        nullifier: BigInt(a.nullifier as bigint),
        recipient: getAddress(a.recipient as Address),
        amount: BigInt(a.amount as bigint),
        submitter: getAddress(a.submitter as Address),
        blockNumber: log.blockNumber ?? 0n,
        transactionHash: (log.transactionHash ?? ZERO_BYTES32) as Hash,
      };
    });

    return { items, complete: res.complete, missingRanges: res.missingRanges };
  }

  const sdk: SDK = {
    async schema() {
      await ensurePreflight();
      const snap = await rpc.getConfirmedSnapshot();
      const toolsAddr = await rpc.callWithFailover(
        (c) =>
          c.readContract({
            address: registryAddress,
            abi: REGISTRY_ABI,
            functionName: "openFourTool",
            blockNumber: snap.block,
          }) as Promise<Address>,
        undefined,
        snap.primaryClient
      );

      const [baseRaw, slotsRaw] = await Promise.all([
        rpc.callWithFailover(
          (c) =>
            c.readContract({
              address: toolsAddr,
              abi: TOOLS_ABI,
              functionName: "getTokenBaseSchema",
              blockNumber: snap.block,
            }) as Promise<readonly Record<string, unknown>[]>,
          undefined,
          snap.primaryClient
        ),
        rpc.callWithFailover(
          (c) =>
            c.readContract({
              address: toolsAddr,
              abi: TOOLS_ABI,
              functionName: "getPresetEncodeSchemas",
              args: [config.presetId],
              blockNumber: snap.block,
            }) as Promise<readonly Record<string, unknown>[]>,
          undefined,
          snap.primaryClient
        ),
      ]);

      const mapField = (f: Record<string, unknown>): Field => ({
        name: String(f.name),
        abiType: String(f.abiType),
        decimals: Number(f.decimals ?? 0),
        optional: Boolean(f.optional),
      });

      const base: Field[] = baseRaw.map(mapField);

      if (!Array.isArray(slotsRaw) || slotsRaw.length !== 6) {
        throw new SdkClientError("unsupportedPreset", { retryable: false });
      }

      const slots: Schema[] = SLOT_KINDS.map((expectedKind, idx) => {
        const raw = slotsRaw[idx]!;
        const rawKind = String(raw.kind ?? "");
        const rawVersion = Number(raw.version ?? 0);
        const rawParams = Array.isArray(raw.params)
          ? (raw.params as Record<string, unknown>[]).map(mapField)
          : [];

        // Verified Gate 0.5 normalization rule:
        // ONLY slots 0 (token) and 1 (vault) may return empty kind=""/version=0/params=[] from OpenFourTools.
        if ((idx === 0 || idx === 1) && rawKind === "" && rawVersion === 0 && rawParams.length === 0) {
          return {
            kind: expectedKind,
            version: "0",
            params: [],
          };
        }

        if (rawKind !== expectedKind) {
          throw new SdkClientError("unsupportedPreset", { retryable: false });
        }

        return {
          kind: expectedKind,
          version: String(rawVersion),
          params: rawParams,
        };
      });

      return { base, slots, plans };
    },

    async list(op?: Op): Promise<readonly State[]> {
      await ensurePreflight(op?.signal);
      const snap = await rpc.getConfirmedSnapshot(op?.signal);
      const coreAddress = await getCoreAddress(op?.signal, snap.primaryClient);
      const fromBlock = config.deployBlock ?? 0n;

      const created = await rpc.getLogsPaginated({
        address: coreAddress,
        event: TOKEN_CREATED_EVENT,
        args: { presetId: config.presetId },
        fromBlock,
        toBlock: snap.block,
        signal: op?.signal,
        preferredClient: snap.primaryClient,
      });

      const tokens: Address[] = [];
      const seen = new Set<string>();
      for (const log of created.logs) {
        const args = (log as unknown as { args?: { token?: Address } }).args;
        if (!args?.token) continue;
        const addr = getAddress(args.token);
        const key = addr.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          tokens.push(addr);
        }
      }

      const states: State[] = [];
      for (const token of tokens) {
        assertNotAborted(op?.signal);
        try {
          const { state } = await readLaunchInternal(token, snap, op?.signal);
          states.push(created.complete ? state : { ...state, stale: true });
        } catch {
          // Skip invalid or untrusted tokens cleanly.
        }
      }
      return states;
    },

    async read(token: Address): Promise<State> {
      await ensurePreflight();
      const snap = await rpc.getConfirmedSnapshot();
      const { state } = await readLaunchInternal(token, snap);
      return state;
    },

    watch(token: Address, next: (state: State) => void, fail: (e: SdkError) => void): () => void {
      let stopped = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let lastEmittedState: State | undefined;
      let lastEmittedMs = 0;
      const intervalMs = config.pollIntervalMs ?? 4_000;
      const maxAgeMs = config.maxSnapshotAgeMs ?? 30_000;

      const tick = async () => {
        if (stopped) return;
        try {
          const state = await sdk.read(token);
          if (stopped) return;
          lastEmittedState = state;
          lastEmittedMs = nowMs();
          next(state);
        } catch (err) {
          if (stopped) return;
          const sdkErr = asSdkError(err, "rpcUnavailable");
          if (lastEmittedState && nowMs() - lastEmittedMs > maxAgeMs && !lastEmittedState.stale) {
            lastEmittedState = { ...lastEmittedState, stale: true };
            next(lastEmittedState);
          }
          fail(sdkErr.toSdkError());
        } finally {
          if (!stopped) {
            timer = setTimeout(() => {
              void tick();
            }, intervalMs);
          }
        }
      };

      void tick();

      return () => {
        stopped = true;
        if (timer !== undefined) clearTimeout(timer);
      };
    },

    async create(input: Create, op?: Op): Promise<Tx & { token: Address }> {
      await ensurePreflight(op?.signal);

      // P0 strictly rejects extra unknown properties (e.g., invite batch passthrough on P0 client)
      const allowedKeys = new Set(["name", "symbol", "iconURI", "planId", "capWei"]);
      for (const k of Object.keys(input as Record<string, unknown>)) {
        if (!allowedKeys.has(k)) {
          throw new SdkClientError("invalidInput", { retryable: false });
        }
      }

      const name = input.name?.trim() ?? "";
      const symbol = input.symbol?.trim() ?? "";
      const iconURI = input.iconURI?.trim() ?? "";
      if (!name || !symbol || !isValidUri(iconURI, config.chainId)) {
        throw new SdkClientError("invalidInput", { retryable: false });
      }

      const plan = plans.find((p) => p.planId === input.planId);
      if (!plan) {
        throw new SdkClientError("invalidInput", { retryable: false });
      }
      const maxTotal = plan.d * BigInt(plan.maxParticipants);
      if (input.capWei < plan.d || input.capWei > maxTotal) {
        throw new SdkClientError("invalidInput", { retryable: false });
      }

      const { account: caller } = await requireWallet(op?.signal);

      // Ensure fresh confirmed dual-RPC snapshot before writing (no blind writes when degraded/stale)
      const snap = await rpc.getConfirmedSnapshot(op?.signal);
      if (snap.degraded || snap.stale) {
        throw new SdkClientError("stale", { retryable: true });
      }

      // Check preset is active and createEnabled
      const [active, createEnabled] = await Promise.all([
        rpc.callWithFailover(
          (c) =>
            c.readContract({
              address: registryAddress,
              abi: REGISTRY_ABI,
              functionName: "isPresetActive",
              args: [config.presetId],
              blockNumber: snap.block,
            }) as Promise<boolean>,
          op?.signal,
          snap.primaryClient
        ),
        rpc.callWithFailover(
          (c) =>
            c.readContract({
              address: registryAddress,
              abi: REGISTRY_ABI,
              functionName: "isPresetCreateEnabled",
              args: [config.presetId],
              blockNumber: snap.block,
            }) as Promise<boolean>,
          op?.signal,
          snap.primaryClient
        ),
      ]);
      if (!active || !createEnabled) {
        throw new SdkClientError("paused", { retryable: false });
      }

      const initParams: readonly Hex[] = [
        "0x", // token
        "0x", // vault
        "0x", // curve
        "0x", // trade (ZeroXFourTradeModule requires empty params; binds Pool via CustomData)
        "0x", // migrate
        encodeLaunchConfigParams({
          pool: poolAddress,
          denomination: plan.d,
          capWei: input.capWei,
          maxParticipants: plan.maxParticipants,
          startDelay: 0n,
          windowSeconds: plan.windowSeconds,
          graceSeconds: plan.graceSeconds,
          maxPriceWeiPerToken: plan.maxPriceWeiPerToken,
          maxFeeBps: plan.maxFeeBps,
        }), // customData
      ];

      op?.onProgress?.("loading");
      const issued = await config.issue(
        caller,
        { name, symbol, iconURI, planId: input.planId, capWei: input.capWei },
        initParams
      );

      // Re-verify active wallet account and chainId right before signing
      const recheck = await requireWallet(op?.signal);
      if (recheck.account.toLowerCase() !== caller.toLowerCase()) {
        throw new SdkClientError("accountChanged", { retryable: false });
      }

      const [coreAddress, quoteAsset] = await Promise.all([
        getCoreAddress(op?.signal, snap.primaryClient),
        getWrappedNative(op?.signal, snap.primaryClient),
      ]);
      const createFee = verifyAndExtractCreateFee(issued.createArg, {
        presetId: config.presetId,
        maxCreateFee: 0n,
        name,
        symbol,
        tokenUri: iconURI,
        maxSupply: 1_000_000_000n * 10n ** 18n,
        saleAmount: 800_000_000n * 10n ** 18n,
        raiseAmount: plan.raiseAmount,
        quoteAsset,
        customDataParams: initParams[5]!,
      });
      op?.onProgress?.("signing");

      let hash: Hash;
      try {
        hash = await config.wallet!.writeContract({
          address: coreAddress,
          abi: CORE_ABI,
          functionName: "createToken",
          args: [issued.createArg, issued.signature],
          ...(createFee > 0n ? { value: createFee } : {}),
          account: config.wallet!.account ?? caller,
          chain: config.wallet!.chain,
        });
      } catch (err) {
        throw asSdkError(err, "reverted");
      }

      op?.onProgress?.("broadcast", hash);
      op?.onProgress?.("confirming", hash);
      const { receipt, confirmedBlock } = await rpc.waitForThreeConfirmations(hash, {
        signal: op?.signal,
      });

      let createdToken: Address | undefined;
      for (const log of receipt.logs) {
        if (log.address.toLowerCase() !== coreAddress.toLowerCase()) continue;
        try {
          const decoded = decodeEventLog({
            abi: CORE_ABI,
            data: log.data,
            topics: log.topics,
          });
          if (decoded.eventName === "TokenCreated") {
            const args = decoded.args as { token?: Address };
            if (args.token) {
              createdToken = getAddress(args.token);
              break;
            }
          }
        } catch {
          // Ignore non-matching logs.
        }
      }

      if (!createdToken) {
        throw new SdkClientError("reverted", { retryable: false, txHash: hash });
      }

      op?.onProgress?.("done", hash);
      return { hash, block: confirmedBlock, token: createdToken };
    },

    async prepare(tokenRaw: Address, op?: Op): Promise<{ ticket: LocalHandle; backup: RecoveryCode }> {
      await ensurePreflight(op?.signal);
      const { account: depositor } = await requireWallet(op?.signal);
      const snap = await rpc.getConfirmedSnapshot(op?.signal);
      if (snap.degraded || snap.stale) {
        throw new SdkClientError("stale", { retryable: true });
      }

      const { state, rawLaunch } = await readLaunchInternal(tokenRaw, snap, op?.signal);
      if (state.paused) throw new SdkClientError("paused", { retryable: false });
      if (state.poolStatus === "Full") throw new SdkClientError("full", { retryable: false });
      if (state.poolStatus !== "Open" && state.poolStatus !== "Upcoming") {
        throw new SdkClientError("notOpen", { retryable: false });
      }

      const hasher = pureDomainHasher;
      // Canonical launchId matches ZeroXFourBindingGuard.validateBind: IOpenFourToken(token).requestId()
      const launchId =
        rawLaunch.status === 0
          ? BigInt(
              await rpc.callWithFailover(
                (c) =>
                  c.readContract({
                    address: state.token,
                    abi: ERC20_ABI,
                    functionName: "requestId",
                    blockNumber: snap.block,
                  }) as Promise<bigint>,
                op?.signal,
                snap.primaryClient
              )
            )
          : rawLaunch.launchId;
      const domainLaunch =
        rawLaunch.status === 0
          ? hasher.domainLaunch(BigInt(config.chainId), poolAddress, state.token, launchId)
          : rawLaunch.domainLaunch;
      const tier =
        rawLaunch.status === 0
          ? DENOMINATIONS_WEI.findIndex((d) => d === state.d)
          : rawLaunch.tier;
      if (tier < 0 || tier > 4) {
        throw new SdkClientError("unsupportedPreset", { retryable: false });
      }

      const seed = generateRandomSeed();
      const backup = await encodeRecoveryCode(seed);
      const { secret } = await deriveClaimSecret(seed, domainLaunch);
      const commitment = hasher.commitment(domainLaunch, depositor, secret);
      const nullifier = hasher.nullifier(domainLaunch, secret, depositor);

      const ticket = vault.createHandle({
        seed,
        secret,
        depositor,
        token: state.token,
        chainId: config.chainId,
        launchId,
        domainLaunch,
        tier,
        commitment,
        nullifier,
        backupConfirmed: false,
      });

      return { ticket, backup };
    },

    confirmBackup(ticket: LocalHandle, saved: RecoveryCode): void {
      const rec = vault.get(ticket);
      // Synchronous strict verification cannot await WebCrypto sha256 if we used async decodeRecoveryCode;
      // Wait — decodeRecoveryCode checks RFC4648 Base32 + SHA-256 checksum asynchronously!
      // Let's verify Base32 payload synchronously AND compare the exact 32-byte seed in constant time
      // against `rec.seed`, plus validate the canonical 4-byte checksum using pure sync check!
      const trimmed = typeof saved === "string" ? saved.trim() : "";
      if (!trimmed.startsWith("0x4-v1-")) {
        throw new SdkClientError("invalidRecovery", { retryable: false });
      }
      const body = trimmed.slice("0x4-v1-".length);
      if (body.length !== 58) {
        throw new SdkClientError("invalidRecovery", { retryable: false });
      }
      const decoded = decodeBase32UnpaddedSync(body);
      if (!decoded || decoded.length !== 36 || encodeBase32UnpaddedSync(decoded) !== body) {
        throw new SdkClientError("invalidRecovery", { retryable: false });
      }
      const savedSeed = decoded.slice(0, 32);
      if (!constantTimeEqualBytes(savedSeed, rec.seed)) {
        throw new SdkClientError("invalidRecovery", { retryable: false });
      }
      // Verify the 4-byte checksum matches SHA256("0x4-v1" || rec.seed)[0..4] synchronously
      const expectedChecksum = sha256Sync(concatBytesSync(UTF8_CHECKSUM_DOMAIN, rec.seed)).slice(0, 4);
      const savedChecksum = decoded.slice(32, 36);
      if (!constantTimeEqualBytes(savedChecksum, expectedChecksum)) {
        throw new SdkClientError("invalidRecovery", { retryable: false });
      }
      rec.backupConfirmed = true;
    },

    async join(tokenRaw: Address, ticket: LocalHandle, op?: Op): Promise<Tx> {
      await ensurePreflight(op?.signal);
      const rec = vault.get(ticket);

      if (!rec.backupConfirmed) {
        throw new SdkClientError("backupRequired", { retryable: false });
      }

      const token = getAddress(tokenRaw);
      if (rec.token.toLowerCase() !== token.toLowerCase()) {
        rec.backupConfirmed = false;
        throw new SdkClientError("invalidInput", { retryable: false });
      }
      if (rec.chainId !== config.chainId) {
        rec.backupConfirmed = false;
        throw new SdkClientError("wrongChain", { retryable: false });
      }

      const { account: currentAccount } = await requireWallet(op?.signal);
      if (currentAccount.toLowerCase() !== rec.depositor.toLowerCase()) {
        // Switching accounts invalidates backup confirmation!
        rec.backupConfirmed = false;
        throw new SdkClientError("accountChanged", { retryable: false });
      }

      const snap = await rpc.getConfirmedSnapshot(op?.signal);
      if (snap.degraded || snap.stale) {
        throw new SdkClientError("stale", { retryable: true });
      }

      const { state } = await readLaunchInternal(token, snap, op?.signal);
      if (state.paused) throw new SdkClientError("paused", { retryable: false });
      if (state.poolStatus === "Full") throw new SdkClientError("full", { retryable: false });
      if (state.poolStatus !== "Open") throw new SdkClientError("notOpen", { retryable: false });

      const already = await rpc.callWithFailover(
        (c) =>
          c.readContract({
            address: poolAddress,
            abi: POOL_ABI,
            functionName: "hasJoined",
            args: [token, currentAccount],
            blockNumber: snap.block,
          }) as Promise<boolean>,
        op?.signal,
        snap.primaryClient
      );
      if (already) {
        throw new SdkClientError("alreadyJoined", { retryable: false });
      }

      op?.onProgress?.("signing");
      let hash: Hash;
      try {
        hash = await config.wallet!.writeContract({
          address: poolAddress,
          abi: POOL_ABI,
          functionName: "join",
          args: [token, rec.commitment],
          value: state.d,
          account: config.wallet!.account ?? currentAccount,
          chain: config.wallet!.chain,
        });
      } catch (err) {
        throw asSdkError(err, "reverted");
      }

      op?.onProgress?.("broadcast", hash);
      op?.onProgress?.("confirming", hash);
      const { confirmedBlock } = await rpc.waitForThreeConfirmations(hash, {
        signal: op?.signal,
      });
      op?.onProgress?.("done", hash);
      return { hash, block: confirmedBlock };
    },

    async tickets(ownerRaw: Address, op?: Op): Promise<readonly TicketStatus[]> {
      await ensurePreflight(op?.signal);
      if (!isAddress(ownerRaw)) {
        throw new SdkClientError("invalidInput", { retryable: false });
      }
      const owner = getAddress(ownerRaw);
      const snap = await rpc.getConfirmedSnapshot(op?.signal);
      const fromBlock = config.deployBlock ?? 0n;

      const [joinedLogs, refundedLogs, wbnb] = await Promise.all([
        rpc.getLogsPaginated({
          address: poolAddress,
          event: JOINED_EVENT,
          args: { participant: owner },
          fromBlock,
          toBlock: snap.block,
          signal: op?.signal,
          preferredClient: snap.primaryClient,
        }),
        rpc.getLogsPaginated({
          address: poolAddress,
          event: REFUNDED_EVENT,
          args: { participant: owner },
          fromBlock,
          toBlock: snap.block,
          signal: op?.signal,
          preferredClient: snap.primaryClient,
        }),
        getWrappedNative(op?.signal, snap.primaryClient),
      ]);

      const refundMap = new Map<string, "BNB" | "WBNB">();
      for (const log of refundedLogs.logs) {
        const a = (log as unknown as { args: { token: Address; asset: Address } }).args;
        const assetAddr = getAddress(a.asset);
        refundMap.set(
          getAddress(a.token).toLowerCase(),
          assetAddr.toLowerCase() === wbnb.toLowerCase() ? "WBNB" : "BNB"
        );
      }

      const results: TicketStatus[] = [];
      for (const log of joinedLogs.logs) {
        assertNotAborted(op?.signal);
        const a = (log as unknown as { args: { token: Address; index: number } }).args;
        const token = getAddress(a.token);
        const rawLaunchObj = await rpc.callWithFailover(
          (c) =>
            c.readContract({
              address: poolAddress,
              abi: POOL_ABI,
              functionName: "getLaunch",
              args: [token],
              blockNumber: snap.block,
            }) as Promise<Record<string, unknown>>,
          op?.signal,
          snap.primaryClient
        );
        const rawLaunch = toRawLaunchState(rawLaunchObj);
        const refundedAs = refundMap.get(token.toLowerCase());
        const isTerminal = rawLaunch.status === 2 || rawLaunch.status === 3;
        const refundDue = isTerminal && !refundedAs ? rawLaunch.refundPerTicket : 0n;

        results.push({
          token,
          index: Number(a.index),
          refundDue,
          ...(refundedAs ? { refundedAs } : {}),
        });
      }

      return results;
    },

    async recover(tokenRaw: Address, code: RecoveryCode, op?: Op): Promise<LocalHandle> {
      await ensurePreflight(op?.signal);
      let seed: Uint8Array;
      try {
        seed = await decodeRecoveryCode(code);
      } catch {
        throw new SdkClientError("invalidRecovery", { retryable: false });
      }

      const snap = await rpc.getConfirmedSnapshot(op?.signal);
      if (snap.degraded || snap.stale) {
        seed.fill(0);
        throw new SdkClientError("stale", { retryable: true });
      }

      const { state, rawLaunch, coreToken } = await readLaunchInternal(tokenRaw, snap, op?.signal);
      if (rawLaunch.status === 0 || rawLaunch.participantCount === 0) {
        seed.fill(0);
        throw new SdkClientError("invalidRecovery", { retryable: false });
      }

      const joined = await fetchAllJoinedLogs(
        state.token,
        coreToken.createBlock,
        snap.block,
        snap,
        op?.signal
      );
      if (!joined.complete || joined.items.length !== rawLaunch.participantCount) {
        seed.fill(0);
        throw new SdkClientError("stale", { retryable: true });
      }

      const hasher = pureDomainHasher;
      const tree = TicketMerkleTree.fromLeaves(
        hasher,
        joined.items.map((item) => item.leaf)
      );
      const expectedRoot = rawLaunch.status === 2 ? rawLaunch.finalRoot : rawLaunch.currentRoot;
      if (tree.root !== expectedRoot) {
        seed.fill(0);
        throw new SdkClientError("reorg", { retryable: true });
      }

      const { secret } = await deriveClaimSecret(seed, rawLaunch.domainLaunch);
      const matches: JoinedLogItem[] = [];
      for (const item of joined.items) {
        const expectedCommitment = hasher.commitment(
          rawLaunch.domainLaunch,
          item.participant,
          secret
        );
        if (expectedCommitment === item.commitment) {
          matches.push(item);
        }
      }

      if (matches.length !== 1) {
        seed.fill(0);
        throw new SdkClientError("invalidRecovery", { retryable: false });
      }

      const matched = matches[0]!;
      const nullifier = hasher.nullifier(rawLaunch.domainLaunch, secret, matched.participant);

      return vault.createHandle({
        seed,
        secret,
        depositor: matched.participant,
        token: state.token,
        chainId: config.chainId,
        launchId: rawLaunch.launchId,
        domainLaunch: rawLaunch.domainLaunch,
        tier: rawLaunch.tier,
        commitment: matched.commitment,
        nullifier,
        index: matched.index,
        backupConfirmed: true,
      });
    },

    async isSpent(ticket: LocalHandle, op?: Op): Promise<boolean> {
      await ensurePreflight(op?.signal);
      const rec = vault.get(ticket);
      const snap = await rpc.getConfirmedSnapshot(op?.signal);
      const { coreToken } = await readLaunchInternal(rec.token, snap, op?.signal);

      // Privacy-preserving check: download FULL Claimed set for this launch and match locally!
      const claimed = await fetchAllClaimedLogs(
        rec.token,
        coreToken.createBlock,
        snap.block,
        snap,
        op?.signal
      );
      if (!claimed.complete) {
        throw new SdkClientError("stale", { retryable: true });
      }
      return claimed.items.some((item) => item.nullifier === rec.nullifier);
    },

    release(ticket: LocalHandle): void {
      vault.release(ticket);
    },

    async hygiene(tokenRaw: Address, recipientRaw: Address, op?: Op): Promise<Hygiene> {
      await ensurePreflight(op?.signal);
      const snap = await rpc.getConfirmedSnapshot(op?.signal);
      const unknown: string[] = [...snap.unknown];
      const coverage: string[] = [];

      const { state, rawLaunch, coreToken, coreAddress } = await readLaunchInternal(
        tokenRaw,
        snap,
        op?.signal
      );
      const wbnb = await getWrappedNative(op?.signal, snap.primaryClient);

      coverage.push(
        `blocks:${coreToken.createBlock.toString()}..${snap.block.toString()}`,
        "launch_events",
        `erc20:${state.token}`,
        `erc20:${wbnb}`,
        "recipient_state(balance,nonce,code)",
        "uncovered:internal_call_transfers"
      );

      // Fetch launch Joined, Claimed, and Settled events
      const [joined, claimed] = await Promise.all([
        fetchAllJoinedLogs(state.token, coreToken.createBlock, snap.block, snap, op?.signal),
        fetchAllClaimedLogs(state.token, coreToken.createBlock, snap.block, snap, op?.signal),
      ]);

      if (!joined.complete) {
        unknown.push(`missing_joined_logs:${joined.missingRanges.join(",")}`);
      }
      if (!claimed.complete) {
        unknown.push(`missing_claimed_logs:${claimed.missingRanges.join(",")}`);
      }

      const depositors = new Set<string>(joined.items.map((j) => j.participant.toLowerCase()));
      const usedRecipients = new Set<string>(claimed.items.map((c) => c.recipient.toLowerCase()));
      const dangerousAddresses = new Set<string>(
        [
          poolAddress,
          registryAddress,
          coreAddress,
          wbnb,
          state.token,
          coreToken.vault,
          coreToken.customData,
          coreToken.tradeModule,
          coreToken.curveModule,
          coreToken.migrateModule,
          coreToken.tokenModule,
          ...(config.extraDangerousAddresses ?? []),
        ]
          .filter((a) => a && a.toLowerCase() !== zeroAddress)
          .map((a) => a.toLowerCase())
      );

      let settledTime: bigint | undefined;
      if (rawLaunch.status === 2 && rawLaunch.settledBlock > 0n) {
        try {
          const settledBlk = await rpc.callWithFailover(
            (c) => c.getBlock({ blockNumber: rawLaunch.settledBlock }),
            op?.signal,
            snap.primaryClient
          );
          settledTime = settledBlk.timestamp;
        } catch {
          unknown.push("settled_block_timestamp_unavailable");
        }
      }

      let recipientNonce: bigint | undefined;
      let recipientNativeBalance: bigint | undefined;
      let recipientHasCode: boolean | undefined;
      let recipientErc20Activity = false;
      let directEdgeObserved = false;
      let sharedFunderObserved = false;

      if (isAddress(recipientRaw) && recipientRaw.toLowerCase() !== zeroAddress) {
        const recipient = getAddress(recipientRaw);
        const recLower = recipient.toLowerCase();

        // Check nonce, balance, code at fixed confirmed block `h`
        try {
          const [nonce, bal, code] = await Promise.all([
            rpc.callWithFailover(
              (c) => c.getTransactionCount({ address: recipient, blockNumber: snap.block }),
              op?.signal,
              snap.primaryClient
            ),
            rpc.callWithFailover(
              (c) => c.getBalance({ address: recipient, blockNumber: snap.block }),
              op?.signal,
              snap.primaryClient
            ),
            rpc.callWithFailover(
              (c) => c.getCode({ address: recipient, blockNumber: snap.block }),
              op?.signal,
              snap.primaryClient
            ),
          ]);
          recipientNonce = BigInt(nonce);
          recipientNativeBalance = BigInt(bal);
          recipientHasCode = Boolean(code && code !== "0x");
        } catch {
          unknown.push("recipient_state_unavailable");
        }

        // Check specified ERC-20 balances & Transfer history (token + WBNB)
        for (const asset of [state.token, wbnb]) {
          try {
            const [assetBal, incoming, outgoing] = await Promise.all([
              rpc.callWithFailover(
                (c) =>
                  c.readContract({
                    address: asset,
                    abi: ERC20_ABI,
                    functionName: "balanceOf",
                    args: [recipient],
                    blockNumber: snap.block,
                  }) as Promise<bigint>,
                op?.signal,
                snap.primaryClient
              ),
              rpc.getLogsPaginated({
                address: asset,
                event: ERC20_TRANSFER_EVENT,
                args: { to: recipient },
                fromBlock: coreToken.createBlock,
                toBlock: snap.block,
                signal: op?.signal,
                preferredClient: snap.primaryClient,
              }),
              rpc.getLogsPaginated({
                address: asset,
                event: ERC20_TRANSFER_EVENT,
                args: { from: recipient },
                fromBlock: coreToken.createBlock,
                toBlock: snap.block,
                signal: op?.signal,
                preferredClient: snap.primaryClient,
              }),
            ]);

            if (!incoming.complete || !outgoing.complete) {
              unknown.push(`erc20_logs_incomplete:${asset}`);
            }
            if (BigInt(assetBal) > 0n || incoming.logs.length > 0 || outgoing.logs.length > 0) {
              recipientErc20Activity = true;
            }
            for (const log of incoming.logs) {
              const from = ((log as unknown as { args?: { from?: Address } }).args?.from ?? "").toLowerCase();
              if (depositors.has(from)) directEdgeObserved = true;
            }
            for (const log of outgoing.logs) {
              const to = ((log as unknown as { args?: { to?: Address } }).args?.to ?? "").toLowerCase();
              if (depositors.has(to)) directEdgeObserved = true;
            }
          } catch {
            unknown.push(`erc20_check_failed:${asset}`);
          }
        }

        // Provable sufficiency for fresh recipients (no indexer required):
        // An EOA with nonce == 0 AND native balance == 0 at confirmed block `h` has
        // never sent a transaction (nonce only increments on outgoing txs) and holds no
        // native value. Any native value that ever entered it — top-level or via an
        // internal contract call — would still be reflected in its balance unless it was
        // later spent, which would have raised its nonce. Therefore no native value
        // transfer has ever entered or left `B`, and no direct funding edge with any
        // depositor can exist. This is a complete argument over the whole chain history,
        // not just [createBlock, h].
        // Explicitly outside the argument: zero-value transactions (they move no funds)
        // and ERC-20 transfers (covered separately above).
        const provablyNoNativeValueTransfers =
          recipientNonce === 0n &&
          recipientNativeBalance === 0n &&
          recipientHasCode === false;

        // Top-level native transfer scan in [createBlock, h].
        // An explicitly provided scanner is always preferred (strictly more informative).
        if (config.scanNativeTransfers) {
          try {
            const nativeScan = await config.scanNativeTransfers(
              recipient,
              coreToken.createBlock,
              snap.block
            );
            coverage.push("top_level_native_transfers");
            if (!nativeScan.complete) {
              unknown.push("native_transfer_scan_incomplete");
            }
            const recipientFunders = new Set<string>();
            const depositorFunders = new Set<string>();
            for (const tx of nativeScan.transfers) {
              const f = tx.from.toLowerCase();
              const t = tx.to.toLowerCase();
              if ((depositors.has(f) && t === recLower) || (f === recLower && depositors.has(t))) {
                directEdgeObserved = true;
              }
              if (t === recLower && f !== recLower) recipientFunders.add(f);
              if (depositors.has(t) && !depositors.has(f)) depositorFunders.add(f);
            }
            for (const funder of recipientFunders) {
              if (depositorFunders.has(funder)) {
                sharedFunderObserved = true;
                break;
              }
            }
          } catch {
            unknown.push("native_transfer_scan_failed");
          }
        } else if (provablyNoNativeValueTransfers) {
          coverage.push(
            "native_value_transfers_provably_none(nonce=0,balance=0,full_history)",
            "uncovered:zero_value_transactions"
          );
        } else {
          // Without an external native tx scanner, only short ranges (<= 64 blocks) can be scanned directly via RPC.
          const span = snap.block >= coreToken.createBlock ? snap.block - coreToken.createBlock : 0n;
          if (span <= 64n) {
            coverage.push("top_level_native_transfers");
            try {
              const recipientFunders = new Set<string>();
              const depositorFunders = new Set<string>();
              for (let b = coreToken.createBlock; b <= snap.block; b++) {
                assertNotAborted(op?.signal);
                const blk = await rpc.callWithFailover(
                  (c) => c.getBlock({ blockNumber: b, includeTransactions: true }),
                  op?.signal,
                  snap.primaryClient
                );
                const txs = (blk.transactions ?? []) as readonly (
                  | Hex
                  | { from?: Address; to?: Address | null; value?: bigint }
                )[];
                for (const tx of txs) {
                  if (typeof tx === "string" || !tx.from || !tx.to) continue;
                  if ((tx.value ?? 0n) === 0n) continue;
                  const f = tx.from.toLowerCase();
                  const t = tx.to.toLowerCase();
                  if ((depositors.has(f) && t === recLower) || (f === recLower && depositors.has(t))) {
                    directEdgeObserved = true;
                  }
                  if (t === recLower && f !== recLower) recipientFunders.add(f);
                  if (depositors.has(t) && !depositors.has(f)) depositorFunders.add(f);
                }
              }
              for (const funder of recipientFunders) {
                if (depositorFunders.has(funder)) {
                  sharedFunderObserved = true;
                  break;
                }
              }
            } catch {
              unknown.push("native_transfer_scan_failed");
            }
          } else {
            unknown.push("native_transfer_scan_unavailable_for_range");
          }
        }
      }

      const connectedWallet = await getConnectedWalletOptional();
      const exposedList = config.getSessionExposedAddresses?.() ?? [];
      const sessionExposedAddresses = new Set<string>(exposedList.map((a) => a.toLowerCase()));

      return evaluateHygiene({
        recipientRaw,
        block: snap.block,
        time: snap.timestamp,
        k: rawLaunch.participantCount,
        settledTime,
        isSettled: rawLaunch.status === 2,
        depositors,
        usedRecipients,
        dangerousAddresses,
        connectedWallet,
        sessionExposedAddresses,
        recipientNonce,
        recipientNativeBalance,
        recipientHasCode,
        recipientErc20Activity,
        directEdgeObserved,
        sharedFunderObserved,
        coverage,
        unknown,
      });
    },

    async prove(ticket: LocalHandle, recipientRaw: Address, op?: Op): Promise<RelayRequest> {
      // Force manifest verification before proving (ZK-04)
      const manifest = await ensurePreflight(op?.signal, true);
      const rec = vault.get(ticket);

      if (!isAddress(recipientRaw)) {
        throw new SdkClientError("unsafeRecipient", { retryable: false });
      }
      const recipient = getAddress(recipientRaw);
      if (
        recipient.toLowerCase() === zeroAddress ||
        recipient.toLowerCase() === poolAddress.toLowerCase()
      ) {
        throw new SdkClientError("unsafeRecipient", { retryable: false });
      }

      const snap = await rpc.getConfirmedSnapshot(op?.signal);
      if (snap.degraded || snap.stale) {
        throw new SdkClientError("stale", { retryable: true });
      }

      const { rawLaunch, coreToken } = await readLaunchInternal(rec.token, snap, op?.signal);
      if (rawLaunch.status !== 2) {
        throw new SdkClientError("notReady", { retryable: true });
      }

      // Check local full Claimed set first (never query single nullifier over RPC)
      const spentAlready = await sdk.isSpent(ticket, op);
      if (spentAlready) {
        throw new SdkClientError("alreadySpent", { retryable: false });
      }

      // Download full Joined leaf set and reconstruct Depth-12 tree locally
      const joined = await fetchAllJoinedLogs(
        rec.token,
        coreToken.createBlock,
        snap.block,
        snap,
        op?.signal
      );
      if (!joined.complete || joined.items.length !== rawLaunch.participantCount) {
        throw new SdkClientError("stale", { retryable: true });
      }

      const hasher = pureDomainHasher;
      const tree = TicketMerkleTree.fromLeaves(
        hasher,
        joined.items.map((i) => i.leaf)
      );
      if (tree.root !== rawLaunch.finalRoot) {
        throw new SdkClientError("reorg", { retryable: true });
      }

      // Resolve leaf index locally if not already stored on handle (e.g., handle came from prepare -> join)
      let leafIndex = rec.index;
      if (leafIndex === undefined) {
        const idx = joined.items.findIndex(
          (i) =>
            i.participant.toLowerCase() === rec.depositor.toLowerCase() &&
            i.commitment === rec.commitment
        );
        if (idx < 0) {
          throw new SdkClientError("invalidRecovery", { retryable: false });
        }
        leafIndex = joined.items[idx]!.index;
        rec.index = leafIndex;
      }

      const merkleProof = tree.proof(leafIndex);
      const relayerPacked = 0n; // v1 sponsored zero-fee mode
      const bind = hasher.payoutBind(
        rawLaunch.domainLaunch,
        rec.nullifier,
        rawLaunch.tier,
        recipient,
        relayerPacked
      );

      const expectedSignals: bigint[] = [
        rawLaunch.finalRoot,
        rawLaunch.domainLaunch,
        rec.nullifier,
        BigInt(rawLaunch.tier),
        addressToField(recipient),
        relayerPacked,
        bind,
      ];

      const wasmUri =
        manifest.assets?.wasmUri ?? resolveSiblingUri(config.manifest.uri, "claim.wasm");
      const zkeyUri =
        manifest.assets?.zkeyUri ??
        resolveSiblingUri(config.manifest.uri, "claim_final.zkey");
      const zkeyFallbackUri = manifest.assets?.zkeyUri
        ? undefined
        : manifest.setup?.phase2?.zkeyDownloadUrl;
      const vkUri =
        manifest.assets?.vkUri ??
        resolveSiblingUri(config.manifest.uri, "claim_verification_key.json");

      const jobId = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
      const { proofHex, publicSignals } = await runProverInWorker(
        config.worker,
        {
          type: "prove",
          jobId,
          input: {
            finalRoot: rawLaunch.finalRoot.toString(),
            D_L: rawLaunch.domainLaunch.toString(),
            nullifier: rec.nullifier.toString(),
            tier: String(rawLaunch.tier),
            recipient: addressToField(recipient).toString(),
            relayerPacked: "0",
            bind: bind.toString(),
            s: rec.secret.toString(),
            A: addressToField(rec.depositor).toString(),
            indexBits: merkleProof.indexBits,
            siblings: merkleProof.siblings.map((s) => s.toString()),
          },
          assets: {
            wasmUri,
            wasmSha256: manifest.hashes.wasm,
            zkeyUri,
            ...(zkeyFallbackUri ? { zkeyFallbackUri } : {}),
            zkeySha256: manifest.hashes.zkey,
            vkUri,
            vkSha256: manifest.hashes.verificationKey,
          },
        },
        {
          signal: op?.signal,
          onStage: (stage) => op?.onProgress?.(stage),
        }
      );

      for (let i = 0; i < 7; i++) {
        if (publicSignals[i] !== expectedSignals[i]) {
          throw new SdkClientError("proof", { retryable: false });
        }
      }

      return {
        chainId: config.chainId,
        pool: poolAddress,
        token: rec.token,
        proof: proofHex,
        signals: publicSignals,
      };
    },

    async submit(
      req: RelayRequest,
      mode: "relay" | "direct",
      acknowledgeRisk: boolean,
      op?: Op
    ): Promise<Tx> {
      await ensurePreflight(op?.signal);

      if (
        req.chainId !== config.chainId ||
        req.pool.toLowerCase() !== poolAddress.toLowerCase() ||
        !isAddress(req.token) ||
        req.signals.length !== 7 ||
        req.signals[5] !== 0n
      ) {
        throw new SdkClientError("invalidInput", { retryable: false });
      }

      const recipientVal = req.signals[4]!;
      if (recipientVal <= 0n || recipientVal >= 1n << 160n) {
        throw new SdkClientError("unsafeRecipient", { retryable: false });
      }
      const recipient = getAddress(`0x${recipientVal.toString(16).padStart(40, "0")}`);
      if (
        recipient.toLowerCase() === zeroAddress ||
        recipient.toLowerCase() === poolAddress.toLowerCase()
      ) {
        throw new SdkClientError("unsafeRecipient", { retryable: false });
      }

      // Mandatory pre-broadcast hygiene re-check (RES-09: 100% second-check coverage!)
      const hygieneCheck = await sdk.hygiene(req.token, recipient, op);

      if (hygieneCheck.light === "red") {
        // Red ALWAYS blocks the default relay privacy path (even if acknowledgeRisk is true)
        if (mode === "relay" || !acknowledgeRisk) {
          throw new SdkClientError("unsafeRecipient", { retryable: false });
        }
      }
      if (hygieneCheck.light === "amber" && !acknowledgeRisk) {
        throw new SdkClientError("unsafeRecipient", { retryable: false });
      }
      if (mode === "direct" && !acknowledgeRisk) {
        throw new SdkClientError("unsafeRecipient", { retryable: false });
      }

      const token = getAddress(req.token);
      const nullifier = req.signals[2]!;

      if (mode === "relay") {
        if (!config.relays || config.relays.length === 0) {
          throw new SdkClientError("relayUnavailable", { retryable: true });
        }

        let txHash: Hash | undefined;
        let lastErr: SdkClientError | undefined;

        for (const relayFn of config.relays) {
          assertNotAborted(op?.signal);
          op?.onProgress?.("queued");
          try {
            txHash = await relayFn(req, op);
            break;
          } catch (err) {
            const sdkErr = asSdkError(err, "relayUnavailable");
            if (
              sdkErr.code === "cancelled" ||
              sdkErr.code === "proof" ||
              sdkErr.code === "invalidInput" ||
              sdkErr.code === "unsafeRecipient" ||
              sdkErr.code === "wrongChain" ||
              sdkErr.code === "notReady"
            ) {
              throw sdkErr;
            }
            // If proof was already spent on-chain, check whether it paid the exact same recipient!
            if (sdkErr.code === "alreadySpent") {
              const reconciled = await reconcileExistingClaim(token, nullifier, recipient, op?.signal);
              if (reconciled) {
                op?.onProgress?.("done", reconciled.hash);
                return reconciled;
              }
              throw sdkErr;
            }
            lastErr = sdkErr;
          }
        }

        if (!txHash) {
          throw lastErr ?? new SdkClientError("relayUnavailable", { retryable: true });
        }

        op?.onProgress?.("broadcast", txHash);
        op?.onProgress?.("confirming", txHash);
        try {
          const { receipt, confirmedBlock } = await rpc.waitForThreeConfirmations(txHash, {
            signal: op?.signal,
          });
          if (!receiptHasMatchingClaimedLog(receipt, poolAddress, token, nullifier, recipient)) {
            const reconciled = await reconcileExistingClaim(token, nullifier, recipient, op?.signal);
            if (reconciled) {
              op?.onProgress?.("done", reconciled.hash);
              return reconciled;
            }
            throw new SdkClientError("relayUnavailable", { retryable: true, txHash });
          }
          op?.onProgress?.("done", txHash);
          return { hash: txHash, block: confirmedBlock };
        } catch (err) {
          const sdkErr = asSdkError(err, "reverted");
          if (sdkErr.code === "reverted") {
            const reconciled = await reconcileExistingClaim(token, nullifier, recipient, op?.signal);
            if (reconciled) {
              op?.onProgress?.("done", reconciled.hash);
              return reconciled;
            }
          }
          throw sdkErr;
        }
      }

      // Direct self-pay fallback (requires wallet + acknowledgeRisk === true)
      const { account } = await requireWallet(op?.signal);
      const decodedProof = decodeGroth16ProofForSolidity(req.proof);
      const pubSignals = req.signals as readonly [
        bigint,
        bigint,
        bigint,
        bigint,
        bigint,
        bigint,
        bigint,
      ];

      op?.onProgress?.("signing");
      let hash: Hash;
      try {
        hash = await config.wallet!.writeContract({
          address: poolAddress,
          abi: POOL_ABI,
          functionName: "zkClaim",
          args: [token, decodedProof.pA, decodedProof.pB, decodedProof.pC, pubSignals],
          account: config.wallet!.account ?? account,
          chain: config.wallet!.chain,
        });
      } catch (err) {
        throw asSdkError(err, "reverted");
      }

      op?.onProgress?.("broadcast", hash);
      op?.onProgress?.("confirming", hash);
      const { receipt, confirmedBlock } = await rpc.waitForThreeConfirmations(hash, {
        signal: op?.signal,
      });
      if (!receiptHasMatchingClaimedLog(receipt, poolAddress, token, nullifier, recipient)) {
        const reconciled = await reconcileExistingClaim(token, nullifier, recipient, op?.signal);
        if (reconciled) {
          op?.onProgress?.("done", reconciled.hash);
          return reconciled;
        }
        throw new SdkClientError("reverted", { retryable: false, txHash: hash });
      }
      op?.onProgress?.("done", hash);
      return { hash, block: confirmedBlock };
    },

    async act(tokenRaw: Address, action: Action, op?: Op): Promise<Tx> {
      await ensurePreflight(op?.signal);
      const { account } = await requireWallet(op?.signal);
      const snap = await rpc.getConfirmedSnapshot(op?.signal);
      if (snap.degraded || snap.stale) {
        throw new SdkClientError("stale", { retryable: true });
      }

      const { state } = await readLaunchInternal(tokenRaw, snap, op?.signal);
      op?.onProgress?.("signing");

      let hash: Hash;
      try {
        if (action === "finalize") {
          if (state.poolStatus !== "AwaitingSettlement") {
            throw new SdkClientError("notReady", { retryable: true });
          }
          hash = await config.wallet!.writeContract({
            address: poolAddress,
            abi: POOL_ABI,
            functionName: "finalize",
            args: [state.token],
            account: config.wallet!.account ?? account,
            chain: config.wallet!.chain,
          });
        } else if (action === "cancelExpired") {
          if (snap.timestamp < state.deadline) {
            throw new SdkClientError("notReady", { retryable: true });
          }
          hash = await config.wallet!.writeContract({
            address: poolAddress,
            abi: POOL_ABI,
            functionName: "cancelExpired",
            args: [state.token],
            account: config.wallet!.account ?? account,
            chain: config.wallet!.chain,
          });
        } else if (typeof action === "object" && action !== null && isAddress(action.refundFor)) {
          const participant = getAddress(action.refundFor);
          if (state.poolStatus !== "Settled" && state.poolStatus !== "Cancelled") {
            throw new SdkClientError("notReady", { retryable: true });
          }
          if (state.r === 0n) {
            throw new SdkClientError("noRefund", { retryable: false });
          }
          hash = await config.wallet!.writeContract({
            address: poolAddress,
            abi: POOL_ABI,
            functionName: "refundFor",
            args: [state.token, participant],
            account: config.wallet!.account ?? account,
            chain: config.wallet!.chain,
          });
        } else {
          throw new SdkClientError("invalidInput", { retryable: false });
        }
      } catch (err) {
        throw asSdkError(err, "reverted");
      }

      op?.onProgress?.("broadcast", hash);
      op?.onProgress?.("confirming", hash);
      const { confirmedBlock } = await rpc.waitForThreeConfirmations(hash, {
        signal: op?.signal,
      });
      op?.onProgress?.("done", hash);
      return { hash, block: confirmedBlock };
    },

    async verify(tokenRaw: Address, op?: Op) {
      await ensurePreflight(op?.signal);
      const snap = await rpc.getConfirmedSnapshot(op?.signal);
      const { state, rawLaunch, coreToken, coreAddress } = await readLaunchInternal(
        tokenRaw,
        snap,
        op?.signal
      );

      const coverage: string[] = [
        `blocks:${coreToken.createBlock.toString()}..${snap.block.toString()}`,
        "pool_events(Joined,Settled,Cancelled,Refunded,Claimed)",
        "core_events(TradeExecuted,MigrateExecuted)",
        "merkle_root_reconstruction",
        "ledger_conservation_0wei",
        ...(snap.unknown.length > 0 ? [`degraded:${snap.unknown.join(",")}`] : []),
      ];

      const [joined, claimed, refunded, trades] = await Promise.all([
        fetchAllJoinedLogs(state.token, coreToken.createBlock, snap.block, snap, op?.signal),
        fetchAllClaimedLogs(state.token, coreToken.createBlock, snap.block, snap, op?.signal),
        rpc.getLogsPaginated({
          address: poolAddress,
          event: REFUNDED_EVENT,
          args: { token: state.token },
          fromBlock: coreToken.createBlock,
          toBlock: snap.block,
          signal: op?.signal,
          preferredClient: snap.primaryClient,
        }),
        rpc.getLogsPaginated({
          address: coreAddress,
          event: TRADE_EXECUTED_EVENT,
          args: { token: state.token },
          fromBlock: coreToken.createBlock,
          toBlock: snap.block,
          signal: op?.signal,
          preferredClient: snap.primaryClient,
        }),
      ]);

      const checks: { id: string; ok: boolean; evidence: string[] }[] = [];

      // 1. Merkle root reconstruction from public Joined events
      const hasher = pureDomainHasher;
      const tree = TicketMerkleTree.fromLeaves(
        hasher,
        joined.items.map((j) => j.leaf)
      );
      const expectedRoot = rawLaunch.status === 2 ? rawLaunch.finalRoot : rawLaunch.currentRoot;
      const rootMatch =
        joined.complete &&
        joined.items.length === rawLaunch.participantCount &&
        (rawLaunch.status === 0 ? true : tree.root === expectedRoot);
      checks.push({
        id: "merkle_root_match",
        ok: rootMatch,
        evidence: [
          `leaves=${joined.items.length}`,
          `expectedRoot=${expectedRoot.toString()}`,
          `rebuiltRoot=${tree.root.toString()}`,
        ],
      });

      // 2. Single atomic Pool batch buy (when Settled)
      const poolTrades = trades.logs.filter((log) => {
        const a = (log as unknown as { args?: { trader?: Address; isBuy?: boolean } }).args;
        return a?.trader?.toLowerCase() === poolAddress.toLowerCase() && a?.isBuy === true;
      });
      const batchOk =
        rawLaunch.status === 2
          ? poolTrades.length === 1
          : rawLaunch.status === 3
            ? poolTrades.length === 0
            : true;
      checks.push({
        id: "single_atomic_pool_batch",
        ok: batchOk,
        evidence: [`poolTrades=${poolTrades.length}`, `status=${state.poolStatus}`],
      });

      // 3. Zero-wei ledger conservation & dust bounds
      const N = rawLaunch.participantCount;
      const D = rawLaunch.totalDeposited;
      const P = rawLaunch.netSpent;
      const Q = rawLaunch.curveQuote;
      const T = rawLaunch.tokensAcquired;
      const q = rawLaunch.tokenPerTicket;
      const r = rawLaunch.refundPerTicket;
      const paidRefund = rawLaunch.paidRefunds;
      const dueRefund = rawLaunch.dueRefunds;
      const claimedAmt = rawLaunch.claimedTokens;
      const unclaimedAmt = rawLaunch.unclaimedTokens;
      const dustBNB = rawLaunch.dustBnb;
      const dustToken = rawLaunch.dustToken;

      const ledger: Ledger = {
        N,
        D,
        P,
        Q,
        T,
        q,
        r,
        paidRefund,
        dueRefund,
        claimed: claimedAmt,
        unclaimed: unclaimedAmt,
        dustBNB,
        dustToken,
      };

      const isTerminal = rawLaunch.status === 2 || rawLaunch.status === 3;
      const bnbConserved = isTerminal ? D === P + paidRefund + dueRefund + dustBNB : true;
      const tokenConserved = isTerminal ? T === claimedAmt + unclaimedAmt + dustToken : true;
      const dustBoundsOk =
        rawLaunch.status === 2
          ? dustBNB < BigInt(N) && dustToken < BigInt(N)
          : dustBNB === 0n && dustToken === 0n;

      checks.push({
        id: "ledger_conservation",
        ok: bnbConserved && tokenConserved && dustBoundsOk,
        evidence: [
          `D=${D.toString()}`,
          `P+paid+due+dustB=${(P + paidRefund + dueRefund + dustBNB).toString()}`,
          `T=${T.toString()}`,
          `claimed+unclaimed+dustT=${(claimedAmt + unclaimedAmt + dustToken).toString()}`,
          `refundEvents=${refunded.logs.length}`,
          `claimEvents=${claimed.items.length}`,
        ],
      });

      // 4. Equal-price zero-variance verification
      const allClaimsEqualQ = claimed.items.every((c) => c.amount === q);
      checks.push({
        id: "equal_allocation_zero_variance",
        ok: allClaimsEqualQ,
        evidence: [`q=${q.toString()}`, `r=${r.toString()}`, `k_upper_bound=${N}`],
      });

      return {
        block: snap.block,
        ledger,
        coverage,
        checks,
      };
    },
  };

  async function reconcileExistingClaim(
    token: Address,
    nullifier: bigint,
    expectedRecipient: Address,
    signal?: AbortSignal
  ): Promise<Tx | undefined> {
    try {
      const snap = await rpc.getConfirmedSnapshot(signal);
      const { coreToken } = await readLaunchInternal(token, snap, signal);
      const claimed = await fetchAllClaimedLogs(token, coreToken.createBlock, snap.block, snap, signal);
      const found = claimed.items.find((c) => c.nullifier === nullifier);
      if (found && found.recipient.toLowerCase() === expectedRecipient.toLowerCase()) {
        return { hash: found.transactionHash, block: found.blockNumber };
      }
      return undefined;
    } catch {
      return undefined;
    }
  }

  return sdk;
}

function receiptHasMatchingClaimedLog(
  receipt: TransactionReceipt,
  poolAddress: Address,
  token: Address,
  nullifier: bigint,
  recipient: Address
): boolean {
  for (const log of receipt.logs ?? []) {
    if (!log.address || log.address.toLowerCase() !== poolAddress.toLowerCase()) continue;
    try {
      const decoded = decodeEventLog({
        abi: POOL_ABI,
        data: log.data,
        topics: log.topics,
      });
      if (decoded.eventName !== "Claimed") continue;
      const args = decoded.args as unknown as {
        token: Address;
        nullifier: bigint;
        recipient: Address;
        amount: bigint;
      };
      if (
        getAddress(args.token).toLowerCase() === token.toLowerCase() &&
        BigInt(args.nullifier) === nullifier &&
        getAddress(args.recipient).toLowerCase() === recipient.toLowerCase() &&
        BigInt(args.amount) > 0n
      ) {
        return true;
      }
    } catch {
      // Ignore unrelated logs from the pool contract.
    }
  }
  return false;
}

function verifyAndExtractCreateFee(
  createArg: Hex,
  expected: {
    presetId: bigint;
    maxCreateFee: bigint;
    name: string;
    symbol: string;
    tokenUri: string;
    maxSupply: bigint;
    saleAmount: bigint;
    raiseAmount: bigint;
    quoteAsset: Address;
    customDataParams: Hex;
  }
): bigint {
  let decoded: {
    presetId: bigint;
    createFee: bigint;
    presaleQuote: bigint;
    antiSniperEnabled: boolean;
    partner: Address;
    initParams: {
      name: string;
      symbol: string;
      tokenUri: string;
      maxSupply: bigint;
      saleAmount: bigint;
      raiseAmount: bigint;
      quoteAsset: Address;
      tokenParams: Hex;
      vaultParams: Hex;
      curveParams: Hex;
      tradeParams: Hex;
      migrateParams: Hex;
      customDataParams: Hex;
    };
  };
  try {
    const [d] = decodeAbiParameters(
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
      createArg
    );
    decoded = d as typeof decoded;
  } catch {
    throw new SdkClientError("invalidInput", { retryable: false });
  }

  const isEmptySlot = (v: Hex) => !v || v === "0x";
  const createFee = BigInt(decoded.createFee);
  if (
    BigInt(decoded.presetId) !== expected.presetId ||
    createFee > expected.maxCreateFee ||
    BigInt(decoded.presaleQuote) !== 0n ||
    Boolean(decoded.antiSniperEnabled) !== false ||
    getAddress(decoded.partner).toLowerCase() !== zeroAddress ||
    decoded.initParams.name !== expected.name ||
    decoded.initParams.symbol !== expected.symbol ||
    decoded.initParams.tokenUri !== expected.tokenUri ||
    BigInt(decoded.initParams.maxSupply) !== expected.maxSupply ||
    BigInt(decoded.initParams.saleAmount) !== expected.saleAmount ||
    BigInt(decoded.initParams.raiseAmount) !== expected.raiseAmount ||
    getAddress(decoded.initParams.quoteAsset).toLowerCase() !== expected.quoteAsset.toLowerCase() ||
    !isEmptySlot(decoded.initParams.tokenParams) ||
    !isEmptySlot(decoded.initParams.vaultParams) ||
    !isEmptySlot(decoded.initParams.curveParams) ||
    !isEmptySlot(decoded.initParams.tradeParams) ||
    !isEmptySlot(decoded.initParams.migrateParams) ||
    decoded.initParams.customDataParams.toLowerCase() !== expected.customDataParams.toLowerCase()
  ) {
    throw new SdkClientError("invalidInput", { retryable: false });
  }
  return createFee;
}

// --- Pure synchronous Base32 + SHA-256 helpers for synchronous `confirmBackup()` ---
const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const UTF8_CHECKSUM_DOMAIN = new TextEncoder().encode("0x4-v1");

function concatBytesSync(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function encodeBase32UnpaddedSync(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let output = "";
  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | bytes[i]!;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31]!;
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31]!;
  }
  return output;
}

function decodeBase32UnpaddedSync(input: string): Uint8Array | undefined {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (let i = 0; i < input.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(input[i]!);
    if (idx < 0) return undefined;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  if (bits > 0 && ((value << (8 - bits)) & 0xff) !== 0) return undefined;
  return new Uint8Array(out);
}

// Pure FIPS 180-4 SHA-256 (32-bit bitwise, zero dependencies, browser & Node safe)
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

function sha256Sync(message: Uint8Array): Uint8Array {
  const bitLen = message.length * 8;
  const paddedLen = Math.ceil((message.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(message, 0);
  padded[message.length] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  dv.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = dv.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outDv = new DataView(out.buffer);
  outDv.setUint32(0, h0, false);
  outDv.setUint32(4, h1, false);
  outDv.setUint32(8, h2, false);
  outDv.setUint32(12, h3, false);
  outDv.setUint32(16, h4, false);
  outDv.setUint32(20, h5, false);
  outDv.setUint32(24, h6, false);
  outDv.setUint32(28, h7, false);
  return out;
}
