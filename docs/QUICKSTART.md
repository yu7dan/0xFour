# 0xFour V3 Quickstart Guide

Run, test, and inspect the complete **0xFour V3** stack locally in under 5 minutes.

## Prerequisites

- **Node.js** `>= 22.0.0` (Node 24 recommended for built-in `node:sqlite`)
- **pnpm** `12.x` (`corepack enable`)
- **Foundry (`forge`)** for Solidity contract builds & tests
- **Circom `2.2.x`** only if recompiling circuits from `.circom` source

## 1. Install Workspace Dependencies

```bash
pnpm install
```

## 2. Build & Verify Circuits (`@0xfour/circuits`)

Fetch the hash-pinned testnet `.zkey` artifact from GitHub Releases and verify all deterministic vectors, 7/7 single-signal mutations, and 12/12 invalid witness rejections:

```bash
pnpm --filter @0xfour/circuits build
pnpm --filter @0xfour/circuits test
```

> **Note:** The circuit `.zkey` is a deterministic dev/testnet artifact published with a locked SHA-256 hash (`0x058c4cb13c837062c4e6fc98f31c89a179ca09f95cf9e89b7a3da439f4a54f18`). Mainnet requires an independent multi-party trusted setup ceremony.

## 3. Build & Test Smart Contracts (`@0xfour/contracts`)

```bash
pnpm --filter @0xfour/contracts build
pnpm --filter @0xfour/contracts test
```

Run the real BSC Testnet archive-block (`150650540`) OpenFour fork suite (including full 4,096-leaf `finalize` gas verification and PancakeSwap V2 automatic graduation):

```bash
pnpm --filter @0xfour/contracts test:fork
```

## 4. Verify SDK, OpenFour Widget & Host Demo

```bash
pnpm --filter @0xfour/sdk test
pnpm --filter @0xfour/openfour-widget test
pnpm --filter @0xfour/keeper-relayer test
pnpm --filter @0xfour/web test
pnpm run verify:gate0
```

`pnpm run verify:gate0` verifies the 7-package workspace DAG, widget bundle isolation (0 direct `viem`/ABI/prover imports), 15/15 forbidden consumer term scan, exact OpenFour `four` theme CSS tokens, the `<= 20`-line standalone host demo, and a clean `pnpm pack` isolated tarball installation + Node SSR + external `tsc` declaration check.

## 5. Run the Web App & Keeper/Relayer Locally

1. Copy `.env.example` to `.env` and fill in your deployed BSC Testnet addresses and isolated testnet role keys.
2. Start the Keeper & Sponsored Relayer service:

```bash
pnpm --filter @0xfour/keeper-relayer start
```

3. Start the consumer web application (`http://localhost:3000`):

```bash
pnpm --filter @0xfour/web dev
```

4. Or launch the standalone Four.meme-styled host integration demo (`examples/four-meme-host-demo`):

```bash
pnpm --filter four-meme-host-demo dev
```
