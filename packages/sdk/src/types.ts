import type { Address, Hash, Hex, PublicClient, WalletClient } from "viem";

export type Stage =
  | "loading"
  | "proving"
  | "signing"
  | "queued"
  | "broadcast"
  | "confirming"
  | "done";

export type Op = {
  signal?: AbortSignal;
  onProgress?: (stage: Stage, hash?: Hash) => void;
};

export type Tx = {
  hash: Hash;
  block: bigint;
};

export type ErrorCode =
  | "wrongChain"
  | "accountChanged"
  | "walletRequired"
  | "rejected"
  | "unsupportedPreset"
  | "invalidInput"
  | "backupRequired"
  | "invalidRecovery"
  | "notOpen"
  | "full"
  | "alreadyJoined"
  | "notEligible"
  | "notReady"
  | "paused"
  | "stale"
  | "rpcUnavailable"
  | "pendingUnknown"
  | "reorg"
  | "reverted"
  | "assetMismatch"
  | "proof"
  | "cancelled"
  | "alreadySpent"
  | "unsafeRecipient"
  | "relayUnavailable"
  | "rateLimited"
  | "noRefund"
  | "priceLimit";

export type SdkError = {
  code: ErrorCode;
  retryable: boolean;
  txHash?: Hash;
  nonce?: number;
};

export type PoolStatus =
  | "Upcoming"
  | "Open"
  | "Full"
  | "AwaitingSettlement"
  | "Settling"
  | "Settled"
  | "Cancelled";

export type VaultPhase =
  | "Created"
  | "Trading"
  | "MigratePending"
  | "Migrated"
  | "Terminal"
  | "SoldOut";

export type Plan = {
  planId: string;
  d: bigint;
  maxParticipants: number;
  windowSeconds: bigint;
  graceSeconds: bigint;
  maxPriceWeiPerToken: bigint;
  maxFeeBps: number;
  raiseAmount: bigint;
};

export type State = {
  token: Address;
  chainId: number;
  block: bigint;
  blockHash: Hash;
  poolStatus: PoolStatus;
  vaultPhase: VaultPhase;
  paused: boolean;
  stale: boolean;
  start: bigint;
  end: bigint;
  deadline: bigint;
  N: number;
  maxParticipants: number;
  d: bigint;
  capWei: bigint;
  q: bigint;
  r: bigint;
  route?: { kind: "four" | "pcsV2"; url: string };
};

export type TicketStatus = {
  token: Address;
  index: number;
  refundDue: bigint;
  refundedAs?: "BNB" | "WBNB";
};

export type Hygiene = {
  light: "red" | "amber" | "green";
  reasons: string[];
  block: bigint;
  time: bigint;
  k: number;
  coverage: string[];
  unknown: string[];
};

export type Field = {
  name: string;
  abiType: string;
  decimals: number;
  optional: boolean;
};

export type Schema = {
  kind: "token" | "vault" | "curve" | "trade" | "migrate" | "customData";
  version: string;
  params: readonly Field[];
};

export type Create = {
  name: string;
  symbol: string;
  iconURI: string;
  planId: string;
  capWei: bigint;
};

export type InviteBatch = {
  batchId: bigint;
  root: bigint;
  count: number;
  uri: string;
  digest: Hex;
};

export type RecoveryCode = string;

declare const handle: unique symbol;
export type LocalHandle = { readonly [handle]: "local" };

export type RelayRequest = {
  chainId: number;
  pool: Address;
  token: Address;
  proof: Hex;
  signals: readonly bigint[];
};

export type Config = {
  chainId: number;
  registry: Address;
  pool: Address;
  presetId: bigint;
  rpc: readonly [PublicClient, PublicClient, ...PublicClient[]];
  wallet?: WalletClient;
  manifest: { uri: string; sha256: Hex };
  worker: () => Worker;
  issue: (
    caller: Address,
    request: Create & { invite?: InviteBatch },
    initParams: readonly Hex[]
  ) => Promise<{ createArg: Hex; signature: Hex }>;
  relays: readonly ((req: RelayRequest, op?: Op) => Promise<Hash>)[];
};

export type Ledger = {
  N: number;
  D: bigint;
  P: bigint;
  Q: bigint;
  T: bigint;
  q: bigint;
  r: bigint;
  paidRefund: bigint;
  dueRefund: bigint;
  claimed: bigint;
  unclaimed: bigint;
  dustBNB: bigint;
  dustToken: bigint;
};

export type Action = "finalize" | "cancelExpired" | { refundFor: Address };

export interface SDK {
  schema(): Promise<{
    base: readonly Field[];
    slots: readonly Schema[];
    plans: readonly Plan[];
  }>;
  list(op?: Op): Promise<readonly State[]>;
  read(token: Address): Promise<State>;
  watch(
    token: Address,
    next: (state: State) => void,
    fail: (e: SdkError) => void
  ): () => void;
  create(input: Create, op?: Op): Promise<Tx & { token: Address }>;
  prepare(
    token: Address,
    op?: Op
  ): Promise<{ ticket: LocalHandle; backup: RecoveryCode }>;
  confirmBackup(ticket: LocalHandle, saved: RecoveryCode): void;
  join(token: Address, ticket: LocalHandle, op?: Op): Promise<Tx>;
  tickets(owner: Address, op?: Op): Promise<readonly TicketStatus[]>;
  recover(token: Address, code: RecoveryCode, op?: Op): Promise<LocalHandle>;
  isSpent(ticket: LocalHandle, op?: Op): Promise<boolean>;
  release(ticket: LocalHandle): void;
  hygiene(token: Address, recipient: Address, op?: Op): Promise<Hygiene>;
  prove(ticket: LocalHandle, recipient: Address, op?: Op): Promise<RelayRequest>;
  submit(
    req: RelayRequest,
    mode: "relay" | "direct",
    acknowledgeRisk: boolean,
    op?: Op
  ): Promise<Tx>;
  act(token: Address, action: Action, op?: Op): Promise<Tx>;
  verify(
    token: Address,
    op?: Op
  ): Promise<{
    block: bigint;
    ledger?: Ledger;
    coverage: string[];
    checks: readonly { id: string; ok: boolean; evidence: string[] }[];
  }>;
}

/**
 * Optional runtime overrides (non-breaking extension of Config for deployments/tests).
 * Callers passing plain `Config` work out of the box with safe defaults.
 */
export type ExtendedConfig = Config & {
  deployBlock?: bigint;
  verifiedFourBaseUrl?: string;
  pcsV2Factory?: Address;
  pcsV2SwapBaseUrl?: string;
  plans?: readonly Plan[];
  pollIntervalMs?: number;
  rpcTimeoutMs?: number;
  maxSnapshotAgeMs?: number;
  nowMs?: () => number;
  fetchFn?: typeof fetch;
  /** Optional hook returning addresses exposed in the current browser session (never local input alone). */
  getSessionExposedAddresses?: () => readonly Address[];
  /** Optional hook returning top-level native funding edges observed for recipient in [fromBlock, toBlock]. */
  scanNativeTransfers?: (
    recipient: Address,
    fromBlock: bigint,
    toBlock: bigint
  ) => Promise<{
    transfers: readonly { from: Address; to: Address; value: bigint }[];
    complete: boolean;
  }>;
  /** Optional dangerous protocol addresses in addition to auto-discovered launch contracts. */
  extraDangerousAddresses?: readonly Address[];
};
