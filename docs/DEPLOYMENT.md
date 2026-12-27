# 0xFour V3 — Deployment & Live Verification Runbook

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
