# OpenFour & Four.meme Ecosystem Integration

**0xFour V3** is built directly as an **OpenFour Preset** (`presetId = 9004001`) that composes official OpenFour modules with minimal, auditable launch-only privacy extensions.

## Provenance & Deployment Disclosure

> **Important:** All BSC Testnet demonstrations run on **developer-owned isolated OpenFour proxy contracts** that reuse the pinned official BSC Testnet OpenFour implementations (verified by exact ERC-1967 implementation address and runtime bytecode hash). **This repository is a hackathon prototype and official-review integration pack — it is NOT an official Four.meme mainnet listing or approved production preset.**

## 7-Slot OpenFour Architecture (5 Reused + 2 Custom)

| Slot | Role | Implementation | Reused / Custom |
| --- | --- | --- | --- |
| 0 | Token Implementation | Official `OpenFourToken` (`TOKEN_STANDARD`) | **Reused (Official)** |
| 1 | Token Module | Official `OpenFourTokenModule` | **Reused (Official)** |
| 2 | Vault Module | Official `OpenFourVault` (`VAULT_BASIC`) | **Reused (Official)** |
| 3 | Bonding Curve | Official `BondingCurve` (`CURVE_BONDING`) | **Reused (Official)** |
| 4 | Trade Module | `ZeroXFourTradeModule` (`module.trade.0xfour.v1`) | **Custom** |
| 5 | Migrate Module | Official `BondingPcsV2` (`MIGRATE_BONDING`) | **Reused (Official)** |
| 6 | CustomData Module | `ZeroXFourCustomDataModule` (`module.data.0xfour.v1`) | **Custom** |

### Supporting Production Contracts

- **`ZeroXFourPresetValidator`**: Enforces `presaleQuote == 0`, WBNB quote asset, trusted `ZeroXFourLaunchPool` binding, and valid schedule/cap configuration at `Core.createToken` time.
- **`ZeroXFourBindingGuard`**: Immutable stateless guard verifying all 7 OpenFour slots, validator address, `ModuleKind`, `moduleEncodeSchema().kind`, untouched vault inventory, and post-bind Registry `presetSnapshotHash` drift.
- **`ZeroXFourLaunchPool`**: Holds fixed-denomination deposits in a Depth-12 Poseidon Merkle tree (`<= 4,096` tickets), executes a single atomic `Core.buyByBudget` on `finalize()`, enforces `minParticipants = 3` cancellation + `deadline` expiry cancellation + bounded-gas per-address refunds with WBNB fallback, and verifies Groth16 `zkClaim()` payouts.
- **`ClaimVerifier` & `Poseidon2`**: Generated BN254 Groth16 verifier (`GPL-3.0`) and circomlib-compatible 2-input Poseidon contract.

## Lifecycle Handoff to Four.meme & PancakeSwap V2

1. **Creation (`Core.createToken`)**: `ZeroXFourPresetValidator` rejects any same-transaction presale (`presaleQuote > 0`), and `ZeroXFourTradeModule` locks external `buy` / `buyByBudget` / `sell`.
2. **Private Fair-Launch Window**: Participants deposit a single fixed denomination (`0.01 / 0.05 / 0.10 / 0.50 / 1.00` BNB, 1 ticket per address) with an `A`-bound Poseidon commitment.
3. **Atomic Settlement (`Pool.finalize`)**:
   - If `N < 3`: Cancels without touching OpenFour Core; `Vault` remains locked and 100% of deposits are refunded per address (with WBNB fallback).
   - If `N >= 3`: Executes **1 atomic `Core.buyByBudget`** through official OpenFour Core.
     - **Partial fill**: `Vault` transitions to `Trading`; open market trading is immediately handed over to OpenFour's native bonding curve.
     - **Full sellout**: Official `BondingPcsV2` automatically graduates liquidity to PancakeSwap V2 in the **same `finalize` transaction** (`TradeExecuted` + `PhaseTransition` + `MigrateExecuted`).
4. **Private 0-BNB Claim (`Pool.zkClaim`)**: Any ticket holder generates a Groth16 proof in a browser Web Worker and claims their exact equal allocation `q` into a fresh 0-BNB address via a 0-fee sponsored relayer (or permissionless self-pay fallback).

## Official Review Pack Contents

For Four.meme / OpenFour engineering review, this repository delivers:
1. Full Solidity source, EIP-170 size checks, Foundry unit/invariant tests, and pinned BSC Testnet archive-fork tests (`packages/contracts`).
2. Deterministic Circom circuit, manifest hashes, verification key, and frozen vectors (`packages/circuits`).
3. Framework-agnostic TypeScript SDK (`@0xfour/sdk`) with dual-RPC 3-confirm failover and Web Worker prover (`packages/sdk`).
4. Theme-isolated, SSR-safe React embed widgets (`@0xfour/openfour-widget`) supporting Four.meme's `--of-*` black/neon-green design tokens (`packages/openfour-widget`).
5. Minimal 18-line standalone host integration example (`examples/four-meme-host-demo`).
