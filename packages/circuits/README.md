# `@0xfour/circuits`

Zero-knowledge Groth16 circuits, domain-separated BN254 Poseidon hashing, Depth-12 ticket Merkle tree, and RFC 4648 `RecoveryCode` key derivation for **0xFour V3**.

## Circuit Overview (`ZeroXFourClaimV1`)

- **Source**: `circuits/claim.circom` (`circom --O2 --inspect`, 0 warnings, `9,854` constraints, `pot14`)
- **Public inputs (7, ordered, 0 public outputs)**:
  1. `finalRoot` — Sealed Depth-12 Poseidon Merkle root of the launch
  2. `D_L` — Launch domain `H(1000, 1, chainId, pool, token, launchId)`
  3. `nullifier` — `H(2002, D_L, s, A)`
  4. `tier` — Denomination index `{0, 1, 2, 3, 4}` (`0.01 / 0.05 / 0.10 / 0.50 / 1.00 BNB`)
  5. `recipient` — Non-zero 160-bit recipient address `B`
  6. `relayerPacked` — `(uint160(relayer) << 16) | uint16(relayerFeeBps)`, constrained to `0` in v1 sponsored zero-fee mode
  7. `bind` — `H(2003, D_L, nullifier, tier, recipient, relayerPacked)`

## Build & Verify

```bash
pnpm --filter @0xfour/circuits build
pnpm --filter @0xfour/circuits typecheck
pnpm --filter @0xfour/circuits test
```

> **Setup Notice**: The build script uses a deterministic dev/testnet-only Groth16 setup (`setupSource: "deterministic-dev-testnet-only-NOT-FOR-MAINNET"`). Mainnet deployments MUST use an auditable multi-party trusted setup ceremony.
