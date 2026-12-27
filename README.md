# 0xFour — Launch-Only Private Fair Launch for Four.meme & BNB Chain

**0xFour V3** is an OpenFour-native **Launch-Only Private Fair Launch** layer on BNB Smart Chain built for the **BNB Privacy Hackathon — Four.meme Track ("Private Moves, Public Memes")**.

During a token's fair-launch window, 0xFour locks direct pre-launch buying/selling on OpenFour, accepts single fixed-denomination tickets (1 ticket per address, minimum 3 participants), executes **one atomic equal-price batch buy** through official OpenFour Core at close (handing off immediately to OpenFour's public bonding curve or auto-graduating to PancakeSwap V2), and lets participants claim their exact equal token allocation into a **fresh 0-BNB address** via a browser-generated **Groth16 zero-knowledge proof** and a **0-fee sponsored relayer**.

> **Testnet Provenance Notice:** BSC Testnet demonstrations deploy isolated developer-owned OpenFour proxy contracts that reuse pinned official BSC Testnet OpenFour implementations. 0xFour V3 is a hackathon prototype and official integration pack — **not** an official Four.meme mainnet listing or approved production preset.

---

## Key Capabilities

- **Anti-Snipe Lock & Zero-Variance Pricing**: `ZeroXFourTradeModule` rejects external `buy` / `buyByBudget` / `sell` and same-tx `presaleQuote > 0` until settlement. All eligible tickets receive the exact same unit price (`0 wei` variance) and automatic per-address refunds (with WBNB fallback for BNB-rejecting contracts).
- **Minimum Anonymity Set Fuse (`N < 3`)**: Launches closing with fewer than 3 tickets automatically cancel without touching OpenFour Core, returning 100% of deposits.
- **Unlinked 0-BNB Private Claims**: Local CSPRNG `0x4-v1-...` RecoveryCode + Depth-12 Poseidon Merkle tree + browser Web Worker Groth16 proving (`ZeroXFourClaimV1`, `9,854` constraints, SHA-256 verified artifacts) + 0-fee sponsored relayer with permissionless self-pay fallback.
- **Recipient Hygiene Engine (`Red > Amber > Green`)**: Evaluates target fresh address `B` at a dual-RPC 3-confirmation block `#h` (and re-checks right before broadcast), blocking obvious linkability while honestly disclosing network-layer boundaries.
- **Browser-Recomputed Rule Verification (`/verify`)**: A dedicated verification view re-derives the ticket tree root from public `Joined` events, checks that settlement executed exactly one atomic batch buy, verifies 0-wei fund/token conservation, and confirms equal per-ticket allocation — all in the browser, with no server input and never a depositor-to-recipient pairing table.
- **Dual-Form Delivery (Zero Duplication)**:
  - **Form A (Official OpenFour Integration Pack)**: OpenFour Preset `9004001` (`packages/contracts`), framework-agnostic TypeScript SDK (`@0xfour/sdk`), SSR-safe theme-isolated React widgets (`@0xfour/openfour-widget` with Four.meme `--of-*` black/neon-green theme), and an 18-line standalone host demo (`examples/four-meme-host-demo`).
  - **Form B (Consumer Web App & Durable Relayer)**: 4+1 route web application (`apps/web`) and cross-process SQLite-backed Keeper + Sponsored Relayer + isolated Creation Signer (`apps/keeper-relayer`).

---

## Repository Structure

```text
packages/
  circuits/               # ZeroXFourClaimV1 (Circom 2.1.6, Depth-12 Poseidon, vectors & manifest)
  contracts/              # Production LaunchPool, BindingGuard, OpenFour Trade/CustomData/Validator
  sdk/                    # @0xfour/sdk (17-method frozen API, dual-RPC 3-confirm, Web Worker prover)
  openfour-widget/        # @0xfour/openfour-widget (SSR-safe, scoped .of-widget-root CSS, 4 themes)
                          #   + `@0xfour/openfour-widget/copy` (framework-agnostic consumer copy for SDK machine codes)
apps/
  web/                    # Consumer web app: /, /create, /my, /launch/:token, /verify/:token (hash-routed)
  keeper-relayer/         # Isolated Keeper, Sponsored 0-fee Relayer & Creation Signer (node:sqlite)
examples/
  four-meme-host-demo/    # 18-line standalone Four.meme host integration demo
docs/
  QUICKSTART.md           # 5-minute local setup, tests, and startup guide
  DEPLOYMENT.md           # Funding prerequisites, backend + frontend deployment, live verification runbook
  OPENFOUR_INTEGRATION.md # 7-slot OpenFour composition & official review pack index
  PRIVACY_AND_THREAT_MODEL.md # Verifiable promises, non-goals, visibility matrix & threat model
  SDK_AND_WIDGET.md       # @0xfour/sdk & @0xfour/openfour-widget developer guide
  acceptance/testnet-report.md # Deterministically generated redacted BSC Testnet verification report
```

---

## Quick Verification

```bash
pnpm install
pnpm --filter @0xfour/circuits build && pnpm --filter @0xfour/circuits test
pnpm --filter @0xfour/contracts build && pnpm --filter @0xfour/contracts test
pnpm --filter @0xfour/sdk test && pnpm --filter @0xfour/openfour-widget test
pnpm --filter @0xfour/keeper-relayer test && pnpm --filter @0xfour/web test
pnpm run verify:gate0

# 40-combination browser matrix (5 routes x 2 viewports x 2 themes x 2 locales)
QA_BASE_URL=http://127.0.0.1:3000 node scripts/qa-viewports.mjs
```

See [docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md) for deployment and the funding prerequisites of the keeper/relayer roles, [docs/QUICKSTART.md](./docs/QUICKSTART.md) for full run instructions, [docs/PRIVACY_AND_THREAT_MODEL.md](./docs/PRIVACY_AND_THREAT_MODEL.md) for security and privacy boundaries, and [docs/acceptance/testnet-report.md](./docs/acceptance/testnet-report.md) for reproducible BSC Testnet verification results.

---

## License & Attribution

- Application, SDK, Widget, Contracts, and Circuits: **MIT License** ([LICENSE](./LICENSE)).
- Generated Groth16 Solidity verifier (`packages/contracts/src/verifiers/ClaimVerifier.sol`): **GPL-3.0** (preserving original `snarkjs` license header).
- Reuses official OpenFour interfaces/modules (`Four.meme / OpenFour`), `circomlib`, `snarkjs`, and OpenZeppelin Contracts v5.
