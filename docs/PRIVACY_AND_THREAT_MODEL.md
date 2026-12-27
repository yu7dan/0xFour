# Privacy Model, Threat Model & Honest Boundaries

## 1. What Stays Private vs. What Stays Public

0xFour V3 is a **Launch-Only Private Fair Launch** layer. We make only mathematically verifiable, on-chain auditable claims:

- **What stays private (cryptographically hidden on-chain)**:
  - Which eligible deposit ticket (`A`, leaf index, commitment `C_t`) is consumed by a given `zkClaim` payout to a fresh 0-BNB recipient address `B`.
  - The user's 32-byte `seed` (encoded as a one-time `0x4-v1-...` RecoveryCode) and derived BN254 secret scalar `s` — never stored in `localStorage`, cookies, analytics, error objects, or sent to any server.
- **What stays public (verifiable by anyone)**:
  - Launch configuration (name, symbol, icon, fixed ticket denomination `d`, budget cap, window schedule, 7-slot OpenFour bindings).
  - Deposit addresses `A`, ticket count `N`, total deposited `D`, and commitments `C_t`.
  - Settlement execution (`P`, `Q`, `T`, equal per-ticket allocation `q`, equal refund `r`, and dust `δb, δt < N`).
  - Claim recipient address `B`, nullifier, equal payout `q`, and relayer submitter address (without linking `B` to any specific `A`).

## 2. Explicit Non-Goals (What 0xFour Does NOT Promise)

- **Not a post-launch DEX or dark pool**: After `finalize()`, trading occurs on standard public OpenFour bonding curves and PancakeSwap V2 with no additional privacy guarantees.
- **No hidden demand or ticket count**: Participation count `N` and fixed ticket size `d` are public during the open window.
- **No network-layer or off-chain anonymity**: RPC providers, relayers, browsers, or wallet extensions can still observe IP addresses, request timing, or session fingerprints. The anonymity set size `k = N` is an **upper bound** on indistinguishable tickets — not a guarantee of distinct natural persons (a single actor using multiple wallets shrinks others' effective set).
- **Not "zero-MEV" or "unhosted"**: Deposits are custodied in the immutable `ZeroXFourLaunchPool` contract until settlement/refund; validators can observe public demand and trade immediately after `finalize()`.
- **No gasless post-claim selling**: Receiving tokens at fresh `B` is gasless via the 0-fee relayer, but moving or selling tokens from `B` later requires a small amount of BNB — **never fund `B` from your original deposit wallet `A`**.

## 3. Role × Stage Visibility Matrix

| Observer | Join Window `[start, end)` | Settlement (`finalize`) | Private Claim (`zkClaim`) & Refund | Post-Graduation (PCS V2) |
| --- | --- | --- | --- | --- |
| **Participant** | Knows own `A`, `d`, local RecoveryCode | Sees public `T / P / q / r` | Knows which deposit ticket belongs to their own claim | Standard DEX user |
| **Public Chain Observer** | Sees each `A`, `d`, `N`, `C_t` | Sees 1 `TradeExecuted` from `Pool`, `P`, `T`, graduation | Sees `B`, `q`, `nullifier`, submitter; refunds `r` to `A`; **cannot cryptographically link any claim recipient to a specific depositor** | Public DEX trades |
| **RPC Provider** | Public + IP/timing | Public | Public + IP correlation if querying `A` & `B` on same RPC (SDK downloads full leaf & `Claimed` sets locally, never single-ticket RPC queries) | Public |
| **Validators / MEV** | Sees demand; external `Core.buy` blocked by `ZeroXFourTradeModule` | Can trade immediately after `finalize` | Cannot hijack `B` or fee (`relayerPacked = 0` bound inside Groth16 proof) | Public |
| **Keeper / Relayer** | Public (`Keeper` reads public `A` for refunds) | Permissionless; no exclusive rights | Relayer sees IP/time, `B`, and proof — never `A` or RecoveryCode (can still correlate via IP/timing) | N/A |
| **Token Creator** | Sets rules; self-deposits reduce others' effective `k` | Public | Cannot extract `A` from proof | Public |

## 4. Cryptographic Protocol (`ZeroXFourClaimV1`)

- **Curve & Proof System**: BN254 Groth16 (`9,854` constraints, `pot14`, 0 compiler warnings, 7 ordered public inputs, 0 public outputs).
- **Domain Separation** (identical across Circom, Solidity, and TypeScript SDK):
  - `D_L = H(1000, 1, chainId, Pool, token, launchId)`
  - `C_t = H(1001, D_L, A, s)`
  - `leaf = H(1002, D_L, A, tier, C_t)`
  - `ticketNode = H(1003, level, left, right)` (Depth-12 incremental tree, capacity `4,096`)
  - `nullifier = H(2002, D_L, s, A)`
  - `bind = H(2003, D_L, nullifier, tier, recipient, relayerPacked)` (`relayerPacked == 0` in v1 sponsored mode)
- **Public Signals Order**: `[finalRoot, D_L, nullifier, tier, recipient, relayerPacked, bind]`.
- **Integrity Verification**: Before proving, the Web Worker checks SHA-256 of `claim-manifest.json`, `claim.wasm`, `claim_final.zkey`, and `claim_verification_key.json`, aborting with `assetMismatch` on any tampering, and locally verifies the proof against the VK before returning.

## 5. Recipient Hygiene Engine (`Red > Amber > Green`)

Every claim recipient `B` is evaluated at a fixed 3-confirmation block `#h` (and automatically re-checked right before broadcast):
- **Red (blocks default privacy relay)**: Invalid/zero/protocol contract address, `B` matches any depositor address in the launch, `B` was already used in a prior claim, or a direct native transfer between any launch depositor and `B` is observed in the checked range.
- **Amber (warning; requires explicit confirmation)**: Non-zero nonce, non-zero BNB balance (including stranger dust), contract code, ERC-20 balance/history, shared funding source, `k < 3` (`k = 1` explicitly warns "unique 1-to-1 match; no anonymity"), `< 600s` since settlement, session exposure, connected non-depositor fresh wallet (recommends disconnecting rather than false-positive Red), or degraded/incomplete RPC data.
- **Green**: Only shown when all required checks complete with zero Red/Amber flags and dual-RPC 3-confirmation consistency, with explicit disclosure of checked scope and post-claim gas funding hygiene.

### Provable sufficiency for a fresh recipient (no indexer required)

Scanning every native transfer in `[createBlock, h]` needs an archive trace
indexer, which the browser does not have. For the case that actually matters —
a genuinely fresh recipient — no scan is needed:

> If `B` is an EOA with `nonce == 0` **and** native balance `== 0` at the fixed
> confirmed block `h`, then `B` has never sent a transaction (nonce only
> increments on outgoing transactions) and holds no native value. Any native
> value that ever entered `B` — top-level or through an internal contract call
> — would still be visible in its balance unless it was later spent, which would
> have raised its nonce. Therefore **no native value transfer has ever entered or
> left `B`**, over the whole chain history, and no direct funding edge with any
> depositor can exist.

The SDK applies exactly this rule (`coverage` records
`native_value_transfers_provably_none(nonce=0,balance=0,full_history)`) and then
reports Green. Explicitly outside the argument, and disclosed in `coverage`:

- **zero-value transactions** — they move no funds, but they are still a
  transaction between two addresses;
- **ERC-20 transfers** — covered separately by the token/WBNB log scan;
- **internal call transfers from contracts into `B`** — covered, because they
  change `B`'s balance.

If `B` is *not* provably fresh (any prior nonce, any balance, contract code),
the engine falls back to the honest degraded path and reports Amber with the
uncovered sources listed. A host that has a real native-transfer scanner can
pass `scanNativeTransfers` to `createClient`, which is always preferred.

## 6. Known Limitations, Misuse Risks & Next Milestone

- **Known Limitations**:
  - Top-level native transfer scanning does not cover internal smart-contract call traces without an archive trace indexer (explicitly disclosed in `coverage`).
  - Testnet circuit artifacts use a deterministic single-contributor dev `.zkey` (explicitly marked `NOT-FOR-MAINNET`); mainnet deployment requires an audited multi-party ceremony and independent security audit.
  - Losing a RecoveryCode forfeits private claim of `q` tokens (while leaving per-address refunds to `A` intact).
- **Misuse Risks & Mitigations**:
  - *Sybil / small-set deanonymization*: Mitigated via `minParticipants = 3` automatic cancellation and fixed single-denomination tickets; cannot prevent a single actor from controlling multiple depositor wallets.
  - *Sponsored relayer griefing*: Mitigated via cheap format checks, in-memory sliding-window rate limits (`10/min/IP`, `60/min/launch`), and full proof/simulation pre-validation before persistence or nonce allocation.
- **Prior Work vs. New Work**:
  - *Reused prior work*: Official OpenFour `Core`, `Registry`, `FeeRouter`, `Tools`, `OpenFourToken`, `OpenFourVault`, `BondingCurve`, `BondingPcsV2`, `circomlib` Poseidon, `snarkjs` Groth16 verifier, OpenZeppelin `SafeERC20`/`ReentrancyGuard`/`ERC1967Proxy`.
  - *New in 0xFour V3*: `ZeroXFourLaunchPool`, `ZeroXFourBindingGuard`, `ZeroXFourTradeModule`, `ZeroXFourCustomDataModule`, `ZeroXFourPresetValidator`, `ZeroXFourClaimV1` circuit, browser-safe pure-BigInt `@0xfour/sdk` + Web Worker prover, `@0xfour/openfour-widget`, and durable cross-process `apps/keeper-relayer`.
- **Next Milestone (P1 — Deferred from P0 UI)**:
  - Anonymous Allowlist Launches (`allowlist.circom`), where invitees generate local 256-bit secrets `u = (hi128, lo128)` and submit only public registration leaves `L = H(3003, batchId, hi128, lo128)` so even the creator cannot link tickets to invitees. Deferred cleanly to keep P0 lean and verified with zero mock switches.
