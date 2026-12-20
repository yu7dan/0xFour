# 0xFour — Protocol Architecture & Threat Model

See the [internal review](PROTOCOL_REVIEW.md) for sequential pricing, fallback refunds, wallet recovery and residual risks.

> **Private Moves, Public Memes** — A privacy-first token launchpad built natively on Four.meme's **OpenFour Hub** on BNB Chain.

## Browser verification and demonstration boundaries

Before requesting a wallet transaction, the app checks the published metadata against the form, recomputes any membership root and reconstructs the creation arguments. It checks the launch authority and wrapped native asset at the same block and verifies the authorization for this chain and creator. The current preset permits zero creation fee and zero pre-buy. A successful launch requires a matching receipt and a single matching Core creation event. This depends on the configured deployment, wallet and RPC. Reading metadata back cannot guarantee its future availability or immutability.

After broadcast the app keeps the hash, request ID and expected public event fields in session storage scoped to the deployment and creator. Reconnecting the same account on the same tab lets the creator recheck a pending transaction after a reload. Only a matching chain receipt can complete recovery. Closing the tab or disabling browser storage can lose the reminder. Dismissing it does not cancel the transaction.

The order reminder stores no separate plaintext index. A locked browser can show a generic return prompt based on the presence of a vault. Once unlocked, tasks use the connected payer, stored commitment, amount and current chain state. The highlighted order ID stays in React state. Optional calendar exports disclose the application name and times to the chosen calendar, which may sync them to other devices. They cannot track a fork time jump or cancel an alert after settlement.

On settlement, the private history view matches the public token record against the saved order ID, commitment hash, deposit, payer and, for a reveal, recipient, minimum and spending limit. It checks receipts and router state before showing verified results. A stale index or unavailable RPC may delay this view. Refreshing a result only performs reads. Refund preflight checks the observed fee and simulates the call. The contract can apply a changed fee at inclusion. Actual returned amounts and BNB or WBNB are derived from emitted events.

The static launch exercise uses temporary browser state and a virtual 3 BNB balance. It models one order, sample membership, manual deadlines, a 0.5% curve fee and a 2% late fee, with no gas costs. Graduation pairs 200,000 reserved tokens with the simulated curve proceeds. Pool swaps use integer constant-product math with a 0.2% input fee for this test fixture. The swap updates both pool reserves and practice balances while keeping curve totals fixed. The local parity script checks commitment encoding, curve math and six V2 quotes against a seeded fork. It does not model other revealers competing for fills, generate a membership proof or create an actual pool. The OBSD proof verifier separately checks a captured sample.

## 1. Design Goals & Alignment with Four.meme / OpenFour

1. **Zero modification to `OpenFourCore` or custody vaults**:
   - Reuses `OpenFourToken` and `StandardVault`. The custom `ZeroXFourMigrateModule` sends PancakeSwap V2 LP tokens to `0xdead`.
   - OpenFour handles fees and native BNB wrapping. Third-party wallet and aggregator compatibility has not been certified.
2. **Native BNB UX**:
   - Retail users always commit, buy, and sell with **native BNB** (`msg.value`); `WBNB` (`core.wrappedNative()`) is strictly an internal ERC-20 `quoteAsset` convention inside `StandardVault`.
   - Fundraising (`raiseAmount`, e.g. `18 BNB`) accumulates in `StandardVault` and pairs with reserved liquidity tokens (20%) to seed PancakeSwap V2 LP burned to `0xdead`.
3. **Three cohesive privacy layers wired through OpenFour's native `bytes calldata proof` pipeline**:
   - **Sealed Commit-Reveal Launch** (anti-sniping + uniform deposit buckets + uniform fair price floor)
   - **Groth16 ZK Anonymous Allowlist** (off-chain membership proof + per-token `nullifierHash`, the deposit wallet is public)
   - **One-time accounts** (a browser-generated key controls a balance in the router)

---

## 2. System Architecture

```text
Browser Client (Local Privacy Layer)
 ├── Circom / snarkjs  ──► Groth16 Proof (merkleRoot, tokenAddress, nullifierHash, stealthRecipient)
 ├── Commitment Engine ──► keccak256(abi.encode(token, stealthRecipient, actualSpend, minTokensOut, salt))
 └── One-time key      ──► One-time stealthRecipient + ephemeralPubKey + viewTag

         │  Phase 1 (Commit): commitOrder{value: bucket}(token, commitHash)
         │  Phase 2 (Reveal): revealAndBuy(commitId, stealthRecipient, actualSpend, minTokensOut, salt, zkProof, ...)
         │  Phase 3 (Open):   OpenFourCore.buy / sell  OR  ZeroXFourRouter.stealthBuy
         ▼
ZeroXFourRouter.sol (Peripheral Privacy Router)
 ├── Escrows standardized BNB buckets (0.01 / 0.05 / 0.1 / 0.5 / 1.0 / 2.0 BNB) during Commit Window
 ├── Verifies commitment preimage & forwards native `bytes proof` to OpenFourCore.buyByBudget()
 ├── Transfers ordinary purchases to the committer or credits the one-time router balance
 ├── Refunds unused funds (native or wrapped) and applies the current timeout fee to expired orders
 ├── Supports optional post-launch stealth buys during Open Curve
 └── Accepts EIP-712 signed exits. The relayer submits a raw withdrawal,
     a curve sale, or a PancakeSwap V2 sale after graduation.

         │  OpenFourCore.buyByBudget(..., bytes calldata proof)
         ▼
OpenFourCore.sol (Official Unmodified Protocol)
 ├── Slot 0 · Token:      OpenFourToken              [REUSED OFFICIAL]
 ├── Slot 1 · Vault:      StandardVault              [REUSED OFFICIAL]
 ├── Slot 2 · Curve:      ZeroXFourHybridCurveModule [CUSTOM — View-only]
 ├── Slot 3 · Trade:      ZeroXFourTradeModule       [CUSTOM — View-only]
 ├── Slot 4 · Migrate:    ZeroXFourMigrateModule    [CUSTOM — PCS V2]
 ├── Slot 5 · CustomData: ZeroXFourCustomDataModule  [CUSTOM — onlyCore hooks]
 └── Validator:           ZeroXFourPresetValidator   [CUSTOM — Create-time invariants]
```

---

## 3. Core Mechanism Specifications

### 3.1 Hybrid Curve (`ZeroXFourHybridCurveModule`)
Reveals execute individually in block order. The first tranche has a fixed price. Orders that cross or follow its boundary face a rising price. Each participant specifies a minimum output.
- Let `saleAmount` be total tokens sold on the internal market (e.g. `800M`), `sealedSupplyCap` be the fair-launch allocation (e.g. `40%` of `saleAmount`), and `raiseAmount` be total quote target (e.g. `18 BNB`).
- **Segment 1 — Uniform Fair Floor (`sold ∈ [0, sealedSupplyCap]`)**:
  - Constant unit price `fairPrice` (strictly `< raiseAmount * 1e18 / saleAmount`).
  - Every participant revealing within `sealedSupplyCap` fills at the exact same price regardless of block ordering inside the Reveal Window.
- **Segment 2 — Smooth Linear-Slope Bonding Curve (`sold ∈ [sealedSupplyCap, saleAmount]`)**:
  - Starts smoothly at `P(sealedSupplyCap) = fairPrice` (zero price cliff) and rises linearly to `endPrice = (2 * bondQuoteTarget * 1e18 / bondSupply) - fairPrice`.
  - Forward quotes integrate the price schedule with integer rounding. For budget orders, `evaluateReverse` uses a bounded binary search of up to 96 iterations.
  - The vault reports sold out with at most one whole token (1e18 units) unsold. Migration checks router availability and both liquidity balances, burns the residual sale amount, seeds the V2 pool with the reserved tokens and quote, sends LP tokens to the dead address and records the migrated pool.

### 3.2 Trade Policy & Anti-Snipe Gate (`ZeroXFourTradeModule`)
Implements `IOpenFourTradeModule` (strictly `view`, returns `allowed = false` with ABI-encoded custom errors):
- **Phase 1 (`timestamp < commitEnd`)**: Rejects all buys and sells with `SealedWindowActive(commitEnd)`.
- **Phase 2 (`commitEnd <= timestamp < revealEnd`)**:
  - Rejects sells with `SellLockedDuringReveal(revealEnd)`.
  - Requires `ctx.trader == authorizedRouter` (prevents bypassing Commit-Reveal with direct plaintext buys).
  - Decodes `RevealProof` from `ctx.proof`: verifies `commitId` has not been used in `CustomData`, verifies Groth16 proof if `zkMerkleRoot != 0`, enforces per-nullifier (ZK mode) or per-committer (public sealed mode) hard cap `maxPerParticipant`.
- **Phase 3 (`timestamp >= revealEnd`)**: Open market — permits both direct `OpenFourCore` buys/sells and `ZeroXFourRouter.stealthBuy` with optional per-trade bounds.

### 3.3 Stateful Audit & Nullifier Hook (`ZeroXFourCustomDataModule`)
Implements `IOpenFourCustomDataModule` (`afterHook` & `onMigrate` restricted to `onlyFourCore`):
- Stores per-token immutable privacy config: `commitEnd`, `revealEnd`, `zkMerkleRoot`, `maxPerParticipant`, `authorizedRouter`, `zkVerifier`.
- On every Reveal fill (`afterHook`): marks `usedCommitments[commitId] = true`, marks `usedNullifiers[nullifierHash] = true`, increments `purchasedByNullifier[nullifierHash]` / `purchasedByCommitter[committer]`, and increments `totalSealedSold` & `revealCount`.
- On graduation (`onMigrate`): records immutable graduation snapshot (`migratedAt`, `migrationTotalRaised`, `migrationRemainingForSale`).

### 3.4 Groth16 ZK Eligibility Circuit (`circuits/eligibility.circom`)
- **Tree**: Depth-12 Poseidon Merkle Tree (up to 4,096 eligible identities).
- **Private Inputs**: `identitySecret`, `pathElements[12]`, `pathIndices[12]`.
- **Public Signals (4)**:
  1. `merkleRoot` — verified against `CustomData.zkMerkleRoot`
  2. `tokenAddress` — `uint160(token)`, prevents cross-token proof replay
  3. `nullifierHash` — `Poseidon(identitySecret, tokenAddress)`, groups reveals by identity within this launch for a cumulative cap. Multiple fills are permitted within the cap. These fills are linkable
  4. `recipientBinding` — `uint160(stealthRecipient)`, binds this proof to the specified recipient
- The browser generates proofs locally with `snarkjs`. The verifier runs on the local fork.

---

### 3.5 Order recovery and disclosure

Before accepting a new allowlisted deposit the browser reconstructs the depth-12 branch and compares its root with the launch configuration supplied by the local indexer. The local receipt saves the private inputs including the identity secret. The encrypted backup carries the same data. Treat each backup as sensitive even after a reveal. Replacing the active identity does not erase the earlier secret from saved orders. Recovered paths are checked on import and checked against the project root before proving. An older receipt without a saved branch still requires the original identity and the public snapshot. Generating the proof requires the demo proving files.

The browser sends the proof and reveal parameters to the relayer or submits directly. Only a matching router commitment with status Revealed counts as success. The client checks token, committer, commitment hash and deposit size. A missing reply never triggers automatic resubmission. A manual retry can race a late transaction and incur gas. The public download is built separately from one project's indexed deposit and matching reveal or refund events. It omits local receipt data.

### 3.6 Browser vault

The device record is a single authenticated ciphertext for the origin. Its key is derived using PBKDF2 with SHA-256, 600,000 iterations and a 16-byte random salt. AES-256-GCM uses a fresh 12-byte IV per save and a versioned domain distinct from the downloadable backup. The non-exportable session key is held in memory only. The vault password and backup password are independent. No password or session key is sent to the backend.

The client stages a receipt and its one-time signing key together before broadcasting a sealed order. The wallet hash is recorded in the encrypted draft as soon as it is available. An explicit wallet refusal is kept as a local history entry. An interrupted reply leaves a recoverable draft and requires review before another deposit. The client never retries a deposit automatically. Mutations are serialized in the tab, use Web Locks where available and re-check the stored revision before writing. Without Web Locks the revision check alone cannot guarantee exclusion of simultaneous cross-tab writes. A storage change in another tab locks the session. Legacy migration checks the stored ciphertext by decrypting it before removing matching old records. A conflicting legacy copy blocks unlock to avoid silent replacement.

The client first checks the stored deposit hash with the deployment RPC. If the hash is missing or has no receipt after a wallet speed-up, the client compares commitment hashes locally against the project index. A candidate must match a successful router receipt, payer, token, commitment and bucket. The client checks the resulting order against router storage before promoting the draft. A reverted call is only classified as such after checking the original transaction, value and calldata. Recovery depends on the RPC and, for a lost or replaced hash, index availability.

Closing the wallet picker invalidates the pending connection. Account and network changes and disconnects invalidate the previous session and lock the vault. The injected signer checks the selected address and network before requesting each signature or transaction. An old signature cannot authorize a later step after a session change. Network changes are initiated from the wallet controls.

Locking drops application references to the decrypted snapshot and key. It cannot cancel an already broadcast transaction, guarantee erasure of all memory copies or defend an unlocked session against a compromised page, extension or device. Legacy plaintext copies may persist outside the application's current storage. The vault contains all wallets on this origin. Wallet filtering in the interface is not isolation between people sharing the same browser password.

File verification decrypts a user-selected backup in memory and checks its scope and contents against the active wallet. It compares commitments, deposit evidence, one-time keys, identity and saved membership paths. The report contains counts and match flags only. Verification does not write to the vault or check chain state. Restore has a separate preview and confirmation.

### 3.7 Swap review and receipts

A review captures a quote, amount, direction and minimum output. New block estimates never lower that reviewed minimum. An estimate below the minimum or a quote age of 60 seconds requires a new review. The age check runs again before requesting the swap after an approval. It cannot revoke a request already sent to a wallet. V2 also has an on-chain deadline. The curve order carries the minimum output.

The UI matches the sender, contract, hash, direction and token transfer with a successful receipt. Curve trades must also match the preset, wrapped quote asset, fee arithmetic and any one-time credit event. V2 checks the pair swap, asset ordering, and the router's wrapped-native deposit or withdrawal. The receipt lists network cost for this swap only. A separate approval may cost gas. The result view is session-local. When it is interrupted, reconcile with wallet history before resubmission.

## 4. Execution costs and verification

OpenFour fees apply. The trade module can charge an additional configured buy or sell fee up to 10% per side. Unrevealed commitments can be refunded after expiry, subject to the router timeout penalty (2% by default). A signed relayed sale can pay a relayer up to 2% of gross BNB proceeds. The minimum output check is applied **before** deducting that fee. A raw token withdrawal bypasses the sale.

The in-memory Hardhat suite uses mocks for boundary conditions. The launcher separately runs the lifecycle against OpenFour and PancakeSwap V2 on a local BSC testnet fork. Neither run is evidence of a public deployment or an independent audit. Groth16 setup is local and intended only for demonstration.

## 5. Threat Model & Privacy Boundaries

| Threat / Vector | Mitigation in 0xFour | Residual Limitation / Next Milestone |
| --- | --- | --- |
| **Early buying** | The trade module blocks open buying before the reveal deadline. Only the authorized router can execute valid reveals during the reveal window. | Reveal order can affect fills when the fixed tranche runs out. |
| **Bid-size leakage during Commit** | Standardized deposit buckets (`0.01 / 0.05 / 0.1 / 0.5 / 1.0 / 2.0 BNB`) hide exact target spend inside commitment hash; excess refunded on Reveal. | Exact executed spend becomes visible on Reveal via `OpenFourCore.TradeExecuted` (required for global curve auditability). |
| **Allowlist privacy** | A proof establishes membership while keeping the identity secret in the browser. The circuit uses a per-token nullifier. | The deposit wallet, tier, time and subsequent reveal are public. Funding and payout activity can link addresses. |
| **Proof front-running in Reveal mempool** | `recipientBinding = uint160(stealthRecipient)` is constrained inside the Groth16 circuit and checked on-chain against the Reveal recipient. | The reveal transaction and recipient are visible to observers. |
| **One-time account tracking** | A fresh signing key can authorize a relayed exit from the router. | The one-time address is public. The browser generates independent keys, so a scan of announcements cannot recover the signing key. The browser vault and downloaded backup are encrypted separately. Pre-upgrade entries remain plaintext until migration. Loss of both the local state and backup makes the keys unrecoverable. |
| **Empty-commit griefing (slot squatting)** | Expired unrevealed commitments can be refunded after `revealEnd` with a `2%` (200 bps) timeout fee sent to treasury. | The router owner can update this fee up to 10%. The applicable rate may change before a refund. |
| **Multiple identities** | The module applies caps by committer or nullifier. | One person can control several eligible identities. The exported disclosure JSON is a user-provided record and requires independent verification. |

## 6. Market reads and the local relay

Each response pins contract reads and log ranges to a single block. Event streams are scoped by address, topics and starting block within one verified deployment. Launch discovery reads up to three 10,000-block pages at once. Its separate cache keeps the deployment-wide cursor available during heavy token detail traffic. Denser event streams default to serial 1,000-block pages. Set `LOG_BLOCK_SPAN` to an integer from 1 through 10,000 to override both page sizes. A newer head for the same filter waits for the current scan before checking whether it can reuse the results. Concurrent reads of the same stream at the same head share work. The previous head must still be an ancestor to extend a stream. A replacement or rewind causes a rescan. Failed scans do not advance their cursor. The API reports unavailable data on RPC errors instead of returning a fabricated empty history.

The cache holds up to 256 streams in memory. A restart or eviction triggers a fresh scan. Each stream can still grow with its event count. This design depends on the RPC returning complete pages and retaining the requested history.

One relay queue serializes both reveals and exits through confirmation. Identical pending calldata shares one job. The queue accepts 16 distinct jobs including the active job, then returns HTTP 429. Each job checks the configured chain and simulates the call before sending. Losing a client connection does not cancel a queued transaction. Before broadcast, the relay reserves the signed transaction hash and nonce on disk. The confirmation wait times out after 18 seconds. Ambiguous submissions block new broadcasts until the receipt, canonical block, sender, target and account nonce reconcile. A dropped transaction can require manual intervention. The relay requires a single process, a dedicated signer and durable local storage with hard-link support. One confirmation is still subject to reorganization.

The browser offers direct submission for reveals and one-time exits. For a direct exit it signs the same EIP-712 order with a zero relay fee, then uses the connected wallet for gas. The wallet becomes visibly associated with the one-time address. An earlier signature can still execute until it expires or its nonce is consumed.

## 7. Inspect a membership proof

For revealed allowlist orders, the browser checks the router transaction, rebuilds the commitment and verifies the proof against the deployment verifier at the checked block. This relies on the configured RPC and covers direct calls to the router. A wrapped call may be unverifiable here.

The [standalone experiment](https://yu7dan.github.io/0xFour/proof/) runs Groth16 verification in a worker against a sample key and four public inputs. The displayed fork transaction hash provides context only. The offline check also flips each input separately. Neither check independently authenticates the sample key or proves chain finality. Maintainers can regenerate the sample using `node scripts/check-public-proof.cjs --export` on a seeded local fork with matching setup files. The command overwrites the tracked sample only after verification.

### Build the read-only market

The [explorer](https://yu7dan.github.io/0xFour/markets/) reuses the market table, price chart and budget calculation. Its static build has no transaction path. Watchlist changes last for one page session. The displayed clock, trade history and prices belong to a single sampled fork block. The buyer/public toggle simulates visibility, so use a fictional budget.

Run `node scripts/build-markets.cjs` after setup to rebuild the assets from the tracked snapshot. To replace the snapshot, start a fresh local fork, let seeding finish and leave it idle. Run `node scripts/check-public-proof.cjs --export` followed by `node scripts/export-markets.cjs --export`, then rebuild. The exporter selects public fields, checks seeded creators and market phases, verifies the OBSD token and transaction against the proof sample and rejects a changing chain head. Review the two files together before publishing. Only use the disposable sample markets. Check the production app with `node scripts/check-web.cjs` so the running Next server keeps its original assets.
