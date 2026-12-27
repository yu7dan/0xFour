# `@0xfour/sdk` & `@0xfour/openfour-widget` Integration Guide

Integrate 0xFour V3 private fair launches into any Four.meme / OpenFour host or custom frontend with zero ABI, contract, or prover duplication.

## 1. Install Packages

```bash
pnpm add @0xfour/sdk @0xfour/openfour-widget viem react react-dom
```

## 2. Mount Both Widgets in Under 20 Lines (`examples/four-meme-host-demo`)

```tsx
import { useState } from "react";
import { createPublicClient, http, type Address } from "viem";
import { createClient } from "@0xfour/sdk";
import { ZeroXFourCreatePanel, ZeroXFourLaunchCard } from "@0xfour/openfour-widget";
import "@0xfour/openfour-widget/styles.css";

const rpc = (u: string) => createPublicClient({ transport: http(u) });
const post = (u: string, b: unknown) =>
  fetch(u, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) }).then((r) => r.json());

const sdk = createClient({
  chainId: 97,
  registry: "0x...",
  pool: "0x...",
  presetId: 9004001n,
  rpc: [rpc("https://97.rpc.thirdweb.com"), rpc("https://bsc-testnet-rpc.publicnode.com")],
  manifest: { uri: "/circuits/claim-manifest.json", sha256: "0x..." },
  worker: () => new Worker(new URL("@0xfour/sdk/worker", import.meta.url), { type: "module" }),
  issue: (caller, request, initParams) => post("/api/issue", { caller, request, initParams }),
  relays: [(req) => post("/api/relay", req).then((d) => d.txHash)],
});

export function HostPage() {
  const [token, setToken] = useState<Address>("0x...");
  return (
    <main>
      <ZeroXFourCreatePanel sdk={sdk} theme="four" onCreated={setToken} />
      <ZeroXFourLaunchCard sdk={sdk} token={token} theme="four" />
    </main>
  );
}
```

## 3. `@0xfour/sdk` API Reference (`createClient`)

| Method | Purpose |
| --- | --- |
| `schema()` | Fetches OpenFour base & 6-slot encode schemas (normalizing empty slots 0/1) plus preset launch plans |
| `list(op?)` / `read(token)` / `watch(token, next, fail)` | Dual-RPC 3-confirmation confirmed reads (`min(tipA, tipB) - 2`, matching `blockHash`, stale/degraded detection) |
| `create(input, op?)` | Validates inputs, requests creation signature from `config.issue`, submits 1 `Core.createToken` tx |
| `prepare(token, op?)` / `confirmBackup(ticket, saved)` / `join(token, ticket, op?)` | Generates in-memory `LocalHandle` + `0x4-v1-...` RecoveryCode, requires exact saved code re-entry, invalidates on account switch |
| `tickets(owner, op?)` / `recover(token, code, op?)` / `isSpent(ticket, op?)` / `release(ticket)` | Public refund scanning, walletless cross-device recovery from full `Joined` set, local full-set `Claimed` check, memory cleanup |
| `hygiene(token, recipient, op?)` | `Red > Amber > Green` on-chain recipient check at fixed confirmed block `#h` |
| `prove(ticket, recipient, op?)` | Verifies manifest/WASM/zkey/VK SHA-256 in Web Worker, runs `snarkjs.groth16.fullProve` + local VK verify |
| `submit(req, mode, acknowledgeRisk, op?)` | Re-runs `hygiene()` pre-broadcast, fails over across `config.relays[]` without re-proving, or submits `"direct"` self-pay with explicit risk confirmation |
| `act(token, action, op?)` | Permissionless `"finalize"`, `"cancelExpired"`, or `{ refundFor: Address }` fallbacks |
| `verify(token, op?)` | Independent Depth-12 Merkle root reconstruction, single atomic batch check, and 0-wei ledger conservation audit |

## 4. `@0xfour/openfour-widget` Themes & SSR Isolation

- **Props**: `{ sdk: SDK; locale?: "zh-CN" | "en"; theme?: "inherit" | "four" | "light" | "dark"; onTx?: (tx: Tx) => void; onError?: (err: SdkError) => void }`
- **CSS Isolation**: Every rule in `@0xfour/openfour-widget/styles.css` is strictly scoped under `.of-widget-root` — zero host `html`, `body`, or control mutations.
- **OpenFour `four` Theme Tokens**:
  - `--of-brand: #6cff32`
  - `--of-bg: #000000`
  - `--of-surface: #141414`
  - `--of-text: #ffffff`
  - `--of-radius: 8px`
- **SSR-Safe**: Safe to import and render via `react-dom/server` `renderToStaticMarkup` in Node.js without `window` or `document`.

## Consumer-safe copy for SDK machine codes

`hygiene()` returns stable machine codes (`reasons`, `unknown`, `coverage`).
Hosts must never print them verbatim in a consumer flow. The widget ships a
framework-agnostic subpath with no React and no CSS:

```ts
import {
  hygieneReasonText,
  hygieneUnknownText,
  hygieneCoverageText,
  isHygieneCodeTranslated,
} from "@0xfour/openfour-widget/copy";

hygieneReasonText("recipient_nonzero_native_balance", "zh-CN");
// "该地址已有 BNB 余额（含陌生尘埃转账），建议换用新地址或知情继续"

hygieneUnknownText("erc20_logs_incomplete:0x4a74…FD50", "en");
// "Transfer logs for token 0x4a74…FD50 do not fully cover the checked range"
```

Unrecognized codes never leak raw text: they map to a generic sentence, and
`isHygieneCodeTranslated()` lets a host decide whether to expose the raw code in
a collapsed "technical detail" disclosure. `apps/web` uses this for its
`HygieneReport` component.
