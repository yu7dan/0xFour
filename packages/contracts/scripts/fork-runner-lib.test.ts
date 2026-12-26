/**
 * Automated regression tests for `fork-runner-lib.ts` & real CLI `run-fork-tests.ts`:
 * 1. Early failure (block header fetch failure) immediately invalidates prior PASS summary -> FAIL + run isolation.
 * 2. Fictional credentialed/path-tokenized/query-keyed RPC URL is 100% redacted from logs, errors, and summaries.
 * 3. REAL CLI test: missing `forge` binary (ENOENT) is caught cleanly via `child.once("error")`, NEVER leaks
 *    `spawnargs` secret URL/path/query, and atomically writes FAIL to BOTH `runs/<runId>/fork-summary.json` and
 *    `fork-summary.json` (never stuck at RUNNING).
 * 4. REAL CLI test: fake `forge` writes the secret URL to stderr SPLIT ACROSS TWO SEPARATE CHUNKS right inside
 *    the path token (plus an unterminated tail line) -> line-buffered sanitizer redacts 100% of real CLI output
 *    and both summaries with zero token leakage.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  atomicWriteJson,
  createLineBufferedSanitizer,
  executeForkPipeline,
  redactRpcLabel,
  sanitizeOutput,
} from "./fork-runner-lib.js";

const PKG_DIR = path.resolve(import.meta.dirname, "..");
const CLI_SCRIPT = path.join(PKG_DIR, "scripts/run-fork-tests.ts");
const TSX_BIN = path.join(PKG_DIR, "node_modules/.bin/tsx");

const SECRET_RPC =
  "https://alice:supersecret99@rpc.example.invalid/v2/secret-path-token-XYZ?api_key=TOPSECRET123&token=BEARER999";
const LEAK_TOKENS = ["alice", "supersecret99", "secret-path-token-XYZ", "TOPSECRET123", "BEARER999"];

function assertNoLeaks(text: string, context: string) {
  for (const tok of LEAK_TOKENS) {
    assert.equal(text.includes(tok), false, `Secret token '${tok}' leaked in ${context}: ${text}`);
  }
}

function runCli(env: Record<string, string>): Promise<{ code: number; combined: string }> {
  return new Promise((resolve, reject) => {
    let combined = "";
    const child = spawn(TSX_BIN, [CLI_SCRIPT], {
      cwd: PKG_DIR,
      env: { ...process.env, ...env },
    });
    child.stdout.on("data", (d: Buffer) => {
      combined += d.toString("utf8");
    });
    child.stderr.on("data", (d: Buffer) => {
      combined += d.toString("utf8");
    });
    child.once("error", reject);
    child.once("close", (code) => resolve({ code: code ?? 1, combined }));
  });
}

async function main() {
  // Unit checks on redaction & line-buffering helpers
  assert.equal(redactRpcLabel(SECRET_RPC), "rpc.example.invalid");
  assert.equal(redactRpcLabel("not-a-url"), "custom-rpc-host");
  assertNoLeaks(sanitizeOutput(`connect ${SECRET_RPC} failed`, SECRET_RPC), "sanitizeOutput");

  // Direct cross-chunk buffer test
  const emitted: string[] = [];
  const lineBuf = createLineBufferedSanitizer(SECRET_RPC, (l) => emitted.push(l));
  lineBuf.push("Error hitting https://alice:supersecret99@rpc.example.invalid/v2/secret-pa");
  lineBuf.push("th-token-XYZ?api_key=TOPSECRET123&token=BEARER999\ntail-secret-pa");
  lineBuf.push("th-token-XYZ");
  lineBuf.flush();
  assertNoLeaks(emitted.join(""), "createLineBufferedSanitizer");

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "0xfour-fork-runner-test-"));
  const gate05Dir = path.join(tmpRoot, "gate05-fork");
  const gate1Dir = path.join(tmpRoot, "gate1");
  fs.mkdirSync(gate1Dir, { recursive: true });

  // Local stub RPC server returning a valid block-150650540 header for real CLI tests!
  const stubServer = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        result: {
          number: "0x8fabeac",
          hash: "0xdeadbeef",
          timestamp: "0x6b2f2c93",
          gasLimit: "0x5ee68e7",
        },
      })
    );
  });
  await new Promise<void>((resolve) => stubServer.listen(0, "127.0.0.1", resolve));
  const stubAddr = stubServer.address();
  assert(stubAddr && typeof stubAddr !== "string");
  const localSecretRpc = `http://alice:supersecret99@127.0.0.1:${stubAddr.port}/v2/secret-path-token-XYZ?api_key=TOPSECRET123&token=BEARER999`;

  try {
    const latestPath = path.join(gate1Dir, "fork-summary.json");

    // Regression 1: Seed stale PASS -> header fetch fails -> stale PASS invalidated to FAIL + run isolation!
    atomicWriteJson(latestPath, { gate: "Gate 1 (Fork)", runId: "prior-run", forkStatus: "PASS" });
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
    const parsedFail1 = JSON.parse(fs.readFileSync(latestPath, "utf8"));
    assert.equal(parsedFail1.forkStatus, "FAIL", "Stale PASS not invalidated on header failure");
    assertNoLeaks(fs.readFileSync(latestPath, "utf8"), "latest FAIL summary");
    assertNoLeaks(logs1.join("\n"), "header-fetch logs");

    // Regression 2: REAL CLI missing `forge` (PATH without forge / ENOENT) ->
    // MUST exit non-zero, NEVER leak spawnargs, and write FAIL to BOTH latest & run-isolated summary (NOT RUNNING)!
    atomicWriteJson(latestPath, { gate: "Gate 1 (Fork)", runId: "prior-pass-2", forkStatus: "PASS" });
    const enoentRes = await runCli({
      BSC_TESTNET_ARCHIVE_RPC_URL: localSecretRpc,
      ZEROXFOUR_GATE05_DIR: gate05Dir,
      ZEROXFOUR_GATE1_DIR: gate1Dir,
      ZEROXFOUR_FORK_RUN_ID: "run-cli-enoent",
      FORGE_BIN: path.join(tmpRoot, "definitely-missing-forge-binary"),
    });
    assert.notEqual(enoentRes.code, 0, "Missing forge CLI must exit non-zero");
    assertNoLeaks(enoentRes.combined, "real CLI ENOENT stdout+stderr");
    const enoentLatest = fs.readFileSync(latestPath, "utf8");
    const enoentRun = fs.readFileSync(path.join(gate1Dir, "runs/run-cli-enoent/fork-summary.json"), "utf8");
    assertNoLeaks(enoentLatest, "real CLI ENOENT latest summary");
    assertNoLeaks(enoentRun, "real CLI ENOENT run summary");
    assert.equal(JSON.parse(enoentLatest).forkStatus, "FAIL", "ENOENT left latest summary stuck in RUNNING/PASS");
    assert.equal(JSON.parse(enoentRun).forkStatus, "FAIL", "ENOENT left run summary stuck in RUNNING");
    assert.match(JSON.parse(enoentRun).error, /ENOENT/, "ENOENT error code missing");

    // Regression 3: REAL CLI cross-chunk split secret written to stderr by fake `forge` ->
    // Split RIGHT IN THE MIDDLE of `secret-path-token-XYZ` across two separate timed writes + trailing fragment!
    const fakeForgePath = path.join(tmpRoot, "fake-split-forge.mjs");
    fs.writeFileSync(
      fakeForgePath,
      `#!${process.execPath}
const url = process.argv[process.argv.indexOf("--fork-url") + 1] || "";
const cut = url.indexOf("secret-path-token-XYZ") + 10;
process.stderr.write("ERROR fork request failed for " + url.slice(0, cut));
setTimeout(() => {
  process.stderr.write(url.slice(cut) + "\\n");
  process.stderr.write("unterminated-tail " + url.slice(0, cut));
  setTimeout(() => {
    process.stderr.write(url.slice(cut));
    process.exit(1);
  }, 30);
}, 30);
`,
      { mode: 0o755 }
    );

    const splitRes = await runCli({
      BSC_TESTNET_ARCHIVE_RPC_URL: localSecretRpc,
      ZEROXFOUR_GATE05_DIR: gate05Dir,
      ZEROXFOUR_GATE1_DIR: gate1Dir,
      ZEROXFOUR_FORK_RUN_ID: "run-cli-split-stderr",
      FORGE_BIN: fakeForgePath,
    });
    assert.notEqual(splitRes.code, 0, "Fake failing forge must exit non-zero");
    assertNoLeaks(splitRes.combined, "real CLI cross-chunk stderr output");
    assert(splitRes.combined.includes("[REDACTED_RPC]"), "Expected [REDACTED_RPC] marker in sanitized CLI output");
    const splitLatest = fs.readFileSync(latestPath, "utf8");
    const splitRun = fs.readFileSync(path.join(gate1Dir, "runs/run-cli-split-stderr/fork-summary.json"), "utf8");
    assertNoLeaks(splitLatest, "real CLI split-chunk latest summary");
    assertNoLeaks(splitRun, "real CLI split-chunk run summary");
    assert.equal(JSON.parse(splitLatest).forkStatus, "FAIL");
    assert.equal(JSON.parse(splitRun).forkStatus, "FAIL");

    // Prior FAIL histories MUST remain preserved and isolated!
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(gate1Dir, "runs/run-cli-enoent/fork-summary.json"), "utf8")).forkStatus,
      "FAIL"
    );

    console.log(
      "fork-runner-lib.test.ts: ALL STALE-PASS, REAL-CLI ENOENT, AND CROSS-CHUNK STDERR REDACTION REGRESSION CHECKS PASSED"
    );
  } finally {
    stubServer.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
