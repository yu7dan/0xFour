/**
 * Canonical 0xFour V3 cryptographic domain tags & field constants.
 * Must stay bit-for-bit identical across circuits, Solidity contracts, and SDK.
 */
export const BN254_FR =
  21888242871839275222246405745257275088548364400416034343698204186575808495617n;

export const PROTOCOL_VERSION = 1n;
export const MERKLE_DEPTH = 12;
export const MAX_PARTICIPANTS = 4096;

export const DOMAIN_TAGS = {
  launch: 1000n,
  commit: 1001n,
  ticket: 1002n,
  ticketNode: 1003n,
  spend: 2002n,
  payout: 2003n,
  inviteLeaf: 3003n,
  inviteNode: 3004n,
  inviteSpend: 3005n,
  join: 3006n,
  payoutV2: 4001n,
} as const;

export const DENOMINATIONS_WEI = [
  10_000_000_000_000_000n, // 0.01 BNB -> tier 0
  50_000_000_000_000_000n, // 0.05 BNB -> tier 1
  100_000_000_000_000_000n, // 0.10 BNB -> tier 2
  500_000_000_000_000_000n, // 0.50 BNB -> tier 3
  1_000_000_000_000_000_000n, // 1.00 BNB -> tier 4
] as const;

export function assertCanonicalField(value: bigint, label: string): bigint {
  if (value < 0n || value >= BN254_FR) {
    throw new RangeError(`${label} must be a canonical BN254 scalar field element`);
  }
  return value;
}

export function addressToField(addr: string): bigint {
  if (!/^0x[0-9a-fA-F]{40}$/.test(addr)) {
    throw new Error(`Invalid EVM address: ${addr}`);
  }
  return BigInt(addr);
}

export function packRelayer(relayer: string, relayerFeeBps: number): bigint {
  if (!Number.isInteger(relayerFeeBps) || relayerFeeBps < 0 || relayerFeeBps > 0xffff) {
    throw new RangeError(`Invalid relayerFeeBps: ${relayerFeeBps}`);
  }
  return (addressToField(relayer) << 16n) | BigInt(relayerFeeBps);
}
