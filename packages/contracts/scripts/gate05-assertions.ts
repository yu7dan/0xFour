/**
 * Strict manifest, role-separation, and exact custom-error assertion helpers for Gate 0.5 live harness.
 * Separated into a pure module so negative/fault regressions run automatically in CI (`pnpm test`).
 */
import { getAddress, keccak256, toBytes, type Address, type Hex } from "viem";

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

export type ExpectedCustomErrorName = keyof typeof CUSTOM_ERROR_SELECTORS;

export function extractRevertDataHex(err: unknown): Hex | null {
  const seen = new Set<unknown>();
  let cur: unknown = err;
  while (cur && typeof cur === "object" && !seen.has(cur)) {
    seen.add(cur);
    const rec = cur as Record<string, unknown>;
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
    cur = rec.cause;
  }
  return null;
}

/**
 * Executes `fn` expecting an exact EVM custom error selector.
 * - If `fn` succeeds -> throws `ExpectedRevertButSucceeded` OUTSIDE any catch block.
 * - If `fn` fails with RPC timeout / network / unknown error -> rethrows `UnexpectedNonRevertError`.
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
 * Evaluates a locked-window `Tools.estimate*` call without conflating non-zero returns or RPC failures with reverts.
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
