# 0xcat

0xcat opens on a live BSC mainnet market. Search by address, follow a token, inspect trades and request a quote without connecting a wallet. The trading panel supports BNB pairs on Four.meme Classic V2, OpenFour and graduated PancakeSwap V2 pools.

**Mainnet warning.** Clicking Buy or Sell in the full app can spend real funds immediately. Both login methods trade from the selected embedded wallet. A sell can submit an exact approval followed by a swap. Untaxed Classic, taxed Classic (`TaxToken9`, 2% buy / 3% sell) and OpenFour Creator Incentives launches have each been verified on BSC mainnet through creation, purchase, exact approval and full sale on the bonding curve. Post-migration PancakeSwap V2 fee distribution and swaps for newly launched tokens remain unverified on mainnet (PCS V2 swaps are verified on local BSC forks). Hinkal BNB transfers are experimental. One outbound payout and one external-wallet inbound deposit (each `0.001 BNB`) have been verified on BSC mainnet with post-reload status checks. All swaps and approvals on these venues are public.

## Read-only local preview

After installing dependencies and setting the public Privy app ID for login, run the following commands with Node 24.

```sh
pnpm --filter @0xfour/web build:review
pnpm --filter @0xfour/web preview:review
```

Open [the preview](http://127.0.0.1:3101/). This build reads live BSC data and supports quotes, issuance drafts and wallet management. Login and wallet creation are real. Do not deposit funds. Order submission, transfers, issuance, key export and legacy routes are disabled. The preview API rejects writes. Use the paired preview server so requests never fall through to the full issuance API.

### Protected Vercel preview

The review build serves static assets and a Node function for market data. No always-on server, keeper, database or transaction key is required for this preview. The issuance draft reads the public Four.meme config directly from the browser, without cookies, a referrer, a wallet address or draft data. Four.meme can see the browser's IP and origin.

Use the existing isolated `0xcat-stage-a` Vercel project with Vercel Authentication enabled. Its production slot contains only a 404 page. The preview deploy uses the CLI, independently of pushes to GitHub. Set `VITE_PRIVY_APP_ID` locally at build time. Keep a random 32-byte `CAT_ICON_SIGNING_KEY` in the project's sensitive Preview environment. This server-side value lets different function instances verify the same DEX icon URL. Never prefix it with `VITE_`.

```sh
stage=$(mktemp -d)
vercel link --cwd "$stage" --project 0xcat-stage-a --yes
pnpm --filter @0xfour/web build:review "$stage"
vercel deploy --cwd "$stage" --prebuilt --environment preview --yes
```

Check that the deployment is a protected Preview. Anonymous requests to both `/` and `/api/spot/markets` should require Vercel authentication. With access, verify market rows, icons, a live quote, the issuance draft and both Privy login options. POST requests to `/api/spot/issue/nonce` and `/api/spot/issue/prepare` must return 405. Browser preferences are scoped to the deployment origin.

**Release limitation.** The upstream public config returned HTTP 403 to the Vercel function during testing. The browser read succeeded. Issuance was verified separately on Railway in Southeast Asia. Keep writes disabled on this preview.

## Run the full app locally

Use Node 24 and the pnpm version pinned in this workspace.

```sh
pnpm install --frozen-lockfile
pnpm --filter @0xfour/sdk build
pnpm --filter @0xfour/openfour-widget build
pnpm --filter @0xfour/web exec vite --host 127.0.0.1 --port 3100
```

- Open [the market](http://127.0.0.1:3100/). The Vite dev and preview servers include the `/api/spot/` handler. No testnet signer or keeper is needed. For a separate static host, run `pnpm --filter @0xfour/web market` behind a reverse proxy and forward `/api/spot/` to `127.0.0.1:8790` before the SPA fallback. A static bundle alone does not serve quotes. Preserve the original Host and Origin through the HTTPS reverse proxy. Limit request sizes and rates. Keep request bodies, auth headers and query strings out of logs.
- The live board samples the most recent 6,000 blocks through head minus three, with up to 160 verified Classic V2 and OpenFour candidates. Rankings stay in place until you refresh them. Prices and the trade feed update independently. Search also checks up to 1,000 previously observed listings, with the last observation time shown separately.
- Four metadata is used for issuer-provided Logo, description and links after a token is verified on-chain. The default market does not mix public ranking/search candidates into the primary board. Chain events remain the source of truth for venue, trades, progress and quotes.
- The board counts curve trades. Detail switches to the funded PCS V2 WBNB pair after graduation. The two histories stay separate. Candles use observed trades only. Load older trades in the chart or trade list, up to 192,000 blocks behind the current tip where RPC history is available. Quiet markets can have empty intervals. A degraded or delayed snapshot is for display only. Quotes are fetched separately.
- The 24h tab adds [DEX Screener](https://docs.dexscreener.com/api/reference) observations for matching BSC/WBNB pairs. It batches up to 30 addresses at a time and checks two discovery queries (4444 and ffff) against the on-chain manager and PCS V2 factory. This is sampled coverage. The server reuses a batch for 30 seconds. Missing metrics display a dash. Display prices never enter order construction. See the [API terms](https://docs.dexscreener.com/api/api-terms-and-conditions) before deploying.
- [Issue a token](http://127.0.0.1:3100/#/issue) with a local logo, name, symbol, description and optional links or first buy. The [official creation guide](https://github.com/four-meme-community/fourmeme-docs/blob/main/docs/create-guide.md) defines the login, upload and signing flow. The service sees the login signature and temporarily handles the Four.meme session token. The public BNB plan is checked again before submission. Classic BNB launches support no project tax or [TaxToken9](https://github.com/four-meme-community/fourmeme-docs/blob/main/docs/tax-guide.md) with separate buy/sell rates, royalty allocation, holder threshold and an independent anti-sniper setting. Platform fees still apply in either mode. Only reviewed BNB layouts with zero deployment fee are accepted. The issuer checks the complete template against the selected settings. Other template versions fail closed. The live form exposes 1–10% tax inputs, while the public create guide lists a narrower set of rates for older templates. The upstream service can reject unsupported combinations. Social links are off-chain metadata. Gas and any first buy cost real BNB. The app tracks the transaction in the wallet tab, then links to the token after a matching manager event. Drafts survive in-app navigation. `暂存草稿` explicitly saves the form and image in this tab's unencrypted session storage under the guest or current wallet. `恢复草稿` replaces the current form, reloads the official terms and requires a fresh signature. `删除暂存` removes the saved copy. Signed payloads and reviews are never included in a draft.
- In the same form, OpenFour uses the published BNB **Creator Incentives** template. The server checks its live schema, module tags and creation status, and the browser checks the returned name, supply, presale budget, fees and module data before simulating on OpenFour Core. The template applies creator and protocol fees to pool trades after migration. A matching `TokenCreated` receipt leads to the token's trade page. See the [OpenFour integration guide](https://github.com/four-meme-community/openfour-docs/blob/main/docs/integration-guide.md#6-creating-tokens).
- Reproduce issuance on an isolated Anvil fork with Foundry on PATH using `pnpm --filter @0xfour/web test:spot:fork --standard` (no tax, anti-sniper on) and `pnpm --filter @0xfour/web test:spot:fork --issue` (2% tax, anti-sniper off). These replay two public historical transactions. Add `--roundtrip` to either command to have a separate fork-only wallet buy the new token, approve an exact sale, sell it and transfer native BNB. No upstream signing or mainnet broadcast is involved.
- Optionally set `BSC_MARKET_RPC` in the server process environment. Public BSC endpoints are fallbacks. The server and upstream RPCs can observe market and quote requests. Watchlists stay in browser storage.
- To enable embedded wallets with email or external wallet login, set the **public** `VITE_PRIVY_APP_ID` in `apps/web/.env.local` before startup or build. Enable email and external EVM wallet sign-in, wallet signup and automatic EVM wallet creation for all users. Configure the intended app origin in Privy. The single header login offers email or wallet authentication. Both use the selected embedded account for trades. An external address can authenticate or fund the account, but it never becomes the 0xcat trading wallet. An existing session may resume on this browser. A disconnected or hidden account needs a new selection. Only the public app ID belongs in the browser. [Privy HD wallets](https://docs.privy.io/recipes/hd-wallets) share a login. Display names, wallet selection and hiding are browser preferences. Hiding does not destroy a key. Export each address separately. Neither distinct addresses nor local preferences make public transfers private.
- Existing 0xFour testnet links still work under [the legacy interface](http://127.0.0.1:3100/#/legacy) with the original service and circuits configured. The documentation and test reports below refer to that earlier testnet product.

---

## Checking a full deployment

Run `pnpm --filter @0xfour/web check:spot https://0xfour-production.up.railway.app` after the hosting dashboard shows the expected commit as active. Replace the origin for a different full deployment. An optional second argument selects another supported BSC token. The check uses only public GET requests. It checks server health, operational dependency status (`/api/spot/status`), freshness of the market and DEX samples, Classic and OpenFour configurations, token details and a sample buy quote. A failed probe retries once and sets a nonzero exit status if it still fails. No login, signature or transaction is requested.

If a check fails after a release, compare the failing dependency against the previous release before restoring a known working deployment. Keep the same hostname and allowed origins so users can recover local records. Check a wallet session and the seven reads again after rollback. Never replay a user's transaction to test recovery. See [docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md) for the full 0xcat deployment runbook and [docs/PRIVACY_AND_THREAT_MODEL.md](./docs/PRIVACY_AND_THREAT_MODEL.md) for the 0xcat mainnet privacy and threat model.

### Serving the login flow

Use a distinct explicit port for each concurrent Vite dev server. Their dependency caches are isolated by port. In production, serve `dist/` with revalidation for `index.html` and keep prior hashed assets available during rollouts. Privy loads the OTP screen after sending the email. A successful send alone does not verify login. Check code entry, the authenticated account, wallet readiness and refresh recovery on the intended deployment origin.

## Wallet and transfers

Choose 登录 in the header to verify an email or external wallet through Privy. Fund the selected embedded address before trading or issuing. The issuance page lets a user select another embedded wallet as the public creator address; optional Hinkal private funding can reduce a direct funding edge, but the launch transaction, creator address, logo, description and subsequent trading remain public. Click the address to open [My assets](http://127.0.0.1:3100/#/wallet). The selected address is shared by the market, issuance and transfer screens. A detour to the assets page keeps the trade direction, quantity and slippage in memory for the same address and venue. Returning always requests fresh quotes. After a reload, the app checks receipts but never resumes a trade automatically. The receive QR is generated locally and encodes the address only. Select BNB Smart Chain at the sender.

The page reads BNB, WBNB, BSC USDT and USDC through the connected wallet provider, plus tokens from confirmed activity and up to 20 manually added contracts per address in this tab. This is a watch list, not a complete on-chain portfolio. Check contract addresses because symbols can be duplicated. The app stores the transaction hash and an intent digest for transfer reconciliation. The recipient and amount are public on-chain.

Review the network, recipient, quantity and estimated gas. Transfers use native BNB or a direct BEP-20 transfer. Simulation runs again before requesting the signature. Token taxes may reduce receipt amounts. A missing or mismatched transfer event prompts manual verification. Never automatically retry an uncertain transaction.

Run `pnpm --filter @0xfour/web test:spot:fork --funds` to verify BNB and WBNB transfers and recipient balance changes using an ephemeral Anvil fork of the current BSC head. This test requires no wallet key.

### Private BNB transfers (experimental)

In My assets, 隐私充值 uses a different injected address to fund the selected embedded wallet. 隐私提现 or 隐私转出 uses the selected wallet to pay a different BSC address. Only native BNB on chain 56 is supported. Enter the desired receipt amount. Review the amount, protocol fee, deposit total and estimated network cost separately. Ordinary transfers remain public and are never used as an automatic fallback.

The browser calls [Hinkal Private Send](https://hinkal.io/docs/hinkal-api-description-private-send) directly. Sign a short-lived [session message and a typed order](https://hinkal.io/docs/hinkal-api-description-authentication), then review and approve a separate wallet transaction. Hinkal processes both addresses and handles payout after deposit. Timing, amounts, IPs, wallet providers and later activity may still link addresses. Treat the service, its availability and its contracts as trust dependencies. The app checks the Google attestation, the pinned [production image digest](https://github.com/Hinkal-Protocol/Hinkal-API-Enclave/blob/main/production/digest.txt), signed replies, nonce, native value and deposit destination. A new image requires review. These checks do not verify the full software supply chain or guarantee payout.

After submitting, leave the page and return to the same browser and account. The app keeps the order ID, time, direction and status locally under an address-derived key. It discards session signing material on reload. Reconnect the original paying wallet for a new query session. Do not clear site data during settlement. An accepted deposit or a scheduled payout is still pending. For uncertain submissions, check wallet history and contact Hinkal with the order ID before retrying.

Run `pnpm --filter @0xfour/web test:spot:fork --hinkal` with Node 24 and Anvil. This creates an off-chain order with a fresh, unfunded wallet against the real Hinkal API. Only a local BSC fork receives the deposit. This does not test mainnet payout.

## Checking a trade

- Pick the token and side, enter an amount and select slippage (default 1%, maximum 5%). The four BNB shortcuts are editable on this browser. Always double-check the token address.
- The signed-in order panel automatically reads the selected embedded account, checks the chain and venue, obtains a wallet-side quote, simulates the transaction and estimates gas. **Clicking Buy or Sell submits a real order.** The embedded wallet signs in the background with per-call confirmation UI disabled for trading. Funding, withdrawals, creation and key export are separate actions. The quote expires after 30 seconds. Only the PCS route also has a transaction deadline (180 seconds from the quoted block).
- The [Classic manager](https://github.com/four-meme-community/fourmeme-docs/blob/main/docs/trade-guide.md) checks a **gross** sale threshold. The net estimate is not a guaranteed minimum payout. For [TaxToken8 and TaxToken9](https://github.com/four-meme-community/fourmeme-docs/blob/main/docs/tax-guide.md), the server and wallet use a common estimator. It checks the project tax against the protocol fee and helper result before adjusting curve quotes. On a migrated pair, it applies the reported transfer tax to the token side. Other token rules, changing fees and the next block can still affect execution.
- A single sell click covers an exact allowance when needed and the sale itself. Before authorization the panel budgets 250,000 gas for the sale in addition to estimated approval cost. After a successful approval it checks the account, venue, allowance, tax, quote and simulated fees again. It keeps the original price floor and expiry. You can navigate inside the app. Reloading or closing the tab can interrupt the sequence. It never resumes a sale from stored history. An approval can remain if the sale stops.
- To investigate a sale that stopped after approval, open the wallet activity and select `核对剩余额度`. This checks the original transaction's owner, token and venue before reading the current allowance. If a non-zero allowance remains on a known trading venue (`Classic`, `OpenFour` or `PCS V2`), you can simulate and submit `撤销授权（归零）` (`approve(spender, 0)`). Check the sale hash separately. A reload never submits or retries a sale.
- Cost basis includes a taxed Classic fill or an issuance first buy only when its market event and transfer quantity reconcile with the wallet's block-to-block BNB delta after removing gas. An unsupported historical read, unrelated cash flow or mismatch leaves the cost unknown. Previously stored incomplete fills are not automatically backfilled.
- The activity screen checks for three confirmations while connected. History stays in the current tab by default; opting in under My assets (`记住记录` → `开启本机保存`) stores up to 200 finished transaction hashes (plus any pending receipts and up to 20 manually imported tokens) per wallet in unencrypted local storage on this browser and origin. Reconnect the same wallet after reload. Pending token launches also recover on `#/issue` so you can track confirmation and jump straight to the new token without submitting a duplicate launch. If a transaction is replaced or dropped, check the wallet and explorer before retrying. The app never automatically resends orders.

## Reproduce the trading checks

Use Node 24, Foundry (Anvil on PATH) and an RPC with BSC historical state at block 141744037. The script starts a fresh loopback fork, uses an impersonated test address and stops its own process. No signing key is required.

```sh
pnpm --filter @0xfour/web test
pnpm --filter @0xfour/web build
pnpm --filter @0xfour/web exec playwright install chromium
pnpm --filter @0xfour/web test:spot:fork --browser
```

Add `--recovery` to `--browser-only` to check a new empty wallet, a stalled wallet read, draft restoration and a forced interruption between approval and sale. This mode freezes the first display-only token snapshot and stubs the DEX board. Wallet calls and orders execute against Anvil. The last checks inject synthetic issuance receipts and pending Hinkal status in the disposable browser profile to exercise recovery without signing or contacting Hinkal. If the upstream does not support state by block hash, recent Anvil builds support `BSC_FORK_BY_NUMBER=1`. An archive-capable RPC is still required.

The combined run uses separate local forks for venue checks and browser interactions. The export test checks which public address is passed to a fixture. It never accesses a private key. Use `--browser-only` to run just the wallet journey, including returning from the assets page to an unsaved order or issuance draft. The browser checks the entry to private withdrawal without sending funds to Hinkal. Omit `--browser` to run just the nine buy, approve and sell checks. Set `CHROMIUM_EXECUTABLE` to use an existing compatible browser instead of installing Chromium. The browser test uses a fresh profile with a test-only Privy fixture and an isolated Anvil bridge. Set CAT_FORK_VIDEO_DIR to an absolute output directory for a recording. It does not exercise a live Privy account.

## 0xFour V3 · legacy testnet and partner kit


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
