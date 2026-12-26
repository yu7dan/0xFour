# `@0xfour/contracts`

OpenFour-native Solidity modules, validator, Groth16 claim verifier, and production `ZeroXFourLaunchPool` for **0xFour V3** on BNB Smart Chain.

## OpenFour 7-Slot Composition (5/7 Official Slots Reused)

| Slot | Implementation | Role |
| --- | --- | --- |
| `tokenImpl` | Official `OpenFourToken` (reused) | Native ERC-20 token |
| `Token` (0) | Official `StandardTokenModule` (reused) | Supply & module binding |
| `Vault` (1) | Official `StandardVault` (reused) | Bonding inventory, raised funds, phase machine |
| `Curve` (2) | Official `BondingCurveModule` (reused) | Official bonding-curve pricing |
| `Trade` (3) | **`ZeroXFourTradeModule`** (custom) | Default-locked pre-settlement gate; permits single atomic Pool buy, then hands off to open trading |
| `Migrate` (4) | Official `BondingPcsV2MigrateModule` (reused) | Native PancakeSwap V2 graduation |
| `CustomData` (5) | **`ZeroXFourCustomDataModule`** (custom) | Per-token immutable launch rules, single batch-buy `afterHook`, `onMigrate` recorder, 9-field `moduleEncodeSchema()` |

Auxiliary contracts (outside the 7 slots): `ZeroXFourPresetValidator`, immutable `ZeroXFourLaunchPool`, `ClaimVerifier` (Groth16 BN254), and `Poseidon2` (circomlib-exact).

## Commands

```bash
pnpm --filter @0xfour/contracts build
pnpm --filter @0xfour/contracts typecheck
pnpm --filter @0xfour/contracts test
pnpm --filter @0xfour/contracts test:fork
```
