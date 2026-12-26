/**
 * Strict manifest, role-separation, exact custom-error decoding, and Core event-log verification
 * helpers for Gate 0.5 live harness. Separated into a pure module so negative/fault regressions
 * run automatically in CI (`pnpm test`).
 */
import {
  decodeAbiParameters,
  decodeEventLog,
  getAddress,
  keccak256,
  parseAbi,
  toBytes,
  type Address,
  type Hex,
} from "viem";

export const TRUSTED_BSC_TESTNET_MANIFEST = {
  chainId: 97,
  wbnb: "0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd" as Address,
  pcsV2Factory: "0x6725F303b657a9451d8BA641348b6761A6CC7a17" as Address,
  bondingPresetId: 1778027615722n,
  expectedMigrateTagId: "0x37d2350f0b6e04f0" as Hex,
  official: {
    registry: {
      proxy: "0xE5014c0616e528B0ABF7CC120A58032c1FbE7060" as Address,
      impl: "0x4539839A0DC318E6dcFb43AaaEEfc391C85f4071" as Address,
      codeHash: "0xc40695668d8b12af0b4dfbfd38a643562110a88972e471095f302f8cfd250b53" as Hex,
    },
    feeRouter: {
      proxy: "0x5BEA99298A6E731897ef2516EafC1f0289e0cc87" as Address,
      impl: "0xdFD0946F09c1d262A123345B82a2439797AB9459" as Address,
      codeHash: "0xcb9f2fbab28eadcdfa31913799044f5cd2c7a851216632c43365f9ca196adaaf" as Hex,
    },
    core: {
      proxy: "0xd6DAC7815A3B007822E0829bcDB3f193041285Db" as Address,
      impl: "0xEDF713d363b481cFB1824De1312c88D0bA541033" as Address,
      codeHash: "0xbdd646c3b367a9e3b05eb01cc8e0d8f22dcff22ca145edc2d7876531c62976fa" as Hex,
    },
    createDeployer: {
      proxy: "0x8B67c37f17856B13Ff86A33Cc5386bC0A589D37B" as Address,
      impl: "0x52CF037688250c9da64DdCa84895B864C7D8F694" as Address,
      codeHash: "0x671104665e130b0a10d0ee0786beb65a3f854984313f86edfdf9e9c303081a61" as Hex,
    },
    tools: {
      proxy: "0xdECbE01E91A3c0Abf841d3E32c1587a3b62E38c6" as Address,
      impl: "0x616d05Bd917ca68cb90117E7C7594ee5456520b9" as Address,
      codeHash: "0x358b96b024d7ca84744638203d81994dedb408856ef36da462604b9c70e13de7" as Hex,
    },
  },
} as const;

export const CUSTOM_ERROR_SELECTORS = {
  CoreErrBudgetNotExecutable: keccak256(toBytes("CoreErrBudgetNotExecutable()")).slice(0, 10) as Hex,
  CoreErrTradeRejected: keccak256(toBytes("CoreErrTradeRejected()")).slice(0, 10) as Hex,
  CoreErrSlippage: keccak256(toBytes("CoreErrSlippage()")).slice(0, 10) as Hex,
  LaunchLocked: keccak256(toBytes("LaunchLocked()")).slice(0, 10) as Hex,
} as const;

export const CORE_EVENT_TOPICS = {
  TradeExecuted: keccak256(
    toBytes(
      "TradeExecuted(address,address,uint256,bool,address,address,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256)"
    )
  ),
  PhaseTransition: keccak256(toBytes("PhaseTransition(address,uint8,uint8,address)")),
  MigrateExecuted: keccak256(
    toBytes("MigrateExecuted(uint256,address,address,address,address,bytes8,uint256,uint256,bytes32,uint8,bytes)")
  ),
} as const;

const CORE_EVENTS_ABI = parseAbi([
  "event TradeExecuted(address indexed token,address indexed trader,uint256 indexed presetId,bool isBuy,address quoteAsset,address vault,uint256 requestedTokenAmount,uint256 tokenAmount,uint256 curveQuoteAmount,uint256 traderQuoteAmount,uint256 lastPrice,uint256 slippageLimit,uint256 protocolFee,uint256 taxFee,uint256 devFee,uint256 antiSniperFee,uint256 totalRaised,uint256 remainingForSale)",
  "event PhaseTransition(address indexed token,uint8 from,uint8 to,address operator)",
  "event MigrateExecuted(uint256 indexed presetId,address indexed caller,address indexed token,address vault,address migrateModule,bytes8 migrateTagId,uint256 totalRaised,uint256 remainingForSale,bytes32 hookDataHash,uint8 migratedDataVersion,bytes encodedMigratedData)",
]);

export type ExpectedCustomErrorName = keyof typeof CUSTOM_ERROR_SELECTORS;

const NON_REVERT_RPC_ERROR_NAMES = new Set([
  "InvalidParamsRpcError",
  "InvalidInputRpcError",
  "InvalidRequestRpcError",
  "ParseRpcError",
  "MethodNotFoundRpcError",
  "MethodNotSupportedRpcError",
  "InternalRpcError",
  "ResourceNotFoundRpcError",
  "ResourceUnavailableRpcError",
  "LimitExceededRpcError",
  "HttpRequestError",
  "TimeoutError",
  "WebSocketRequestError",
  "RpcRequestError",
]);

function isNonRevertRpcNode(rec: Record<string, unknown>): boolean {
  const name = typeof rec.name === "string" ? rec.name : "";
  if (NON_REVERT_RPC_ERROR_NAMES.has(name)) return true;
  const code = typeof rec.code === "number" ? rec.code : undefined;
  // Standard JSON-RPC transport / parameter / server error codes (never EVM execution reverts).
  if (code !== undefined && code !== 3 && code !== -32000 && code !== -32015) {
    return true;
  }
  if (code === -32000) {
    const msg = `${typeof rec.shortMessage === "string" ? rec.shortMessage : ""} ${typeof rec.message === "string" ? rec.message : ""}`;
    if (!/revert/i.test(msg)) return true;
  }
  return false;
}

function isAuthenticRevertNode(rec: Record<string, unknown>): boolean {
  if (isNonRevertRpcNode(rec)) return false;
  const name = typeof rec.name === "string" ? rec.name : "";
  if (name === "ContractFunctionRevertedError" || name === "RawContractError") {
    return true;
  }
  const code = typeof rec.code === "number" ? rec.code : undefined;
  if (code === 3 || code === -32015) return true;
  if (code === -32000) {
    const msg = `${typeof rec.shortMessage === "string" ? rec.shortMessage : ""} ${typeof rec.message === "string" ? rec.message : ""}`;
    return /execution reverted|reverted/i.test(msg);
  }
  return false;
}

function readHexDataFromNode(rec: Record<string, unknown>): Hex | null {
  for (const key of ["raw", "data"]) {
    const val = rec[key];
    if (typeof val === "string" && /^0x[0-9a-fA-F]{8,}$/.test(val)) {
      return val.toLowerCase() as Hex;
    }
    if (val && typeof val === "object" && typeof (val as Record<string, unknown>).data === "string") {
      const inner = (val as Record<string, unknown>).data as string;
      if (/^0x[0-9a-fA-F]{8,}$/.test(inner)) {
        return inner.toLowerCase() as Hex;
      }
    }
  }
  return null;
}

/**
 * Extracts raw EVM revert data ONLY from an authentic contract-revert error chain.
 * Explicitly rejects non-revert JSON-RPC metadata (e.g. -32602 InvalidParams with arbitrary `.data`).
 */
export function extractRevertDataHex(err: unknown): Hex | null {
  const chain: Record<string, unknown>[] = [];
  const seen = new Set<unknown>();
  let cur: unknown = err;
  while (cur && typeof cur === "object" && !seen.has(cur)) {
    seen.add(cur);
    const rec = cur as Record<string, unknown>;
    chain.push(rec);
    cur = rec.cause;
  }

  // First: if ANY node in the error chain is an explicit non-revert RPC/transport error, reject immediately.
  for (const node of chain) {
    if (isNonRevertRpcNode(node)) {
      return null;
    }
  }

  // Second: extract revert hex ONLY from a node explicitly classified as an authentic EVM revert.
  for (const node of chain) {
    if (isAuthenticRevertNode(node)) {
      const hex = readHexDataFromNode(node);
      if (hex) return hex;
    }
  }

  return null;
}

/**
 * Executes `fn` expecting an exact EVM custom error selector.
 * - If `fn` succeeds -> throws `ExpectedRevertButSucceeded` OUTSIDE any catch block.
 * - If `fn` fails with RPC timeout / InvalidParams (-32602) / non-revert error -> throws `UnexpectedNonRevertError`.
 * - If `fn` reverts with a different selector -> throws `UnexpectedRevertSelector`.
 */
export async function assertExactCustomError(
  label: string,
  fn: () => Promise<unknown>,
  expectedName: ExpectedCustomErrorName
): Promise<{ label: string; reverted: true; errorName: ExpectedCustomErrorName; selector: Hex; rawData: Hex }> {
  let succeeded = false;
  let caught: unknown;
  try {
    await fn();
    succeeded = true;
  } catch (err) {
    caught = err;
  }
  if (succeeded) {
    throw new Error(`ExpectedRevertButSucceeded(${label}): expected ${expectedName}, but call succeeded`);
  }
  const rawData = extractRevertDataHex(caught);
  if (!rawData) {
    throw new Error(
      `UnexpectedNonRevertError(${label}): expected ${expectedName}, got non-revert failure: ${String(caught)}`
    );
  }
  const actualSelector = rawData.slice(0, 10).toLowerCase() as Hex;
  const expectedSelector = CUSTOM_ERROR_SELECTORS[expectedName].toLowerCase() as Hex;
  if (actualSelector !== expectedSelector) {
    throw new Error(
      `UnexpectedRevertSelector(${label}): expected ${expectedName} (${expectedSelector}), got ${actualSelector} (${rawData})`
    );
  }
  return { label, reverted: true, errorName: expectedName, selector: actualSelector, rawData };
}

/**
 * Evaluates a locked-window `Tools.estimate*` call without conflating non-zero returns or RPC errors with reverts.
 */
export async function observeLockedEstimate(
  label: string,
  fn: () => Promise<{ userPays: bigint; tokenAmount: bigint }>
): Promise<
  | { label: string; outcome: "returned_zero"; userPays: "0"; tokenAmount: "0" }
  | { label: string; outcome: "reverted"; selector: Hex; rawData: Hex }
> {
  let result: { userPays: bigint; tokenAmount: bigint } | undefined;
  let caught: unknown;
  try {
    result = await fn();
  } catch (err) {
    caught = err;
  }
  if (result !== undefined) {
    if (result.userPays !== 0n || result.tokenAmount !== 0n) {
      throw new Error(
        `NonZeroLockedEstimate(${label}): userPays=${result.userPays}, tokenAmount=${result.tokenAmount}`
      );
    }
    return { label, outcome: "returned_zero", userPays: "0", tokenAmount: "0" };
  }
  const rawData = extractRevertDataHex(caught);
  if (!rawData) {
    throw new Error(`UnexpectedNonRevertError(${label}): estimate failed without revert data: ${String(caught)}`);
  }
  return { label, outcome: "reverted", selector: rawData.slice(0, 10).toLowerCase() as Hex, rawData };
}

export type RawLogEntry = { address: Address; data: Hex; topics: readonly Hex[] };

/**
 * Strictly verifies that `coreAddr` emitted EXACTLY 1 `TradeExecuted` log matching `(expectedToken, expectedPool)`.
 * Pre-filters by `(emitter, topic0)` and NEVER wraps decoding or assertions in try/catch.
 */
export function verifySinglePoolTradeExecuted(
  logs: readonly RawLogEntry[],
  coreAddr: Address,
  expectedToken: Address,
  expectedPool: Address
): number {
  const normCore = getAddress(coreAddr).toLowerCase();
  const normToken = getAddress(expectedToken);
  const normPool = getAddress(expectedPool);

  let count = 0;
  for (const log of logs) {
    if (log.address.toLowerCase() !== normCore) continue;
    if (log.topics[0]?.toLowerCase() !== CORE_EVENT_TOPICS.TradeExecuted.toLowerCase()) continue;

    const decoded = decodeEventLog({
      abi: CORE_EVENTS_ABI,
      eventName: "TradeExecuted",
      data: log.data,
      topics: log.topics as [Hex, ...Hex[]],
    });
    const args = decoded.args as { token: Address; trader: Address };
    if (getAddress(args.token) !== normToken) {
      throw new Error(`TradeExecutedMismatch: wrong token ${args.token} != ${normToken}`);
    }
    if (getAddress(args.trader) !== normPool) {
      throw new Error(`TradeExecutedMismatch: wrong trader ${args.trader} != ${normPool}`);
    }
    count++;
  }
  if (count !== 1) {
    throw new Error(`TradeExecutedCountMismatch: expected 1, got ${count}`);
  }
  return count;
}

/**
 * Strictly verifies all Core graduation logs (`TradeExecuted`, `PhaseTransition`, `MigrateExecuted`).
 * Pre-filters by `(emitter, topic0)` so decode/assertion failures ALWAYS throw outward.
 */
export function verifyGraduationLogs(
  logs: readonly RawLogEntry[],
  expected: {
    core: Address;
    pool: Address;
    presetId: bigint;
    token: Address;
    vault: Address;
    migrateModule: Address;
    migrateTagId: Hex;
  }
): { tradeExecutedCount: number; migrateExecutedCount: number; phases: string[]; migrateTagId: Hex; pair: Address } {
  const tradeExecutedCount = verifySinglePoolTradeExecuted(logs, expected.core, expected.token, expected.pool);

  const normCore = getAddress(expected.core).toLowerCase();
  const normToken = getAddress(expected.token);
  const normVault = getAddress(expected.vault);
  const normMigMod = getAddress(expected.migrateModule);

  const phases: string[] = [];
  let migrateExecutedCount = 0;
  let migrateTagId: Hex | undefined;
  let pair: Address | undefined;

  for (const log of logs) {
    if (log.address.toLowerCase() !== normCore) continue;
    const topic0 = log.topics[0]?.toLowerCase();

    if (topic0 === CORE_EVENT_TOPICS.PhaseTransition.toLowerCase()) {
      const decoded = decodeEventLog({
        abi: CORE_EVENTS_ABI,
        eventName: "PhaseTransition",
        data: log.data,
        topics: log.topics as [Hex, ...Hex[]],
      });
      const args = decoded.args as { token: Address; from: number; to: number };
      if (getAddress(args.token) !== normToken) {
        throw new Error(`PhaseTransitionMismatch: foreign token ${args.token} != ${normToken}`);
      }
      phases.push(`${args.from}->${args.to}`);
    } else if (topic0 === CORE_EVENT_TOPICS.MigrateExecuted.toLowerCase()) {
      migrateExecutedCount++;
      const decoded = decodeEventLog({
        abi: CORE_EVENTS_ABI,
        eventName: "MigrateExecuted",
        data: log.data,
        topics: log.topics as [Hex, ...Hex[]],
      });
      const args = decoded.args as {
        presetId: bigint;
        token: Address;
        vault: Address;
        migrateModule: Address;
        migrateTagId: Hex;
        migratedDataVersion: number;
        encodedMigratedData: Hex;
      };
      if (args.presetId !== expected.presetId) {
        throw new Error(`MigrateExecutedMismatch: presetId ${args.presetId} != ${expected.presetId}`);
      }
      if (getAddress(args.token) !== normToken) {
        throw new Error(`MigrateExecutedMismatch: token ${args.token} != ${normToken}`);
      }
      if (getAddress(args.vault) !== normVault) {
        throw new Error(`MigrateExecutedMismatch: vault ${args.vault} != ${normVault}`);
      }
      if (getAddress(args.migrateModule) !== normMigMod) {
        throw new Error(`MigrateExecutedMismatch: migrateModule ${args.migrateModule} != ${normMigMod}`);
      }
      if (args.migrateTagId.toLowerCase() !== expected.migrateTagId.toLowerCase()) {
        throw new Error(`MigrateExecutedMismatch: migrateTagId ${args.migrateTagId} != ${expected.migrateTagId}`);
      }
      if (args.migratedDataVersion !== 1) {
        throw new Error(`MigrateExecutedMismatch: migratedDataVersion ${args.migratedDataVersion} != 1`);
      }
      migrateTagId = args.migrateTagId;
      const [decodedPair] = decodeAbiParameters([{ type: "address" }], args.encodedMigratedData);
      pair = getAddress(decodedPair);
    }
  }

  if (migrateExecutedCount !== 1 || !migrateTagId || !pair) {
    throw new Error(`MigrateExecutedCountMismatch: expected 1, got ${migrateExecutedCount}`);
  }
  if (phases.join(",") !== "1->5,5->2,2->3") {
    throw new Error(`PhaseSequenceMismatch: expected 1->5,5->2,2->3, got ${phases.join(",")}`);
  }

  return { tradeExecutedCount, migrateExecutedCount, phases, migrateTagId, pair };
}

export function assertDistinctRoles(roles: Record<string, Address>): void {
  const seen = new Map<string, string>();
  for (const [role, addr] of Object.entries(roles)) {
    const norm = getAddress(addr).toLowerCase();
    const prev = seen.get(norm);
    if (prev) {
      throw new Error(`DuplicateRoleAddress: ${role} and ${prev} share ${getAddress(addr)}`);
    }
    seen.set(norm, role);
  }
}

export function assertManifestMatches(
  observed: {
    chainId: number;
    wbnb: Address;
    impls: Record<keyof typeof TRUSTED_BSC_TESTNET_MANIFEST.official, { address: Address; codeHash: Hex }>;
  },
  expected = TRUSTED_BSC_TESTNET_MANIFEST
): void {
  if (observed.chainId !== expected.chainId) {
    throw new Error(`ManifestMismatch: chainId ${observed.chainId} != ${expected.chainId}`);
  }
  if (getAddress(observed.wbnb) !== getAddress(expected.wbnb)) {
    throw new Error(`ManifestMismatch: WBNB ${observed.wbnb} != ${expected.wbnb}`);
  }
  for (const key of Object.keys(expected.official) as Array<keyof typeof expected.official>) {
    const exp = expected.official[key];
    const got = observed.impls[key];
    if (getAddress(got.address) !== getAddress(exp.impl)) {
      throw new Error(`ManifestMismatch(${key}): impl ${got.address} != ${exp.impl}`);
    }
    if (got.codeHash.toLowerCase() !== exp.codeHash.toLowerCase()) {
      throw new Error(`ManifestMismatch(${key}): codeHash ${got.codeHash} != ${exp.codeHash}`);
    }
  }
}
