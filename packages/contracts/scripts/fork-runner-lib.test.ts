/**
 * Automated regression tests for `fork-runner-lib.ts`:
 * 1. Early failure (e.g. block header fetch failure) immediately invalidates any prior PASS summary,
 *    writes FAIL atomically to both latest & run-isolated history, and preserves runId isolation.
 * 2. Fictional credentialed/path-tokenized/query-keyed RPC URLs are 100% redacted from logs, thrown errors,
 *    subprocess output, and JSON summaries (only provider hostname label retained).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  atomicWriteJson,
  executeForkPipeline,
  redactRpcLabel,
  sanitizeOutput,
} from "./fork-runner-lib.js";

const SECRET_RPC =
  "https://alice:supersecret99@rpc.example.invalid/v2/secret-path-token-XYZ?api_key=TOPSECRET123&token=BEARER999";
const LEAK_TOKENS = ["alice", "supersecret99", "secret-path-token-XYZ", "TOPSECRET123", "BEARER999"];

function assertNoLeaks(text: string, context: string) {
  for (const tok of LEAK_TOKENS) {
    assert.equal(text.includes(tok), false, `Secret token '${tok}' leaked in ${context}: ${text}`);
  }
}

async function main() {
  // Unit checks on redaction helpers
  assert.equal(redactRpcLabel(SECRET_RPC), "rpc.example.invalid");
  assert.equal(redactRpcLabel("not-a-url"), "custom-rpc-host");
  const scrubbed = sanitizeOutput(`connect ${SECRET_RPC} failed`, SECRET_RPC);
  assertNoLeaks(scrubbed, "sanitizeOutput");

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "0xfour-fork-runner-test-"));
  const gate05Dir = path.join(tmpRoot, "gate05-fork");
  const gate1Dir = path.join(tmpRoot, "gate1");
  fs.mkdirSync(gate1Dir, { recursive: true });

  try {
    // Regression 1: Seed stale PASS -> header fetch fails with secret URL in error ->
    // stale PASS MUST be invalidated immediately and overwritten with FAIL + redacted error!
    const latestPath = path.join(gate1Dir, "fork-summary.json");
    atomicWriteJson(latestPath, {
      gate: "Gate 1 (Fork)",
      runId: "prior-run",
      forkStatus: "PASS",
    });

    const logs1: string[] = [];
    await assert.rejects(
      () =>
        executeForkPipeline({
          gate05Dir,
          gate1Dir,
          upstreamRpc: SECRET_RPC,
          runId: "run-fail-header",
          fetchBlockHeader: async (url) => {
            throw new Error(`HTTP 503 fetching ${url}`);
          },
          runForge: async () => {
            throw new Error("runForge should not be called after header fetch failure");
          },
          log: (l) => logs1.push(l),
        }),
      (err: unknown) => {
        assert(err instanceof Error);
        assertNoLeaks(err.message, "header-fetch thrown error");
        return true;
      }
    );

    const latestAfterFail = fs.readFileSync(latestPath, "utf8");
    const runAfterFail = fs.readFileSync(path.join(gate1Dir, "runs/run-fail-header/fork-summary.json"), "utf8");
    assertNoLeaks(latestAfterFail, "latest FAIL summary");
    assertNoLeaks(runAfterFail, "run-isolated FAIL summary");
    assertNoLeaks(logs1.join("\n"), "header-fetch logs");

    const parsedFail = JSON.parse(latestAfterFail);
    assert.equal(parsedFail.forkStatus, "FAIL", "Stale PASS was NOT invalidated on early header failure!");
    assert.equal(parsedFail.runId, "run-fail-header");
    assert.equal(parsedFail.rpcProvider, "rpc.example.invalid");
    assert.equal(parsedFail.liveTestnetStatus, "NOT RUN");
    assert.equal(parsedFail.browserStatus, "NOT RUN");

    // Regression 2: Successful run with Forge emitting secret URL in output ->
    // subprocess chunks & JSON summary MUST be 100% redacted, while run history stays isolated!
    const logs2: string[] = [];
    const chunks2: string[] = [];
    const summary = await executeForkPipeline({
      gate05Dir,
      gate1Dir,
      upstreamRpc: SECRET_RPC,
      runId: "run-pass-clean",
      fetchBlockHeader: async () => ({
        number: "0x8fabeac",
        hash: "0xdeadbeef",
        timestamp: "0x6b2f2c93",
        gasLimit: "0x5ee68e7",
      }),
      runForge: async (args, extraEnv, onChunk) => {
        const leakLine = `Calling fork endpoint ${SECRET_RPC}\n`;
        const cleanChunk = sanitizeOutput(leakLine, SECRET_RPC);
        chunks2.push(cleanChunk);
        onChunk(leakLine);
        if (extraEnv.DUMP_FORK_STATE === "true") {
          fs.writeFileSync(path.join(gate1Dir, ".fork-150650540-state.json"), "{}");
          fs.writeFileSync(path.join(gate1Dir, ".fork-150650540-addrs.json"), "{}");
          return {
            code: 0,
            output:
              leakLine +
              "Ran 7 tests for test/OpenFourSpikeFork.t.sol:OpenFourSpikeForkTest\nSuite result: ok. 7 passed; 0 failed\n" +
              "Ran 3 tests for test/ZeroXFourLaunchPoolFork.t.sol:ZeroXFourLaunchPoolForkTest\nSuite result: ok. 3 passed; 0 failed\n",
          };
        }
        assert(args.includes("--match-test"));
        return {
          code: 0,
          output:
            "Ran 1 test for test/ZeroXFourLaunchPoolFork.t.sol:ZeroXFourLaunchPoolForkTest\n" +
            "PRO-08 REAL FORK block.gaslimit: 99512679\n" +
            "PRO-08 REAL FORK last join gas (index 4095): 2034585\n" +
            "PRO-08 REAL FORK finalize gas at N=4096: 1851150\n" +
            "PRO-08 REAL FORK single refundFor gas at N=4096: 106181\n" +
            "Suite result: ok. 1 passed; 0 failed\n",
        };
      },
      log: (l) => logs2.push(l),
    });

    assert.equal(summary.forkStatus, "PASS");
    assert.equal(summary.rpcProvider, "rpc.example.invalid");
    assert.equal("upstreamRpc" in summary, false, "Raw upstreamRpc field must not exist in summary");

    const latestPassRaw = fs.readFileSync(latestPath, "utf8");
    const runPassRaw = fs.readFileSync(path.join(gate1Dir, "runs/run-pass-clean/fork-summary.json"), "utf8");
    assertNoLeaks(latestPassRaw, "latest PASS summary");
    assertNoLeaks(runPassRaw, "run-isolated PASS summary");
    assertNoLeaks(logs2.join("\n"), "pass logs");
    assertNoLeaks(chunks2.join("\n"), "sanitized subprocess chunks");

    // Prior FAIL run MUST remain preserved & isolated in runs/run-fail-header/!
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(gate1Dir, "runs/run-fail-header/fork-summary.json"), "utf8")).forkStatus,
      "FAIL"
    );
    // Temp snapshot files MUST be cleaned up!
    assert.equal(fs.existsSync(path.join(gate1Dir, ".fork-150650540-state.json")), false);
    assert.equal(fs.existsSync(path.join(gate1Dir, ".fork-150650540-addrs.json")), false);

    console.log("fork-runner-lib.test.ts: ALL STALE-PASS INVALIDATION & RPC REDACTION REGRESSION CHECKS PASSED");
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
