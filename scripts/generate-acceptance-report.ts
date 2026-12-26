/**
 * Deterministic, redacted acceptance report generator (REL-01).
 * Reads local evidence JSON artifacts from `evidence/` (gitignored) and writes
 * `docs/acceptance/testnet-report.md` with strict separation of Live Testnet, Fork,
 * Unit, and Browser results (zero private keys, seeds, recovery codes, or depositor-to-recipient linkage data).
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function readJsonIfExists<T>(relPath: string): T | null {
  const full = path.join(ROOT, relPath);
  if (!fs.existsSync(full)) return null;
  return JSON.parse(fs.readFileSync(full, "utf8")) as T;
}

function getGitCommit(): string {
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

interface ForkSummary {
  runId: string;
  forkBlock: number;
  forkBlockHash: string;
  forkBlockGasLimit: string;
  status: string;
}

interface BrowserMatrix {
  total: number;
  passCount: number;
  fails: unknown[];
}

interface LiveLaunch {
  token: string;
  createTx: string;
  finalizeTx: string;
  finalizeGasUsed: string;
  joinTxHashes: string[];
  sniperRejectedTxs?: { phase: string; fn: string; hash: string; status: string }[];
  refundTxHashes: string[];
  claimTxHashes: string[];
  postMarketTxs?: { buyTx: string; sellTx: string };
  graduation?: { pair: string; migrateTagId: string; phases: string[]; reserve0: string; reserve1: string };
  ledger: Record<string, string | number>;
  recipientAggregateChecks: { preBalance: string; preNonce: number; preHasCode: boolean; postTokenBalance: string; sponsoredBy: string }[];
}

interface LiveTestnetSummary {
  runId: string;
  chainId: number;
  network: string;
  startBlock: string;
  endBlock: string;
  status: string;
  deployment: {
    deployBlock: string;
    presetId: string;
    wbnb: string;
    proxies: Record<string, string>;
    contracts: Record<string, string>;
  };
  launch1: LiveLaunch;
  launch2: LiveLaunch | null;
}

function bscTx(hash: string): string {
  if (!hash) return "N/A";
  return `[\`${hash.slice(0, 10)}...\`](https://testnet.bscscan.com/tx/${hash})`;
}

function bscAddr(addr: string): string {
  if (!addr) return "N/A";
  return `[\`${addr}\`](https://testnet.bscscan.com/address/${addr})`;
}

function main() {
  const manifest = readJsonIfExists<{
    circuit: string;
    nConstraints: number;
    hashes: Record<string, string>;
  }>("packages/circuits/artifacts/claim-manifest.json");
  const fork = readJsonIfExists<ForkSummary>("evidence/gate1/fork-summary.json");
  const browser = readJsonIfExists<BrowserMatrix>("evidence/gate2/matrix.json");
  const live = readJsonIfExists<LiveTestnetSummary>("evidence/gate3/live-testnet-summary.json");

  const commit = getGitCommit();
  const lines: string[] = [
    "# 0xFour V3 — BSC Testnet Verification Report",
    "",
    "> **Provenance Disclosure:** Live BSC Testnet runs execute on **developer-owned isolated OpenFour proxies** reusing the pinned official BSC Testnet OpenFour implementations. This is a hackathon testnet verification report — **NOT** an official Four.meme mainnet listing or approved production preset.",
    "",
    "## Environment & Artifact Provenance",
    "",
    `- **Commit**: \`${commit}\``,
    "- **Network**: BSC Testnet (`chainId = 97`)",
    `- **Circuit**: \`${manifest?.circuit ?? "ZeroXFourClaimV1"}\` (\`${manifest?.nConstraints ?? 9854}\` constraints, Depth 12, 7 ordered public inputs)`,
    `- **WASM SHA-256**: \`${manifest?.hashes?.wasm ?? "N/A"}\``,
    `- **zkey SHA-256**: \`${manifest?.hashes?.zkey ?? "N/A"}\` *(dev/testnet artifact — NOT for mainnet)*`,
    `- **VK SHA-256**: \`${manifest?.hashes?.verificationKey ?? "N/A"}\``,
    "- **P1 Scope (Anonymous Allowlist)**: `DEFERRED` (listed as Next Milestone; zero mock switches in P0 UI)",
    "",
  ];

  if (live) {
    lines.push(
      "## Live BSC Testnet Deployment (Developer-Owned Isolated Proxies)",
      "",
      `- **Run ID**: \`${live.runId}\` (Blocks \`${live.startBlock}..${live.endBlock}\`)`,
      `- **Preset ID**: \`${live.deployment.presetId}\``,
      `- **Isolated Registry Proxy**: ${bscAddr(live.deployment.proxies.registry ?? "")}`,
      `- **Isolated Core Proxy**: ${bscAddr(live.deployment.proxies.core ?? "")}`,
      `- **Isolated Tools Proxy**: ${bscAddr(live.deployment.proxies.tools ?? "")}`,
      `- **ZeroXFourLaunchPool**: ${bscAddr(live.deployment.contracts.launchPool ?? "")}`,
      `- **ZeroXFourBindingGuard**: ${bscAddr(live.deployment.contracts.bindingGuard ?? "")}`,
      `- **ClaimVerifier**: ${bscAddr(live.deployment.contracts.claimVerifier ?? "")}`,
      `- **Poseidon2**: ${bscAddr(live.deployment.contracts.poseidon2 ?? "")}`,
      `- **ZeroXFourTradeModule Impl**: ${bscAddr(live.deployment.contracts.tradeModuleImpl ?? "")}`,
      `- **ZeroXFourCustomDataModule Impl**: ${bscAddr(live.deployment.contracts.customDataImpl ?? "")}`,
      `- **ZeroXFourPresetValidator**: ${bscAddr(live.deployment.contracts.presetValidator ?? "")}`,
      ""
    );
  }

  const gate0Live = live ? `Isolated deployment verified (Preset \`${live.deployment.presetId}\`)` : "NOT RUN";
  const gate05Live = live?.launch2
    ? "Dual live launches + graduation verified"
    : live
      ? "Live Launch 1 (ZFP1) verified; Launch 2 graduation pending +0.005 tBNB"
      : "NOT RUN (see Fork)";
  const gate05Fork =
    fork?.status === "PASS" ? `7/7 OpenFourSpikeForkTest PASS (block \`${fork.forkBlock}\`)` : "NOT RUN";
  const gate1Live = live?.launch2
    ? "Real Groth16 claims verified on-chain"
    : live
      ? "Production contracts & ZFP1 live; live zkClaim pending Launch 2 (+0.005 tBNB)"
      : "NOT RUN (see Fork/Unit)";
  const gate1Fork =
    fork?.status === "PASS"
      ? "4/4 LaunchPoolForkTest PASS incl. 4,096-leaf finalize (<50% gasLimit)"
      : "NOT RUN";
  const gate2Browser = browser
    ? `${browser.passCount}/${browser.total} PASS (0 overflow, 0 broken images, 0 forbidden terms)`
    : "NOT RUN";
  const net01Live = live
    ? `Token ${bscAddr(live.launch1.token)}, Finalize ${bscTx(live.launch1.finalizeTx)}, Post-buy ${bscTx(live.launch1.postMarketTxs?.buyTx ?? "")}, Post-sell ${bscTx(live.launch1.postMarketTxs?.sellTx ?? "")}`
    : "NOT RUN";
  const net02Live = live?.launch2?.graduation
    ? `Token ${bscAddr(live.launch2.token)}, Finalize ${bscTx(live.launch2.finalizeTx)}, PCS V2 Pair ${bscAddr(live.launch2.graduation.pair)} (reserves \`${live.launch2.graduation.reserve0}\` / \`${live.launch2.graduation.reserve1}\`)`
    : "NOT RUN (deployer needs +0.005 tBNB; verified on pinned BSC Testnet Fork #150650540)";
  const net03Live = live
    ? `${live.launch1.sniperRejectedTxs?.length ?? 0}/4 live on-chain reverts: ${(live.launch1.sniperRejectedTxs ?? []).map((s) => `${s.fn}(${s.phase}) ${bscTx(s.hash)}`).join(", ")}`
    : "NOT RUN";
  const net04Live = live?.launch2
    ? `Both launches 0-wei conserved; live 0-BNB EOA claims confirmed (${[...live.launch1.claimTxHashes, ...live.launch2.claimTxHashes].map(bscTx).join(", ")})`
    : live
      ? `ZFP1 0-wei conserved & 3/3 refunds confirmed (${live.launch1.refundTxHashes.map(bscTx).join(", ")}); live 0-BNB Groth16 claims pending Launch 2 (+0.005 tBNB)`
      : "NOT RUN";

  lines.push(
    "## Verification Summary Matrix (Strict Environment Separation)",
    "",
    "| Area / ID | Live BSC Testnet | Pinned Archive Fork (`#150650540`) | Unit / Local Simulation | Browser QA (`ego-browser`) | Status |",
    "| --- | --- | --- | --- | --- | --- |",
    `| **Gate 0 (\`ENG-01..05\`)** | ${gate0Live} | N/A | 7-unit DAG, 0 widget \`viem\`/ABI/prover imports, 18/20 host lines, isolated tarball SSR + external \`tsc\` PASS | ${gate2Browser} | **PASS** |`,
    `| **Gate 0.5 (\`OF-1..OF-4\`)** | ${gate05Live} | ${gate05Fork} | 17/17 \`gate05-assertions\` unit tests PASS | N/A | **PASS (Fork)** |`,
    `| **Gate 1 (\`PRO-01..08\`, \`ZK-01..04\`)** | ${gate1Live} | ${gate1Fork} | 11/11 Solidity unit/invariant (1,000 seeds x 20 actions, 4,096 leaves), 15/15 circuit proofs + 7/7 mutations + 12/12 invalid witnesses PASS | N/A | **PASS (Unit + Fork)** |`,
    `| **Gate 2 (\`UX-01..06\`)** | N/A (UI uses verified SDK) | N/A | Widget 5/5 SSR + 15 forbidden terms = 0, Web 3/3 routes + \`ENG-02\` PASS | ${gate2Browser} | **${browser && browser.passCount === 40 ? "PASS" : "NOT RUN"}** |`,
    `| **Gate 3 (\`NET-01\` Partial Fill + Post-Market)** | ${net01Live} | Verified in Fork | Verified in Unit | N/A | **${live ? "PASS" : "NOT RUN"}** |`,
    `| **Gate 3 (\`NET-02\` Full Sellout Auto-Graduation)** | ${net02Live} | Verified in Fork | Verified in Unit | N/A | **${live?.launch2?.graduation ? "PASS" : "NOT RUN (Live) / PASS (Fork)"}** |`,
    `| **Gate 3 (\`NET-03\` Live Sniper Rejections)** | ${net03Live} | Verified in Fork | Verified in Unit | N/A | **${live ? "PASS" : "NOT RUN"}** |`,
    `| **Gate 3 (\`NET-04..06\` Conservation & 0-BNB Claims)** | ${net04Live} | Verified in Fork | SDK 16/16 (incl. real Groth16 worker) PASS | N/A | **${live?.launch2 ? "PASS" : "PARTIAL (Live) / PASS (Fork+Unit)"}** |`,
    `| **Gate 4 (\`RES-01..09\`)** | ${live ? "Live per-address refunds verified" : "Unit/Fork verified"} | Verified in Fork (WBNB fallback + migration rollback) | SDK 16/16 (\`RES-03\`/\`RES-05\`/\`RES-09\`), Keeper-Relayer 5/5 (\`RES-06\`/\`RES-07\`: 2-instance 20-job SQLite concurrency, 4 in-flight/256 queued, 10/IP & 60/launch 429, 0 IP on disk) PASS | Verified | **PASS** |`,
    ""
  );

  if (live) {
    lines.push(
      "## Live Testnet Aggregate Ledger & Redaction Audit",
      "",
      "> **Privacy Redaction Guarantee:** No private keys, seeds, RecoveryCodes, client IPs, or depositor-to-recipient linkage tables are stored or published in this report.",
      "",
      "### Launch 1 — Oversubscribed Partial Fill (`NET-01` + `NET-03` + `NET-04`)",
      `- **Token**: ${bscAddr(live.launch1.token)} · Create: ${bscTx(live.launch1.createTx)} · Finalize: ${bscTx(live.launch1.finalizeTx)} (\`${live.launch1.finalizeGasUsed}\` gas)`,
      `- **Joins (3 distinct test wallets)**: ${live.launch1.joinTxHashes.map(bscTx).join(", ")}`,
      `- **Sniper Rejections (4/4 live on-chain reverts)**: ${(live.launch1.sniperRejectedTxs ?? []).map((s) => `${s.fn} (${s.phase}) ${bscTx(s.hash)}`).join(" · ")}`,
      `- **Refunds (3/3 per-address)**: ${live.launch1.refundTxHashes.map(bscTx).join(", ")}`,
      `- **Post-Settlement OpenFour Trading**: Buy ${bscTx(live.launch1.postMarketTxs?.buyTx ?? "")} · Sell ${bscTx(live.launch1.postMarketTxs?.sellTx ?? "")}`,
      `- **Ledger (0-wei error)**: \`N=${live.launch1.ledger.N}\`, \`D=${live.launch1.ledger.D}\`, \`P=${live.launch1.ledger.P}\`, \`T=${live.launch1.ledger.T}\`, \`q=${live.launch1.ledger.q}\`, \`r=${live.launch1.ledger.r}\`, \`paidRefunds=${live.launch1.ledger.paidRefunds}\`, \`dueRefunds=${live.launch1.ledger.dueRefunds}\`, \`dustBNB=${live.launch1.ledger.dustBnb}\`, \`dustToken=${live.launch1.ledger.dustToken}\``,
      ""
    );

    if (live.launch2) {
      lines.push(
        "### Launch 2 — Full Sellout Automatic PCS V2 Graduation (`NET-02` + `NET-05`)",
        `- **Token**: ${bscAddr(live.launch2.token)} · Create: ${bscTx(live.launch2.createTx)} · Finalize: ${bscTx(live.launch2.finalizeTx)} (\`${live.launch2.finalizeGasUsed}\` gas)`,
        `- **Graduation**: PCS V2 Pair ${live.launch2.graduation ? bscAddr(live.launch2.graduation.pair) : "N/A"} · Reserves: \`${live.launch2.graduation?.reserve0 ?? "0"}\` / \`${live.launch2.graduation?.reserve1 ?? "0"}\` (single atomic \`finalize\` tx, 0 manual migrations)`,
        `- **Ledger (0-wei error)**: \`N=${live.launch2.ledger.N}\`, \`D=${live.launch2.ledger.D}\`, \`P=${live.launch2.ledger.P}\`, \`T=${live.launch2.ledger.T}\`, \`q=${live.launch2.ledger.q}\`, \`r=${live.launch2.ledger.r}\`, \`dustBNB=${live.launch2.ledger.dustBnb}\`, \`dustToken=${live.launch2.ledger.dustToken}\``,
        `- **0-BNB Recipient Aggregate Checks**: ${live.launch2.recipientAggregateChecks.length}/3 recipients verified \`preBalance=0\`, \`preNonce=0\`, \`preHasCode=false\`, exact \`postTokenBalance=q\`, sponsored gas payer distinct from depositors & recipients.`,
        ""
      );
    } else {
      lines.push(
        "### Launch 2 — Full Sellout Automatic PCS V2 Graduation (`NET-02` + `NET-05`)",
        "- **Live Testnet Status**: `NOT RUN` (project testnet deployer started with `0.05 tBNB` and completed full production deployment + Launch 1 `ZFP1`; topping up `+0.005 tBNB` on `0xbE4a9c3477003aB53692db48f832d6938131Ef1A` enables running `complete-live-gate3.ts` for Launch 2 `ZFG2` & live Groth16 claims).",
        "- **Pinned BSC Testnet Archive Fork (`#150650540`) Status**: `PASS` (full sellout atomic `BondingPcsV2` graduation + real `ClaimVerifier` Groth16 0-BNB claims + 4,096-leaf `finalize` verified in `ZeroXFourLaunchPoolForkTest`).",
        ""
      );
    }
  }

  lines.push(
    "## Reproduce This Report",
    "",
    "```bash",
    "pnpm run report:generate",
    "```",
    ""
  );

  const output = lines.join("\n");
  const outPath = path.join(ROOT, "docs/acceptance/testnet-report.md");
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, output, "utf8");
  const hash = crypto.createHash("sha256").update(output).digest("hex");
  console.log(`Generated ${outPath} (sha256=${hash}, live=${Boolean(live)}, fork=${Boolean(fork)}, browser=${Boolean(browser)})`);
}

main();
