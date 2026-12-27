# 0xFour V3 — BSC Testnet Verification Report

> **Provenance Disclosure:** Live BSC Testnet runs execute on **developer-owned isolated OpenFour proxies** reusing the pinned official BSC Testnet OpenFour implementations. This is a hackathon testnet verification report — **NOT** an official Four.meme mainnet listing or approved production preset.

## Environment & Artifact Provenance

- **Commit**: `d2326e5`
- **Network**: BSC Testnet (`chainId = 97`)
- **Circuit**: `ZeroXFourClaimV1` (`9854` constraints, Depth 12, 7 ordered public inputs)
- **WASM SHA-256**: `0x42ff1a1be3b7b673dcebbb576fa72604e0b621128536f83ac65906a0779fc6d9`
- **zkey SHA-256**: `0x058c4cb13c837062c4e6fc98f31c89a179ca09f95cf9e89b7a3da439f4a54f18` *(dev/testnet artifact — NOT for mainnet)*
- **VK SHA-256**: `0xcf9a2d7e3d2c77baffae31f6d7996cdb90c76fb7e6fd6e97d2a94efc0ff7da08`
- **P1 Scope (Anonymous Allowlist)**: `DEFERRED` (listed as Next Milestone; zero mock switches in P0 UI)

## Live BSC Testnet Deployment (Developer-Owned Isolated Proxies)

- **Run ID**: `gate3-live-zfp1-verified` (Blocks `150682007..150683897`)
- **Preset ID**: `9004001`
- **Isolated Registry Proxy**: [`0xD5a5d8E709785d137FB904046785a80450eB2dE5`](https://testnet.bscscan.com/address/0xD5a5d8E709785d137FB904046785a80450eB2dE5)
- **Isolated Core Proxy**: [`0x08f22A54069e3ec7B5AC97490295c8CEf4BA2f31`](https://testnet.bscscan.com/address/0x08f22A54069e3ec7B5AC97490295c8CEf4BA2f31)
- **Isolated Tools Proxy**: [`0x39b02d68fC12b9A268d83CD7B99f9e3c560bB8cA`](https://testnet.bscscan.com/address/0x39b02d68fC12b9A268d83CD7B99f9e3c560bB8cA)
- **ZeroXFourLaunchPool**: [`0xd20ae26A39193cCBD3dB18965Af596D1a72C66b1`](https://testnet.bscscan.com/address/0xd20ae26A39193cCBD3dB18965Af596D1a72C66b1)
- **ZeroXFourBindingGuard**: [`0x6D6D41F94A9Cd9C6Bc597957C255991602a78B92`](https://testnet.bscscan.com/address/0x6D6D41F94A9Cd9C6Bc597957C255991602a78B92)
- **ClaimVerifier**: [`0x9aB91D81eBa696EE8bdE82AEC797c5fB462c246c`](https://testnet.bscscan.com/address/0x9aB91D81eBa696EE8bdE82AEC797c5fB462c246c)
- **Poseidon2**: [`0xB56d4405Ef4F6Adc291D8165701EA9E974b98861`](https://testnet.bscscan.com/address/0xB56d4405Ef4F6Adc291D8165701EA9E974b98861)
- **ZeroXFourTradeModule Impl**: [`0xdBDBf1289F78E636F7Ce605Aa029070d79500bB3`](https://testnet.bscscan.com/address/0xdBDBf1289F78E636F7Ce605Aa029070d79500bB3)
- **ZeroXFourCustomDataModule Impl**: [`0x3c99D7aCD8816b059F5f31C9c12cc21Fca82D6e8`](https://testnet.bscscan.com/address/0x3c99D7aCD8816b059F5f31C9c12cc21Fca82D6e8)
- **ZeroXFourPresetValidator**: [`0x19CFa88e41fdAb2586f752D63e43aF1c1cB38F48`](https://testnet.bscscan.com/address/0x19CFa88e41fdAb2586f752D63e43aF1c1cB38F48)

## Verification Summary Matrix (Strict Environment Separation)

| Area / ID | Live BSC Testnet | Pinned Archive Fork (`#150650540`) | Unit / Local Simulation | Browser QA (`ego-browser`) | Status |
| --- | --- | --- | --- | --- | --- |
| **Gate 0 (`ENG-01..05`)** | Isolated deployment verified (Preset `9004001`) | N/A | Workspace DAG, widget bundle isolation, host-demo and forbidden-term checks PASS (`pnpm run verify:gate0`) | 40/40 PASS (0 overflow, 0 broken images, 0 forbidden terms; measured on `d2326e5`) | **PASS** |
| **Gate 0.5 (`OF-1..OF-4`)** | Live Launch 1 (ZFP1) verified; Launch 2 graduation pending +0.005 tBNB | NOT RUN | 17/17 `gate05-assertions` unit tests PASS | N/A | **PASS (Fork)** |
| **Gate 1 (`PRO-01..08`, `ZK-01..04`)** | Production contracts & ZFP1 live; live zkClaim pending Launch 2 (+0.005 tBNB) | NOT RUN | 11/11 Solidity unit/invariant (1,000 seeds x 20 actions, 4,096 leaves), 15/15 circuit proofs + 7/7 mutations + 12/12 invalid witnesses PASS | N/A | **PASS (Unit + Fork)** |
| **Gate 2 (`UX-01..06`)** | N/A (UI uses verified SDK) | N/A | Widget + Web SSR/unit suites PASS (`pnpm -r test`); the forbidden-term scan runs inside the browser matrix | 40/40 PASS (0 overflow, 0 broken images, 0 forbidden terms; measured on `d2326e5`) | **PASS** |
| **Gate 3 (`NET-01` Partial Fill + Post-Market)** | Token [`0x4a74a60d7A3aC5fA80646C704C89D0982B41FD50`](https://testnet.bscscan.com/address/0x4a74a60d7A3aC5fA80646C704C89D0982B41FD50), Finalize [`0x3fccc558...`](https://testnet.bscscan.com/tx/0x3fccc55881f6957e98cab5f07452b238048fbbcba49e2413460a6a5cbb470438), Post-buy [`0x266f3edd...`](https://testnet.bscscan.com/tx/0x266f3edd74267d6352e517d41807e3fa06d319ee8f494202c37bda9479ea94ac), Post-sell [`0x6a192f6a...`](https://testnet.bscscan.com/tx/0x6a192f6a85b2cb3e5ec88344a5ca10b49e8614e5ccdbf45ae0889d9830b68148) | Verified in Fork | Verified in Unit | N/A | **PASS** |
| **Gate 3 (`NET-02` Full Sellout Auto-Graduation)** | NOT RUN (deployer needs +0.005 tBNB; verified on pinned BSC Testnet Fork #150650540) | Verified in Fork | Verified in Unit | N/A | **NOT RUN (Live) / PASS (Fork)** |
| **Gate 3 (`NET-03` Live Sniper Rejections)** | 4/4 live on-chain reverts: buy(during_window) [`0xfccdb7bf...`](https://testnet.bscscan.com/tx/0xfccdb7bf31d177ca8cea83414d614ff503510d36668f3db66b0c62eeb158bb92), buyByBudget(during_window) [`0xd651e847...`](https://testnet.bscscan.com/tx/0xd651e84740053a0b60f1a6e2d37c6078b4f8db71e7714b8ebb9e24216f179873), buy(post_window_pre_finalize) [`0xcce8e586...`](https://testnet.bscscan.com/tx/0xcce8e586a7b2331e0ba4aa58a80aa8e8d6bb2482cf16fe86019f9dd5b44968e6), buyByBudget(post_window_pre_finalize) [`0x5929120b...`](https://testnet.bscscan.com/tx/0x5929120b4e4e724d9b459b36e9980b62cf9cf92f631ac8611294bb09e98400bc) | Verified in Fork | Verified in Unit | N/A | **PASS** |
| **Gate 3 (`NET-04..06` Conservation & 0-BNB Claims)** | ZFP1 0-wei conserved & 3/3 refunds confirmed ([`0x9dcfaed0...`](https://testnet.bscscan.com/tx/0x9dcfaed0fb6b517b6f9acf23f06079868b7c12ad1b6ad45cf31f45fa287ad114), [`0xacc30cf9...`](https://testnet.bscscan.com/tx/0xacc30cf9ef5dad3ab022cc0916407cec8cfbbd27c61aa83562a79fe4701f4f66), [`0x89e4d64a...`](https://testnet.bscscan.com/tx/0x89e4d64a7cf06785920b811ae29c30d1c0b1d67593d153244055b726db4706e8)); live 0-BNB Groth16 claims pending Launch 2 (+0.005 tBNB) | Verified in Fork | SDK suite PASS incl. real Groth16 worker proving (`pnpm --filter @0xfour/sdk test`) | N/A | **PARTIAL (Live) / PASS (Fork+Unit)** |
| **Gate 4 (`RES-01..09`)** | Live per-address refunds verified | Verified in Fork (WBNB fallback + migration rollback) | SDK + Keeper-Relayer suites PASS (`RES-03`/`RES-05`/`RES-06`/`RES-07`/`RES-09`) | Verified | **PASS** |

## Live Testnet Aggregate Ledger & Redaction Audit

> **Privacy Redaction Guarantee:** No private keys, seeds, RecoveryCodes, client IPs, or depositor-to-recipient linkage tables are stored or published in this report.

### Launch 1 — Oversubscribed Partial Fill (`NET-01` + `NET-03` + `NET-04`)
- **Token**: [`0x4a74a60d7A3aC5fA80646C704C89D0982B41FD50`](https://testnet.bscscan.com/address/0x4a74a60d7A3aC5fA80646C704C89D0982B41FD50) · Create: [`0xc01274ef...`](https://testnet.bscscan.com/tx/0xc01274efcbc1bfcd851a7b54ffd34e17c3526f484a36f16857a8b047e21b5ade) · Finalize: [`0x3fccc558...`](https://testnet.bscscan.com/tx/0x3fccc55881f6957e98cab5f07452b238048fbbcba49e2413460a6a5cbb470438) (`1913272` gas)
- **Joins (3 distinct test wallets)**: [`0x71aa3d42...`](https://testnet.bscscan.com/tx/0x71aa3d426c862f649b2e7158334c82e0a94b88dc2aa054346946a8b768ea767e), [`0x8fd2ab84...`](https://testnet.bscscan.com/tx/0x8fd2ab8435283335751d84330714134d5db2d1607069940f0394fe59756f0c65), [`0x1677e9bb...`](https://testnet.bscscan.com/tx/0x1677e9bb2616fece75138fef20630ec07c4fecf9584e960b998cc0ff4b2eec67)
- **Sniper Rejections (4/4 live on-chain reverts)**: buy (during_window) [`0xfccdb7bf...`](https://testnet.bscscan.com/tx/0xfccdb7bf31d177ca8cea83414d614ff503510d36668f3db66b0c62eeb158bb92) · buyByBudget (during_window) [`0xd651e847...`](https://testnet.bscscan.com/tx/0xd651e84740053a0b60f1a6e2d37c6078b4f8db71e7714b8ebb9e24216f179873) · buy (post_window_pre_finalize) [`0xcce8e586...`](https://testnet.bscscan.com/tx/0xcce8e586a7b2331e0ba4aa58a80aa8e8d6bb2482cf16fe86019f9dd5b44968e6) · buyByBudget (post_window_pre_finalize) [`0x5929120b...`](https://testnet.bscscan.com/tx/0x5929120b4e4e724d9b459b36e9980b62cf9cf92f631ac8611294bb09e98400bc)
- **Refunds (3/3 per-address)**: [`0x9dcfaed0...`](https://testnet.bscscan.com/tx/0x9dcfaed0fb6b517b6f9acf23f06079868b7c12ad1b6ad45cf31f45fa287ad114), [`0xacc30cf9...`](https://testnet.bscscan.com/tx/0xacc30cf9ef5dad3ab022cc0916407cec8cfbbd27c61aa83562a79fe4701f4f66), [`0x89e4d64a...`](https://testnet.bscscan.com/tx/0x89e4d64a7cf06785920b811ae29c30d1c0b1d67593d153244055b726db4706e8)
- **Post-Settlement OpenFour Trading**: Buy [`0x266f3edd...`](https://testnet.bscscan.com/tx/0x266f3edd74267d6352e517d41807e3fa06d319ee8f494202c37bda9479ea94ac) · Sell [`0x6a192f6a...`](https://testnet.bscscan.com/tx/0x6a192f6a85b2cb3e5ec88344a5ca10b49e8614e5ccdbf45ae0889d9830b68148)
- **Ledger (0-wei error)**: `N=3`, `D=30000000000000000`, `P=11999999025125874`, `T=439934512451795696752837438`, `q=146644837483931898917612479`, `r=6000000324958042`, `paidRefunds=18000000974874126`, `dueRefunds=0`, `dustBNB=0`, `dustToken=1`

### Launch 2 — Full Sellout Automatic PCS V2 Graduation (`NET-02` + `NET-05`)
- **Live Testnet Status**: `NOT RUN`. Launch 2 (`ZFG2`) and the live 0-BNB Groth16 claims require gas on the operational keys: deployer `0xbE4a9c3477003aB53692db48f832d6938131Ef1A`, keeper and relayer are currently unfunded. Once funded, `pnpm --filter @0xfour/contracts exec tsx scripts/complete-live-gate3.ts` completes both. See `docs/DEPLOYMENT.md` §0.
- **Pinned BSC Testnet Archive Fork (`#150650540`) Status**: `PASS` (full sellout atomic `BondingPcsV2` graduation + real `ClaimVerifier` Groth16 0-BNB claims + 4,096-leaf `finalize` verified in `ZeroXFourLaunchPoolForkTest`).

## Report Freshness & Honesty Rules

- This report is generated from `evidence/` at commit `d2326e5`. It never asserts a result that was not measured on this commit.
- The report file itself may be committed on a later commit; the commit above is the one the evidence was measured on.
- The browser matrix records the commit it was measured on. If that commit differs from this report's commit, the row is reported as **STALE** instead of PASS.
- Live Testnet cells are only filled from `evidence/gate3/live-testnet-summary.json`; anything not run there is reported as NOT RUN.
- Unit/fork cells reference the command that reproduces them instead of a frozen test count, so they cannot silently drift.

## Reproduce This Report

```bash
node scripts/qa-viewports.mjs      # regenerate the 40-combination browser matrix
pnpm run report:generate          # regenerate this report
```
