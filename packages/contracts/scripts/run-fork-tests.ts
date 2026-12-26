/**
 * Gate 0.5 & Gate 1 BSC Testnet Fork test orchestrator (pinned block `150650540`):
 *
 * - Step 1: Runs all 7 `OpenFourSpikeForkTest` + 3 `ZeroXFourLaunchPoolForkTest` (DualLaunch Real Groth16,
 *           PRO-01..06 failure matrix + Registry drift, RES-08 real WBNB fallback & double-failure rollback)
 *           directly against a real archive BSC Testnet RPC at pinned block `150650540`, and dumps the
 *           authentic touched block-150650540 OpenFour contract state via `vm.dumpState`.
 * - Step 2: Fetches exact real block-150650540 header (`timestamp`, `gasLimit`) from the upstream archive RPC,
 *           loads the authentic dumped block-150650540 state via `vm.loadAllocs`, and executes
 *           `test_Fork_PRO08_Full4096LeavesAndRealFinalizeGasUnder50Pct` with ALL 4,096 REAL SEQUENTIAL
 *           `pool.join()` transactions (zero `vm.store`!), independent 4,096-leaf Merkle root verification,
 *           4,097th `LaunchFull`, real OpenFour `Core.buyByBudget` `finalize` gas `< block.gaslimit / 2`,
 *           and O(1) `refundFor`!
 * - Step 3: ONLY after ALL 11 Fork tests across Step 1 + Step 2 pass with 0 failures, writes redacted
 *           `evidence/gate1/fork-summary.json` (keeping `liveTestnetStatus: "NOT RUN"` and `browserStatus: "NOT RUN"`).
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const PKG_DIR = path.resolve(import.meta.dirname, "..");
const REPO_ROOT = path.resolve(PKG_DIR, "../..");
const UPSTREAM_RPC =
  process.env.BSC_TESTNET_ARCHIVE_RPC_URL ||
  process.env.BSC_TESTNET_RPC_URL ||
  "https://97.rpc.thirdweb.com";
const FORK_BLOCK = 150650540;
const FORK_BLOCK_HEX = `0x${FORK_BLOCK.toString(16)}`;

interface BlockHeader {
  number: string;
  hash: string;
  timestamp: string;
  gasLimit: string;
}

async function fetchBlockHeader(rpcUrl: string): Promise<BlockHeader> {
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "eth_getBlockByNumber",
      params: [FORK_BLOCK_HEX, false],
    }),
  });
  if (!res.ok) throw new Error(`Failed to fetch block ${FORK_BLOCK} header: HTTP ${res.status}`);
  const data = (await res.json()) as { result?: BlockHeader; error?: unknown };
  if (!data.result || data.error) {
    throw new Error(`RPC error fetching block ${FORK_BLOCK}: ${JSON.stringify(data.error)}`);
  }
  return data.result;
}

function runForge(args: string[], extraEnv: Record<string, string>): Promise<{ code: number; output: string }> {
  return new Promise((resolve) => {
    let output = "";
    const child = spawn("forge", args, {
      cwd: PKG_DIR,
      env: { ...process.env, ...extraEnv },
    });
    child.stdout.on("data", (d: Buffer) => {
      const s = d.toString("utf8");
      output += s;
      process.stdout.write(s);
    });
    child.stderr.on("data", (d: Buffer) => {
      const s = d.toString("utf8");
      output += s;
      process.stderr.write(s);
    });
    child.on("close", (code) => resolve({ code: code ?? 1, output }));
  });
}

async function main() {
  const gate05Dir = path.join(REPO_ROOT, "evidence/gate05-fork");
  const gate1Dir = path.join(REPO_ROOT, "evidence/gate1");
  fs.mkdirSync(gate05Dir, { recursive: true });
  fs.mkdirSync(gate1Dir, { recursive: true });

  const snapshotPath = path.join(gate1Dir, ".fork-150650540-state.json");
  const addrsPath = path.join(gate1Dir, ".fork-150650540-addrs.json");
  const summaryPath = path.join(gate1Dir, "fork-summary.json");
  if (fs.existsSync(snapshotPath)) fs.unlinkSync(snapshotPath);
  if (fs.existsSync(addrsPath)) fs.unlinkSync(addrsPath);

  console.log(`Fetching authentic BSC Testnet block ${FORK_BLOCK} header from ${UPSTREAM_RPC}...`);
  const header = await fetchBlockHeader(UPSTREAM_RPC);
  const blockTimestamp = BigInt(header.timestamp);
  const blockGasLimit = BigInt(header.gasLimit);
  console.log(
    `Pinned block ${FORK_BLOCK} (${header.hash}): timestamp=${blockTimestamp}, gasLimit=${blockGasLimit}`
  );

  // Step 1: Run all Fork tests except PRO-08 directly against real archive fork & dump real OpenFour block state.
  const step1 = await runForge(
    [
      "test",
      "--match-contract",
      "ForkTest",
      "--no-match-test",
      "PRO08",
      "--fork-url",
      UPSTREAM_RPC,
      "--fork-block-number",
      String(FORK_BLOCK),
      "-vv",
    ],
    { DUMP_FORK_STATE: "true" }
  );
  if (step1.code !== 0) {
    if (fs.existsSync(summaryPath)) fs.unlinkSync(summaryPath);
    if (fs.existsSync(snapshotPath)) fs.unlinkSync(snapshotPath);
    process.exit(step1.code);
  }
  if (!fs.existsSync(snapshotPath)) {
    throw new Error(`Expected dumped real fork state at ${snapshotPath}`);
  }

    // Step 2: Run PRO-08 (4,096 REAL sequential `pool.join()` transactions + independent root verification +
    // real OpenFour `Core.buyByBudget` `finalize()` gas < `fixedBlockGasLimit / 2`) on the exact dumped block-150650540 state!
    const step2 = await runForge(
      [
        "test",
        "--match-contract",
        "ZeroXFourLaunchPoolForkTest",
        "--match-test",
        "test_Fork_PRO08_Full4096LeavesAndRealFinalizeGasUnder50Pct",
        "--chain-id",
        "97",
        "--block-number",
        String(FORK_BLOCK),
        "--block-timestamp",
        blockTimestamp.toString(),
        "-vv",
      ],
      {
        USE_FORK_SNAPSHOT: "true",
        FORK_BLOCK_GAS_LIMIT: blockGasLimit.toString(),
      }
    );

  if (fs.existsSync(snapshotPath)) fs.unlinkSync(snapshotPath);
  if (fs.existsSync(addrsPath)) fs.unlinkSync(addrsPath);
  if (step2.code !== 0) {
    if (fs.existsSync(summaryPath)) fs.unlinkSync(summaryPath);
    process.exit(step2.code);
  }

  // Step 3: Outer aggregation ONLY after ALL 11 Fork tests across Step 1 & Step 2 succeeded with 0 failures!
  const spikeOk =
    /Ran 7 tests for test\/OpenFourSpikeFork\.t\.sol:OpenFourSpikeForkTest[\s\S]*?Suite result: ok\. 7 passed; 0 failed/.test(
      step1.output
    );
  const poolStep1Ok =
    /Ran 3 tests for test\/ZeroXFourLaunchPoolFork\.t\.sol:ZeroXFourLaunchPoolForkTest[\s\S]*?Suite result: ok\. 3 passed; 0 failed/.test(
      step1.output
    );
  const pro08Ok =
    /Ran 1 test for test\/ZeroXFourLaunchPoolFork\.t\.sol:ZeroXFourLaunchPoolForkTest[\s\S]*?Suite result: ok\. 1 passed; 0 failed/.test(
      step2.output
    );
  if (!spikeOk || !poolStep1Ok || !pro08Ok) {
    throw new Error("Unexpected Fork test counts; refusing to emit PASS summary");
  }

  const extractNum = (src: string, re: RegExp): number => {
    const m = src.match(re);
    if (!m) throw new Error(`Missing expected metric matching ${re}`);
    return Number(m[1]);
  };

  const summary = {
    gate: "Gate 1 (Fork)",
    forkBlock: FORK_BLOCK,
    forkBlockHash: header.hash,
    upstreamRpc: UPSTREAM_RPC,
    realClaimVerifier: true,
    full4096SequentialJoinsOnRealOpenFourBlockState: true,
    independent4096RootVerified: true,
    suites: {
      OpenFourSpikeForkTest: { passed: 7, failed: 0 },
      ZeroXFourLaunchPoolForkTest: { passed: 4, failed: 0 },
    },
    pro08ForkMetrics: {
      fixedBlockGasLimit: extractNum(step2.output, /PRO-08 REAL FORK block\.gaslimit:\s*(\d+)/),
      lastJoinGasIndex4095: extractNum(step2.output, /PRO-08 REAL FORK last join gas \(index 4095\):\s*(\d+)/),
      finalizeGasN4096: extractNum(step2.output, /PRO-08 REAL FORK finalize gas at N=4096:\s*(\d+)/),
      singleRefundGasN4096: extractNum(step2.output, /PRO-08 REAL FORK single refundFor gas at N=4096:\s*(\d+)/),
    },
    forkStatus: "PASS",
    liveTestnetStatus: "NOT RUN",
    browserStatus: "NOT RUN",
  };
  fs.writeFileSync(summaryPath, JSON.stringify(summary, null, 2) + "\n");
  console.log(`Outer Gate 1 Fork summary written to ${summaryPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
