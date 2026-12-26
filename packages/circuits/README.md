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

## Deterministic Build & Verification

`build` is strictly separated from `setup` and NEVER regenerates random proving keys or mutates locked artifacts:

```bash
pnpm --filter @0xfour/circuits build      # compiles circom (--O2 --inspect), fetches hash-pinned zkey, verifies all artifact digests
pnpm --filter @0xfour/circuits typecheck
pnpm --filter @0xfour/circuits test       # verifies locked vectors, frozen proofs, fresh proofs, 7/7 mutations, 12/12 invalid witnesses
```

To resolve only the hash-pinned `claim_final.zkey` (from `~/.cache/0xfour/`, `ZEROXFOUR_ZKEY_PATH`, `ZEROXFOUR_ZKEY_URL`, or the release URL in `artifacts/claim-manifest.json`):

```bash
pnpm --filter @0xfour/circuits fetch:zkey
```

> **Setup & License Notice**: The pinned proving key uses a single-contributor dev/testnet setup (`deterministic-dev-testnet-only-NOT-FOR-MAINNET`, recorded in `artifacts/claim-manifest.json`). Mainnet deployments MUST use an auditable multi-party trusted setup ceremony. The generated Solidity verifier `packages/contracts/src/verifiers/ClaimVerifier.sol` retains `snarkjs`'s original `GPL-3.0` SPDX license.
