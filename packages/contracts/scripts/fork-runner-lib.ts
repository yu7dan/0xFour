import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const FORK_BLOCK = 150650540;
export const FORK_BLOCK_HEX = `0x${FORK_BLOCK.toString(16)}`;

export interface BlockHeader {
  number: string;
  hash: string;
  timestamp: string;
  gasLimit: string;
}

export interface ForgeRunResult {
  code: number;
  output: string;
}

export interface ForkPipelineDeps {
  gate05Dir: string;
  gate1Dir: string;
  upstreamRpc: string;
  runId: string;
  fetchBlockHeader: (rpcUrl: string) => Promise<BlockHeader>;
  runForge: (
    args: string[],
    extraEnv: Record<string, string>,
    onSanitizedLine: (line: string) => void
  ) => Promise<ForgeRunResult>;
  log?: (line: string) => void;
}

/**
 * Extracts ONLY a safe provider hostname label from an RPC URL (never credentials, paths, or query params).
 */
export function redactRpcLabel(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return parsed.hostname || "custom-rpc-host";
  } catch {
    return "custom-rpc-host";
  }
}

/**
 * Strips full URLs, credentials, path tokens, and query parameters derived from `secretUrl`
 * (plus common auth query keys) from any log, error string, or subprocess output.
 */
export function sanitizeOutput(text: string, secretUrl: string): string {
  let out = text;
  const secrets = new Set<string>();

  if (secretUrl) {
    secrets.add(secretUrl);
    try {
      const u = new URL(secretUrl);
      secrets.add(u.href);
      if (u.username) secrets.add(decodeURIComponent(u.username));
      if (u.password) secrets.add(decodeURIComponent(u.password));
      if (u.username || u.password) {
        secrets.add(`${u.username}:${u.password}`);
      }
      if (u.search && u.search.length > 1) {
        secrets.add(u.search);
        secrets.add(u.search.slice(1));
        for (const [, v] of u.searchParams.entries()) {
          if (v.length >= 3) secrets.add(v);
        }
      }
      if (u.pathname && u.pathname !== "/") {
        secrets.add(u.pathname);
        for (const seg of u.pathname.split("/").filter(Boolean)) {
          if (seg.length >= 6 && !/^(public|rpc|testnet|bsc|v1|v2|v3)$/i.test(seg)) {
            secrets.add(seg);
          }
        }
      }
    } catch {
      // Fallback: still replace raw string below.
    }
  }

  const ordered = [...secrets].filter((s) => s.length >= 3).sort((a, b) => b.length - a.length);
  for (const s of ordered) {
    out = out.split(s).join("[REDACTED_RPC]");
  }
  out = out.replace(/(https?:\/\/)([^/\s@]+)@/gi, "$1[REDACTED]@");
  out = out.replace(/([?&](?:api[_-]?key|token|key|secret|auth)=)([^&\s"']+)/gi, "$1[REDACTED]");
  return out;
}

/**
 * Line-buffered sanitizer that reassembles complete lines across arbitrary chunk boundaries
 * before redacting, and flushes any unterminated trailing fragment on close.
 */
export function createLineBufferedSanitizer(
  secretUrl: string,
  emitLine: (sanitizedLine: string) => void
): { push: (chunk: string) => void; flush: () => void } {
  let buf = "";
  return {
    push(chunk: string) {
      buf += chunk;
      let nl = buf.indexOf("\n");
      while (nl !== -1) {
        const line = buf.slice(0, nl + 1);
        buf = buf.slice(nl + 1);
        emitLine(sanitizeOutput(line, secretUrl));
        nl = buf.indexOf("\n");
      }
    },
    flush() {
      if (buf.length > 0) {
        const tail = buf;
        buf = "";
        emitLine(sanitizeOutput(tail, secretUrl));
      }
    },
  };
}

/**
 * Spawns `forge` with explicit `child.once("error")` handling (returning ONLY the error code, never `spawnargs`)
 * and independent line-buffered sanitization for stdout and stderr.
 */
export function spawnForgeSanitized(opts: {
  forgeBin: string;
  cwd: string;
  args: string[];
  extraEnv: Record<string, string>;
  secretUrl: string;
  onSanitizedLine: (line: string) => void;
}): Promise<ForgeRunResult> {
  return new Promise((resolve, reject) => {
    let output = "";
    let settled = false;
    const child = spawn(opts.forgeBin, opts.args, {
      cwd: opts.cwd,
      env: { ...process.env, ...opts.extraEnv },
    });

    const emit = (sanitized: string) => {
      output += sanitized;
      opts.onSanitizedLine(sanitized);
    };
    const stdoutBuf = createLineBufferedSanitizer(opts.secretUrl, emit);
    const stderrBuf = createLineBufferedSanitizer(opts.secretUrl, emit);

    child.stdout?.on("data", (d: Buffer) => stdoutBuf.push(d.toString("utf8")));
    child.stderr?.on("data", (d: Buffer) => stderrBuf.push(d.toString("utf8")));

    child.once("error", (err: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      stdoutBuf.flush();
      stderrBuf.flush();
      const code = err.code || "ERR_SPAWN";
      reject(new Error(`Failed to execute forge (${code})`));
    });

    child.once("close", (code) => {
      if (settled) return;
      settled = true;
      stdoutBuf.flush();
      stderrBuf.flush();
      resolve({ code: code ?? 1, output });
    });
  });
}

export function atomicWriteJson(filePath: string, payload: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2) + "\n");
  fs.renameSync(tmpPath, filePath);
}

function publishSummary(gate1Dir: string, runId: string, payload: Record<string, unknown>): string {
  const runSummaryPath = path.join(gate1Dir, "runs", runId, "fork-summary.json");
  const latestSummaryPath = path.join(gate1Dir, "fork-summary.json");
  atomicWriteJson(runSummaryPath, payload);
  atomicWriteJson(latestSummaryPath, payload);
  return latestSummaryPath;
}

export async function executeForkPipeline(deps: ForkPipelineDeps): Promise<Record<string, unknown>> {
  const { gate05Dir, gate1Dir, upstreamRpc, runId } = deps;
  const log = deps.log ?? ((line: string) => console.log(line));
  const rpcProvider = redactRpcLabel(upstreamRpc);

  fs.mkdirSync(gate05Dir, { recursive: true });
  fs.mkdirSync(gate1Dir, { recursive: true });
  const runDir = path.join(gate1Dir, "runs", runId);
  fs.mkdirSync(runDir, { recursive: true });

  const snapshotPath = path.join(gate1Dir, ".fork-150650540-state.json");
  const addrsPath = path.join(gate1Dir, ".fork-150650540-addrs.json");
  if (fs.existsSync(snapshotPath)) fs.unlinkSync(snapshotPath);
  if (fs.existsSync(addrsPath)) fs.unlinkSync(addrsPath);

  // Immediately invalidate any prior PASS summary before touching network or Forge!
  publishSummary(gate1Dir, runId, {
    gate: "Gate 1 (Fork)",
    runId,
    forkBlock: FORK_BLOCK,
    rpcProvider,
    forkStatus: "RUNNING",
    liveTestnetStatus: "NOT RUN",
    browserStatus: "NOT RUN",
    startedAt: new Date().toISOString(),
  });

  try {
    log(`Fetching authentic BSC Testnet block ${FORK_BLOCK} header from provider ${rpcProvider}...`);
    const header = await deps.fetchBlockHeader(upstreamRpc);
    const blockTimestamp = BigInt(header.timestamp);
    const blockGasLimit = BigInt(header.gasLimit);
    log(
      `Pinned block ${FORK_BLOCK} (${header.hash}): timestamp=${blockTimestamp}, gasLimit=${blockGasLimit}`
    );

    const step1 = await deps.runForge(
      [
        "test",
        "--match-contract",
        "ForkTest",
        "--no-match-test",
        "PRO08",
        "--fork-url",
        upstreamRpc,
        "--fork-block-number",
        String(FORK_BLOCK),
        "-vv",
      ],
      { DUMP_FORK_STATE: "true" },
      (sanitizedLine) => process.stdout.write(sanitizedLine)
    );
    const step1Clean = sanitizeOutput(step1.output, upstreamRpc);
    if (step1.code !== 0) {
      throw new Error(`Step 1 Fork suite failed with exit code ${step1.code}`);
    }
    if (!fs.existsSync(snapshotPath) || !fs.existsSync(addrsPath)) {
      throw new Error("Expected dumped real block-150650540 OpenFour snapshot files after Step 1");
    }

    const step2 = await deps.runForge(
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
      },
      (sanitizedLine) => process.stdout.write(sanitizedLine)
    );
    const step2Clean = sanitizeOutput(step2.output, upstreamRpc);
    if (step2.code !== 0) {
      throw new Error(`Step 2 PRO-08 Fork suite failed with exit code ${step2.code}`);
    }

    const spikeOk =
      /Ran 7 tests for test\/OpenFourSpikeFork\.t\.sol:OpenFourSpikeForkTest[\s\S]*?Suite result: ok\. 7 passed; 0 failed/.test(
        step1Clean
      );
    const poolStep1Ok =
      /Ran 3 tests for test\/ZeroXFourLaunchPoolFork\.t\.sol:ZeroXFourLaunchPoolForkTest[\s\S]*?Suite result: ok\. 3 passed; 0 failed/.test(
        step1Clean
      );
    const pro08Ok =
      /Ran 1 test for test\/ZeroXFourLaunchPoolFork\.t\.sol:ZeroXFourLaunchPoolForkTest[\s\S]*?Suite result: ok\. 1 passed; 0 failed/.test(
        step2Clean
      );
    if (!spikeOk || !poolStep1Ok || !pro08Ok) {
      throw new Error("Unexpected Fork test counts; refusing to publish PASS summary");
    }

    const extractNum = (src: string, re: RegExp): number => {
      const m = src.match(re);
      if (!m) throw new Error(`Missing expected metric matching ${re}`);
      return Number(m[1]);
    };

    const summary = {
      gate: "Gate 1 (Fork)",
      runId,
      forkBlock: FORK_BLOCK,
      forkBlockHash: header.hash,
      rpcProvider,
      realClaimVerifier: true,
      full4096SequentialJoinsOnRealOpenFourBlockState: true,
      independent4096RootVerified: true,
      suites: {
        OpenFourSpikeForkTest: { passed: 7, failed: 0 },
        ZeroXFourLaunchPoolForkTest: { passed: 4, failed: 0 },
      },
      pro08ForkMetrics: {
        fixedBlockGasLimit: extractNum(step2Clean, /PRO-08 REAL FORK block\.gaslimit:\s*(\d+)/),
        lastJoinGasIndex4095: extractNum(step2Clean, /PRO-08 REAL FORK last join gas \(index 4095\):\s*(\d+)/),
        finalizeGasN4096: extractNum(step2Clean, /PRO-08 REAL FORK finalize gas at N=4096:\s*(\d+)/),
        singleRefundGasN4096: extractNum(step2Clean, /PRO-08 REAL FORK single refundFor gas at N=4096:\s*(\d+)/),
      },
      forkStatus: "PASS",
      liveTestnetStatus: "NOT RUN",
      browserStatus: "NOT RUN",
      completedAt: new Date().toISOString(),
    };
    const outPath = publishSummary(gate1Dir, runId, summary);
    log(`Outer Gate 1 Fork summary atomically published to ${outPath} (runId=${runId})`);
    return summary;
  } catch (err) {
    const cleanErr = sanitizeOutput(err instanceof Error ? err.message : String(err), upstreamRpc);
    publishSummary(gate1Dir, runId, {
      gate: "Gate 1 (Fork)",
      runId,
      forkBlock: FORK_BLOCK,
      rpcProvider,
      forkStatus: "FAIL",
      error: cleanErr,
      liveTestnetStatus: "NOT RUN",
      browserStatus: "NOT RUN",
      failedAt: new Date().toISOString(),
    });
    throw new Error(cleanErr);
  } finally {
    if (fs.existsSync(snapshotPath)) fs.unlinkSync(snapshotPath);
    if (fs.existsSync(addrsPath)) fs.unlinkSync(addrsPath);
  }
}
