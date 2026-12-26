/**
 * Gate 0.5 & Gate 1 BSC Testnet Fork test CLI orchestrator (pinned block `150650540`).
 * Delegates run-id isolation, immediate stale-PASS invalidation, RPC credential redaction, and atomic
 * outer summary publishing to `fork-runner-lib.ts`.
 */
import { spawn } from "node:child_process";
import path from "node:path";
import {
  type BlockHeader,
  executeForkPipeline,
  FORK_BLOCK,
  FORK_BLOCK_HEX,
  redactRpcLabel,
  sanitizeOutput,
} from "./fork-runner-lib.js";

const PKG_DIR = path.resolve(import.meta.dirname, "..");
const REPO_ROOT = path.resolve(PKG_DIR, "../..");
const UPSTREAM_RPC =
  process.env.BSC_TESTNET_ARCHIVE_RPC_URL ||
  process.env.BSC_TESTNET_RPC_URL ||
  "https://97.rpc.thirdweb.com";

async function fetchBlockHeader(rpcUrl: string): Promise<BlockHeader> {
  const provider = redactRpcLabel(rpcUrl);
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
  if (!res.ok) {
    throw new Error(`Failed to fetch block ${FORK_BLOCK} header from ${provider}: HTTP ${res.status}`);
  }
  const data = (await res.json()) as { result?: BlockHeader; error?: unknown };
  if (!data.result || data.error) {
    throw new Error(
      `RPC error fetching block ${FORK_BLOCK} from ${provider}: ${sanitizeOutput(JSON.stringify(data.error), rpcUrl)}`
    );
  }
  return data.result;
}

function runForge(
  args: string[],
  extraEnv: Record<string, string>,
  onChunk: (sanitized: string) => void
): Promise<{ code: number; output: string }> {
  return new Promise((resolve) => {
    let output = "";
    const child = spawn("forge", args, {
      cwd: PKG_DIR,
      env: { ...process.env, ...extraEnv },
    });
    child.stdout.on("data", (d: Buffer) => {
      const clean = sanitizeOutput(d.toString("utf8"), UPSTREAM_RPC);
      output += clean;
      onChunk(clean);
    });
    child.stderr.on("data", (d: Buffer) => {
      const clean = sanitizeOutput(d.toString("utf8"), UPSTREAM_RPC);
      output += clean;
      onChunk(clean);
    });
    child.on("close", (code) => resolve({ code: code ?? 1, output }));
  });
}

async function main() {
  const runId = `fork-${Date.now()}-${process.pid}`;
  await executeForkPipeline({
    gate05Dir: path.join(REPO_ROOT, "evidence/gate05-fork"),
    gate1Dir: path.join(REPO_ROOT, "evidence/gate1"),
    upstreamRpc: UPSTREAM_RPC,
    runId,
    fetchBlockHeader,
    runForge,
  });
}

main().catch((err) => {
  console.error(sanitizeOutput(err instanceof Error ? err.message : String(err), UPSTREAM_RPC));
  process.exit(1);
});
