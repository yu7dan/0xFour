# Privacy Model, Threat Model & Honest Boundaries

> **Product Scope Notice:** This repository hosts the current **0xcat** BSC Mainnet product (Chain 56 — embedded trading identities, Four.meme Classic V2 / OpenFour / PancakeSwap V2 trading & launch, and experimental Hinkal Private Send for BNB) alongside the retained **0xFour V3** BSC Testnet legacy architecture and partner kit (`/#/legacy`). Both threat models are documented separately below so claims are never mixed across chains or products.

---

## Part A · 0xcat (BSC Mainnet, Chain 56)

**Positioning:** Participate in public Four.meme / OpenFour / PancakeSwap V2 meme markets from an isolated embedded BSC trading wallet, with optional private native-BNB funding and withdrawal paths via Hinkal Private Send. The optional launch-wallet flow uses a selected independent embedded wallet for issuance; it reduces direct funding linkage only and does not make issuance anonymous.

### A.1 What Reduces Linkage vs. What Stays Public

- **Optional funding separation (experimental, native BNB on Chain 56 only):**
  - Users can keep ordinary public funding/transfers separate from **Hinkal Private Send** (`隐私充值` from a distinct external BSC wallet into the selected embedded wallet, or `隐私提现` / `隐私转出` from the selected embedded wallet to a different BSC address).
  - Ordinary public transfers are never used as an automatic fallback if Hinkal is unavailable or fails verification.
  - Before any private order quote or deposit transaction, the browser verifies the Google Confidential Space RS256 attestation JWT against Google's JWK set, checks the pinned production enclave image digest (`sha256:a0d915f290b654c8de4ff5fe2b59db36082934254af68882464f8cb0143dd751`, reviewed against `Hinkal-API-Enclave@8f558ddb` / source `9d83069b`), verifies the attested P-256 signature over each authenticated response, and checks the nonce, native value, and pinned Hinkal pool address (`0x7cb60446d7635C68EDf1c568cac74A1f98c1Cfa4`).
  - Browser storage keeps only minimal per-account order references (`id`, `direction`, `time`, `stage`) under a `keccak256(account)`-derived key — never session signing material, signatures, amounts, transaction hashes, or sender-recipient pairs.
- **What stays public on BSC Mainnet:**
  - All token launches (Four.meme Classic V2 no-tax / TaxToken9, OpenFour Creator Incentives), swaps, ERC-20 approvals, ordinary BNB/BEP-20 transfers, and contract interactions are **fully public on BSC**.
  - TaxToken9 royalty recipient addresses, uploaded token logos, names, symbols, descriptions, and social links are public metadata.
  - All activity performed by a given embedded wallet can be linked together on-chain over time.

### A.2 Explicit Non-Goals (What 0xcat Does NOT Promise)

- **Not a shielded DEX or private orderbook:** Buying, selling, approving, and launching tokens do not hide trader address, token, amount, or timing on-chain.
- **Network visibility**. RPC endpoints, Privy, Hinkal, Four.meme, and the 0xcat BFF can observe IP addresses, request timing, origins, and user-agent metadata.
- **No cryptographic anonymity against login or funding providers:** Switching or hiding embedded wallets in the UI only organizes local display preferences — hiding does not destroy keys or unlink accounts at Privy. Hinkal processes both sender and recipient addresses to execute payouts; attestation checks do not verify the full software supply chain or guarantee payout timing.
- **No retroactive deletion of uploaded launch metadata:** If a user uploads a logo and requests Four.meme creation parameters (`签名并预览费用`) and later cancels before broadcasting, the uploaded assets and metadata have already been sent to Four.meme.
- **Not independently audited:** Engineering tests, fork checks, and mainnet spot checks are not a substitute for an independent third-party security audit.

### A.3 Observer × Visibility Matrix (0xcat Mainnet)

| Observer | Visible Information | Controls & Honest Boundaries |
| --- | --- | --- |
| **Public Chain Observer** | Token launches, swaps, approvals, ordinary transfers, Hinkal pool deposits/payouts, timestamps, amounts, TaxToken9 recipient addresses | Embedded wallets isolate trading activity from an external login wallet, and Hinkal removes the direct on-chain edge between funding and trading addresses. Timing, amounts, and post-funding behavior can still correlate addresses. |
| **Privy (Auth & Embedded Wallets)** | Login identity (email or external wallet), linked embedded HD wallets, wallet RPC/signing session metadata | External login wallets never silently become the 0xcat trading address. Private key export is explicit, per-wallet, and disabled in read-only preview builds. |
| **Hinkal (Private Send)** | Sender address, recipient address, BNB amount, order ID, session/order signatures | Browser checks attestation, pinned image digest, signed replies, nonce, value, and pool destination before deposit. Treat Hinkal availability, contracts, and payout execution as explicit trust dependencies. |
| **0xcat BFF & Four.meme** | Login signature, temporary Four.meme session token, logo, public metadata and template parameters at preparation | Credentials stay in memory. The BFF persists creator, request ID, call digest, BNB value, template family, public profile and scan position until expiry or confirmation. Confirmed launches retain this evidence and publish the token, creator, source, transaction, block, timestamp and public profile. No funding wallet, Hinkal order, signature or login identity enters the registry. Keep request bodies and authentication out of logs. |
| **BSC RPC** | Market snapshots, token/quote reads, wallet RPC calls, broadcast transactions, IP/timing | Markets are display-only. Quotes, venues, taxes, allowances, and simulations are verified through the wallet provider before submission. |
| **Shared Device / Local Browser** | Watchlists, quick-buy presets, wallet display names/hidden flags, opt-in local trade history (`<= 200` finished txs + pending + `<= 20` imported tokens), Hinkal order references, explicit tab-scoped `sessionStorage` issuance draft checkpoints | All browser storage is **unencrypted** and scoped to browser + origin. Trade history stays in the current tab by default unless explicitly opted in (`记住记录 → 开启本机保存`). Clearing ordinary history does not erase separate Hinkal order references. Draft checkpoints exclude signatures, nonces, and reviews. Do not enable persistent storage on shared devices. |

### A.4 Execution Safety & Interruption Recovery

- **Display and execution isolation**. Market board numbers are display-only. Signed-in trades re-read chain ID (`56`), active embedded account, venue (`Classic` / `OpenFour` / `PCS V2`), tax rate, quote, simulation, and gas via the wallet provider. Orders expire after `30s` (PCS V2 swaps also carry a `180s` block-timestamp deadline).
- **Exact approval, revocation & no silent replay:** A sell that needs approval submits an exact-amount approval (budgeting `250,000` gas for the subsequent swap before signing), then re-checks account, venue, allowance, tax, quote, and gas while preserving the original price floor and expiry. Reloading or closing the tab never auto-resumes a trade or repeats a payment. Users can inspect remaining allowance read-only (`核对剩余额度`) against the original approval transaction and revoke any lingering non-zero allowance (`撤销授权（归零）`, fail-closed `approve(spender, 0)` restricted to whitelisted venue spenders).
- **Public destinations.** Ordinary BNB and token transfers and public TaxToken9 royalties reject known protocol destinations. Publishing a link to a sibling wallet (including hidden wallets), an authorized injected wallet or the issuer as royalty recipient requires explicit consent. The app checks again before signing. A browser may expose only some addresses or none at all. Review every destination independently. Switching to Hinkal for a native BNB withdrawal only pre-fills the address.
- **Trading rules and price impact.** Classic buy and sell tax reads can fail independently. Unknown rates remain unknown. The OpenFour creator template label requires a matching preset and creation tags. Signed-in quotes compare the order with a smaller quote on the same route, side and block. Price impact of at least 10% or an unavailable reference requires confirmation on that exact quote. The 30-second lifetime includes preflight time.
- **Receipt-based accounting (fail-closed):** Pending hashes poll for 3 confirmations while connected. Taxed Classic fills and issuance first buys enter cost basis (`settledFill`) only when the market event and ERC-20 transfer quantity match the wallet's exact block-to-block BNB delta after removing gas; unsupported historical reads, unrelated cash flows, or mismatches leave cost explicitly marked unknown (`costMessage`) rather than guessing P&L.
- **Manual reconciliation.** Moving a single transaction to `待核对` suspends polling and releases its local lock. The original transaction may still execute. Resume to check its receipt without resending it. A replacement hash must identify the same sender and nonce with three block confirmations. If the original nonce cannot be recovered, the app cannot establish replacement. Replacement alone does not establish a successful trade. Public history can retain the nonce, replacement hash and actual network fee. CSV exports include the complete wallet address and public transaction links.
- **Interrupted launches & private orders:** Pending or unverified token launches recover on `#/issue` with explicit storage warnings and require manual confirmation (`我已核对，返回编辑`) before unlocking the form when no creation event matched. Hinkal orders display stage-specific non-duplication guidance (`paymentGuidance`) and require re-authenticating with the original paying wallet to query status after reload.

### A.5 Verification Status, Known Limitations & Prior Work (0xcat)

- **Verified on BSC Mainnet (real funds):**
  - Untaxed Four.meme Classic launch (`0XCATQA`, `0x2C9355b92C0e2d6B3C0E1EA6bFD7e5E5e0f34444`, zero presale, zero deploy fee): creation, buy (`0.002 BNB`), exact approval, full sale, zero remaining token balance & allowance, receipt recovery, and read-only allowance check (`核对剩余额度`).
  - OpenFour Creator Incentives launch (`0XCATOF`, `0x49E06485c2357076b7012966B114c9e9B9Ce784f`, `presetId = 1778027615724`, zero presale): creation (`TokenCreated` event match), buy (`0.001 BNB`), exact approval, full sale (`0.000980197888 BNB`), zero remaining token balance & allowance, realized P&L `−0.00001980198 BNB`.
  - Taxed Four.meme Classic launch (`0XCATTX`, `0x5d5a6cF653dD8109B7C7e759e34dA1060BbBfFff`, `TaxToken9` 2% buy / 3% sell, 50% royalty wallet / 50% holder dividend, zero presale): creation (`TokenCreate` event match), buy (`0.001 BNB`), exact approval, full sale (`0.000932038835 BNB`), zero remaining token balance & allowance, exact mainnet `settledFill` cost-basis reconciliation (`−0.00006796117 BNB`).
  - Hinkal Private Send on BSC Mainnet in **both directions**: one embedded-wallet outbound private payout (`0.001 BNB` received, with post-reload re-authenticated status query) and one external-wallet inbound private deposit (`0.001 BNB` exact receipt into the embedded wallet under reviewed enclave digest `sha256:a0d915f2…dd751`, with post-reload order persistence and zero addresses, amounts, or transaction hashes stored in `localStorage`). Order IDs, counterparty addresses, and deposit/payout transaction pairs are intentionally withheld.
- **Verified on isolated local BSC forks & automated suites:**
  - `21` unit/component/server test suites (`128` tests, covering trading, issuance, Hinkal attestation, privacy self-linkage guard, allowance revocation, CSV export, token analytics, sliding-window rate limiting, single-flight cache, telemetry, and security headers), TypeScript typecheck, full spot & read-only review builds.
  - `9` fork venue checks (Classic, OpenFour, PCS V2 × buy / approve / sell), `--browser-only --recovery` (zero-balance onboarding, slow-quote retry, wallet-scoped draft checkpoints, forced approval interruption + allowance check + manual sale, fixture Classic/OpenFour/missing launch recovery, fixture pending Hinkal recovery, 375px mobile & 1366px desktop zero-overflow checks), `--funds` (BNB & WBNB transfer checks), `--standard --roundtrip`, `--issue --roundtrip`, and `--hinkal` (live Hinkal quote/attestation + local fork deposit).
  - Live deployment read-only smoke probe (`check:spot`, 8 GET endpoints including `/api/spot/status`).
- **Still unverified on BSC Mainnet (explicitly disclosed):**
  - Non-zero presale first-buy launches, post-migration (graduated PancakeSwap V2) fee/dividend distribution for newly launched taxed Classic or OpenFour Creator Incentives tokens, and ordinary in-app outbound BEP-20 transfers across arbitrary third-party tokens.
  - Independent real-device mobile matrix (iOS Safari, Android Chrome, in-app wallet browsers), cold unassisted onboarding by a brand-new user, and an external third-party security audit.
- **Misuse risks & mitigations:**
  - *Duplicate spending on uncertain UI state*: Mitigated by disabling auto-retry/auto-resume across reloads, locking launch forms during pending/unverified states, and providing explicit read-only verification entry points (`BscScan`, `核对剩余额度`, Hinkal status re-query).
  - *Browsing/API abuse*: Mitigated by strict same-origin + JSON checks on issuance POSTs, per-IP sliding-window rate limiting (`rateLimit.ts`), bounded server concurrency (`5` issuance / `24` market), single-flight preview caching (`cache.ts`), hardened security response headers (`security.ts`), PII-free operational status telemetry (`/api/spot/status`), read-only preview mode (`REVIEW_ONLY=1` / `build:review` returning HTTP 405 on writes), and HMAC-signed icon proxy URLs.
  - *Shared-device leakage*: Mitigated by tab-only default trade history, explicit opt-in consent before writing to `localStorage`, and hashed storage keys.
- **Prior work vs. new work:**
  - *Reused ecosystem & prior work* includes Four.meme Classic V2 & TaxToken8/9 contracts/APIs, OpenFour Core/Registry/Tools & Creator Incentives preset, PancakeSwap V2 Router/Factory, Privy embedded/HD wallets, Hinkal Private Send & Confidential Space attestation, `viem`, `lightweight-charts`, Sakuga VFX, Aura Clash UI and the earlier `0xFour V3` testnet contracts/circuits/SDK retained under `/#/legacy`.
  - *New in 0xcat*: Unified BSC mainnet market/detail/quote app & standalone Node BFF (`apps/web/server/*` with single-flight caching, per-IP sliding-window rate limiting, security headers, and `/api/spot/status` telemetry), modular trading terminal (`TopBar`, `MarketBoard`, `TokenTerminal`, `PrivacyGuard`, `OrderPanel`, `Assets`, `IssueStudio`, `Toast`), multi-venue wallet-side quoting/simulation/exact-approval execution & allowance revocation (`orders.ts`, `classicQuote.ts`, `revoke.ts`, `tokenAnalytics.ts`), dual-engine Classic + OpenFour launch studio with strict calldata/template/event verification (`issue.ts`, `openIssue.ts`, `launchSettings.ts`, `issueDraft.ts`), receipt-based reconciled portfolio accounting & redacted CSV export (`portfolio.ts`, `history.ts`, `exportHistory.ts`), self-linkage privacy guard (`privacyGuard.ts`), attested browser-side Hinkal integration (`hinkal.ts`, `privateHistory.ts`), recovery UX, and isolated Anvil fork & release-check tooling.

---

## Part B · 0xFour V3 (Legacy Testnet & Partner Kit · `/#/legacy`)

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
