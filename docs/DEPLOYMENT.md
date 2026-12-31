# Deployment & Live Verification Runbook

> **Two Deployment Targets:** Use **Part A** for the current **0xcat** BSC Mainnet web app and same-origin `/api/spot/` BFF (Railway standalone container or protected Vercel read-only preview). Use **Part B** only for the retained **0xFour V3** BSC Testnet legacy service and partner kit (`/#/legacy`).

---

## Part A · 0xcat (BSC Mainnet, Chain 56)

### A.1 Architecture

0xcat runs as a single standalone Node 24 container (`Dockerfile` + `railway.json`) that serves both the built SPA (`apps/web/dist`) and the same-origin `/api/spot/` BFF (`apps/web/server/start.ts` + `app.ts`):

- The standalone process samples public trades in the background every 15 seconds. Node 24 includes SQLite. The local index retains up to 200,000 blocks and 4,096 listings per instance. Use one writer per file. Mount writable storage to keep history across container replacements. Without it, the index is temporary. No wallet activity or search text is stored in the index.
- The launch registry is separate from the disposable trade cache. Mount a persistent Railway volume before rolling out. A full Railway server refuses to start without a volume path or explicit durable database configuration. Use one writer and SQLite-aware backups. Keep the database and WAL outside the published directory. A clean registry is empty. Restore only trusted preparation records from this service. A browser record or an on-chain creation alone cannot prove origin.
- The server checks both creation contracts every 15 seconds when requests are pending. It verifies the signed call, sender, payment and receipt after 12 blocks and resumes from its last scan after restart. Requests expire after scanning 12,000 blocks from preparation. A changed checkpoint triggers verification of affected launches and rescanning.
- All trades, transfers, and launches are signed client-side in the user's selected embedded wallet (or external paying wallet for Hinkal inbound funding). No relayer or transaction signing key is needed.
- **Issuance region note:** During testing, Four.meme's `public/config` returned HTTP 403 to a US-East Vercel serverless function while succeeding from a **Southeast Asia (Singapore)** Railway instance. Always verify `/api/spot/issue` and `/api/spot/issue/openfour` from the target hosting region before enabling writes.

### A.2 Full Standalone Deployment (Docker / Railway)

`Dockerfile` builds `@0xfour/sdk`, `@0xfour/openfour-widget`, and `@0xfour/web` (`build:spot`, skipping legacy Circom circuits), then starts `pnpm --filter @0xfour/web serve` with `SERVE_STATIC=1` on port `8790` (or Railway's injected `PORT`).

| Variable | Required | Scope | Notes |
| --- | --- | --- | --- |
| `VITE_PRIVY_APP_ID` | Yes (build arg & env) | Public (browser) | Configure the exact deployment origin in the Privy dashboard. Enable email + external EVM wallet sign-in and automatic EVM embedded wallet creation. |
| `BSC_MARKET_RPC` | Optional | Server only | Primary BSC mainnet RPC URL; falls back to public BSC endpoints (`publicnode`, `thirdweb`). |
| `CAT_MARKET_DB` | Optional | Server only | SQLite path. Defaults to `0xcat-bsc-market.sqlite` in `RAILWAY_VOLUME_MOUNT_PATH` or the OS temporary directory for standalone deployments. Use `:memory:` for an isolated session. |
| `CAT_LAUNCH_DB` | Required for durable standalone storage unless a Railway volume is mounted | Server only | SQLite file on persistent storage. Defaults to `launches-56.sqlite` under the Railway volume or `0xcat` in the system temp directory for local development. Use `:memory:` only for an isolated local preview. |
| `CAT_ICON_SIGNING_KEY` | Recommended (multi-instance) | Server only (32-byte random secret) | HMAC key for `/api/spot/icon/*` proxy URLs. Never prefix with `VITE_`. |
| `SERVE_STATIC` | `1` (set in Dockerfile) | Server only | Serves `apps/web/dist` alongside `/api/spot/` (`no-cache` for `index.html`, immutable cache for `/assets/*`). |
| `REVIEW_ONLY` | Optional (`1` for read-only) | Server only | Routes `/api/spot/` through `server/review.ts`, rejecting write endpoints with HTTP 405. |

**Operational safeguards (when running behind a reverse proxy):**
- Preserve original `Host` and `Origin` headers (issuance POST routes enforce strict same-origin checks).
- Keep request bodies, auth headers, and query strings out of access/application logs.
- Built-in in-process concurrency limits return HTTP `429` above `5` concurrent issuance requests or `24` concurrent market/quote reads, paired with per-IP sliding-window rate limiting (`X-RateLimit-*` / `Retry-After`) and hardened security headers (`X-Frame-Options: DENY`, `Permissions-Policy`, `Cross-Origin-Opener-Policy: same-origin-allow-popups`).
- Use `GET /api/spot/health` for process liveness. `GET /api/spot/status` reports `unknown` before dependency reads, `ready` when current, and `degraded` for failed, stale, invalid or partial samples. A verified empty market is healthy. `ok` requires `ready`. Run `check:spot` to refresh the public reads before checking readiness. A deployment commit SHA supplied by the host appears as `revision` when available.
- Keep prior hashed `/assets/*` available during rolling deploys and serve `index.html` with `no-cache` revalidation.

### A.3 Post-Deploy Verification (`check:spot`) & Rollback

Wait until the hosting dashboard shows the expected commit as `ACTIVE`, then run the read-only 8-endpoint verification script:

```bash
pnpm --filter @0xfour/web check:spot https://0xfour-production.up.railway.app
```

- Uses **only public GET requests** (no login, signature, wallet, or transaction).
- Checks `/api/spot/health`, `/api/spot/status`, `/api/spot/markets`, `/api/spot/issue/launches`, `/api/spot/issue`, `/api/spot/issue/openfour`, `/api/spot/token/<sample>`, and `/api/spot/quote/<sample>?side=buy&amount=0.002`.
- The buy probe checks that the quoted spend is positive and within the 0.002 BNB budget. Curves can round down. Each failed probe retries once after 1.5 seconds. A second failure sets a non-zero exit code. Pass an optional second argument to check another supported BSC token address.

**Rollback discipline:**
1. If `check:spot` fails after a release, compare registry availability and upstream dependencies (BSC RPC, Four.meme) against the previous release before rolling back.
2. Restore the last known working deployment while **keeping the exact same hostname and Privy allowed origins** so users do not lose origin-scoped local records or Hinkal order references.
3. Re-run `check:spot` and verify a read-only wallet session after rollback. Never replay a user's transaction to test recovery.

### A.4 Protected Read-Only Preview (Vercel `0xcat-stage-a`)

For read-only demos with all writes, orders, transfers, issuance POSTs, key export, and legacy routes disabled:

```bash
stage=$(mktemp -d)
vercel link --cwd "$stage" --project 0xcat-stage-a --yes
pnpm --filter @0xfour/web build:review "$stage"
vercel deploy --cwd "$stage" --prebuilt --environment preview --yes
```

Verify after deploy:
- Keep Vercel Authentication enabled (anonymous `/` and `/api/spot/markets` must require auth).
- Set `CAT_ICON_SIGNING_KEY` only in Preview server env (never `VITE_`).
- Confirm `POST /api/spot/issue/nonce` and `POST /api/spot/issue/prepare` return HTTP `405`.

### A.5 Local Development & Isolated Verification

```bash
pnpm install --frozen-lockfile
pnpm --filter @0xfour/sdk build
pnpm --filter @0xfour/openfour-widget build
pnpm --filter @0xfour/web exec vite --host 127.0.0.1 --port 3100
```

Use a distinct explicit `--port` for each concurrent Vite dev server (dependency caches isolate by port). Before pushing releases, run:

```bash
pnpm --filter @0xfour/web typecheck
pnpm --filter @0xfour/web test
pnpm --filter @0xfour/web build:spot
pnpm --filter @0xfour/web build:review
pnpm --filter @0xfour/web test:spot:fork --browser
pnpm --filter @0xfour/web test:spot:fork --browser-only --recovery
```

---

## Part B · 0xFour V3 (Legacy Testnet & Partner Kit · `/#/legacy`)

Two deployable pieces:

| Piece | What it is | Where it runs |
| --- | --- | --- |
| **Web app** (`apps/web`) | Static SPA + circuit artifacts (`/circuits/*`) | Any static host (Vercel / Netlify / Cloudflare Pages / S3) |
| **Service** (`apps/keeper-relayer`) | Market indexer, creation signer (issuer), sponsored 0-gas relayer, autonomous keeper | Any always-on container with a persistent disk |

The web app **cannot** work without the service: token list/detail, token creation
signatures, logo/metadata uploads and 0-gas claims all go through it.

---

## 0. Funding prerequisites (blocking)

The service signs and pays for transactions. Check the three operational
addresses before deploying — an empty relayer means every "0 gas claim" fails.

```bash
pnpm --filter @0xfour/keeper-relayer exec tsx -e '
import { readFileSync } from "node:fs";
import { createPublicClient, http, formatEther } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bscTestnet } from "viem/chains";
const env = readFileSync("../../.env", "utf8");
const get = (k) => env.match(new RegExp("^" + k + "=(.*)$", "m"))?.[1]?.trim() ?? "";
const c = createPublicClient({ chain: bscTestnet, transport: http(get("BSC_TESTNET_RPC_URL")) });
for (const k of ["DEPLOYER", "SIGNER", "KEEPER", "RELAYER"]) {
  const a = privateKeyToAccount(get(k + "_PRIVATE_KEY"));
  console.log(k.padEnd(9), a.address, formatEther(await c.getBalance({ address: a.address })), "tBNB");
}'
```

| Role | Env var | Needs gas? | Minimum for a live demo |
| --- | --- | --- | --- |
| Deployer (creates tokens) | `DEPLOYER_PRIVATE_KEY` | yes | ~0.02 tBNB |
| Creation signer / issuer | `SIGNER_PRIVATE_KEY` → service `ISSUER_PRIVATE_KEY` | no (message signing only) | 0 |
| Keeper (finalize / refund / cancel) | `KEEPER_PRIVATE_KEY` | yes | ~0.01 tBNB |
| Sponsored relayer (0-gas claims) | `RELAYER_PRIVATE_KEY` | yes | ~0.01 tBNB |

`ISSUER_PRIVATE_KEY` **must** be the key behind the on-chain
`OpenFourCore.signer()`; otherwise the service starts with the issuer disabled
(it returns 503 and logs the mismatch) while keeper and relayer keep working.

---

## 1. Deploy the service (backend)

### Docker (any host)

```bash
docker compose -f deploy/docker-compose.yml up -d --build
curl -s http://127.0.0.1:8787/health
```

### fly.io

```bash
fly launch --copy-config --no-deploy
fly secrets set \
  RPC_URL=... ARCHIVE_RPC_URL=... \
  REGISTRY_ADDRESS=0xD5a5d8E709785d137FB904046785a80450eB2dE5 \
  POOL_ADDRESS=0xd20ae26A39193cCBD3dB18965Af596D1a72C66b1 \
  RELAYER_PRIVATE_KEY=... KEEPER_PRIVATE_KEY=... ISSUER_PRIVATE_KEY=... \
  STORE_ENCRYPTION_KEY=$(openssl rand -hex 32)
fly deploy
```

### Render

`deploy/render.yaml` is a Render blueprint (Docker + 1 GB disk).

### Required environment

| Var | Example / note |
| --- | --- |
| `PORT` | `8787` |
| `CHAIN_ID` | `97` |
| `PRESET_ID` | `9004001` |
| `REGISTRY_ADDRESS` | isolated OpenFour registry proxy |
| `POOL_ADDRESS` | `ZeroXFourLaunchPool` |
| `DEPLOY_BLOCK` | `150682007` (indexer start) |
| `RPC_URL` / `ARCHIVE_RPC_URL` | **use a paid/paid-tier RPC.** Public BSC Testnet RPCs repeatedly fail 1,000-block `eth_getLogs` ranges; the indexer then records gaps and cold start takes hours. |
| `WBNB_ADDRESS`, `PCS_V2_FACTORY`, `PCS_V2_ROUTER` | defaults are correct for BSC Testnet |
| `DATA_DIR` | persistent volume path |
| `STORE_ENCRYPTION_KEY` | 32-byte hex, AES-256-GCM for persisted signed txs |
| `RELAYER_PRIVATE_KEY`, `KEEPER_PRIVATE_KEY`, `ISSUER_PRIVATE_KEY` | three **distinct** keys (enforced at startup) |
| `PUBLIC_BASE` | public origin of the service, used for upload URLs |
| `SEED_TOKENS` | optional comma list of token addresses to index immediately |

`/health` returns the addresses, queue depths and `issuerEnabled`; the web app
reads its runtime config from it, so the frontend needs no hard-coded addresses.

---

## 2. Deploy the web app (frontend)

### Recommended: build locally, ship the prebuilt `dist/`

The circuit artifacts (`claim.wasm`, `claim_final.zkey`) are hash-verified at
build time and are **not** committed, so building in CI requires a `circom`
toolchain. Building locally avoids that entirely:

```bash
pnpm install
pnpm --filter @0xfour/circuits fetch:zkey   # only if packages/circuits/build is empty
pnpm --filter @0xfour/sdk build
pnpm --filter @0xfour/openfour-widget build
VITE_API_BASE=https://<your-service-host> pnpm --filter @0xfour/web build
# upload apps/web/dist to any static host (drag & drop works)
```

`apps/web/dist` is fully static and self-contained (it includes
`dist/circuits/*` and the prover Web Worker).

### Vercel (build in CI)

`apps/web/vercel.json` is provided. The build needs `circom` on `PATH` and the
pinned `.zkey`; see `docs/QUICKSTART.md`.

### Frontend environment (all optional)

| Var | Purpose |
| --- | --- |
| `VITE_API_BASE` | service origin (e.g. `https://0xfour-service.fly.dev`). Defaults to same-origin `/api`. |
| `VITE_RPC_PRIMARY` / `VITE_RPC_SECONDARY` | dual-RPC for client-side reads and the hygiene check |
| `VITE_RELAY_URL` / `VITE_RELAY_BACKUP_URL` | relayer endpoints; defaults to `${VITE_API_BASE}/api/relay` |
| `VITE_MANIFEST_SHA256` | locked manifest hash (default matches the committed artifact) |

The service must allow the frontend origin: it already sends
`Access-Control-Allow-Origin: *` for `GET`/`POST`.

---

## 3. Post-deploy smoke test

```bash
SERVICE=https://<your-service-host>
curl -s "$SERVICE/health" | jq '{chainId,presetId,issuerEnabled,indexedBlock}'
curl -s "$SERVICE/api/tokens" | jq '.tokens | length'
```

In the browser:

1. `/` — hero + three privacy promises + launch list.
2. Open a settled launch → **0 Gas 领币** tab is the default.
3. Paste a **fresh** address → the light turns **green** automatically
   (this is the product's core moment; it must not be amber by default).
4. Click **查看链上隐私证明 →** → all four rule checks recompute in the browser.
5. Resize to 390×844 → single column, bottom navigation, no overlap.

---

## 4. Complete the live testnet verification (Gate 3)

Once the deployer wallet is funded:

```bash
pnpm --filter @0xfour/contracts exec tsx scripts/complete-live-gate3.ts
```

This finishes Launch 1 post-settlement trading, runs Launch 2 (full sellout →
automatic PancakeSwap V2 graduation) and executes real 0-BNB Groth16 sponsored
claims, then writes the redacted `evidence/gate3/live-testnet-summary.json`.
Regenerate the public report afterwards:

```bash
pnpm run report:generate
```

---

## 5. Operational notes

- **Indexer cold start** on public RPCs is slow and leaves gaps
  (`gaps[]` in `/api/tokens`). Use a paid RPC, or pre-seed known tokens with
  `SEED_TOKENS`. A token that the background scan has not reached is indexed
  on demand when its room is opened by address.
- **Keeper and relayer are idempotent** and survive restarts (SQLite-backed job
  store, in-flight reconciliation at boot).
- **Relayer sponsorship is a cost centre**: every claim costs the relayer gas.
  Monitor the relayer balance; claims fall back to a clearly-labelled self-paid
  path only when the relayer is unavailable.
- **Never reuse role keys across roles or chains**; the service refuses to start
  if the three keys are not distinct.
