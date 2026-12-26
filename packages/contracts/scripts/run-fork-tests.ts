/**
 * Gate 0.5 & Gate 1 BSC Testnet Fork test CLI orchestrator (pinned block `150650540`).
 * Delegates run-id isolation, immediate stale-PASS invalidation, `child.once("error")` handling,
 * line-buffered RPC credential redaction, and atomic outer summary publishing to `fork-runner-lib.ts`.
 */
import path from "node:path";
import {
  type BlockHeader,
  executeForkPipeline,
  FORK_BLOCK,
  FORK_BLOCK_HEX,
  redactRpcLabel,
  sanitizeOutput,
  spawnForgeSanitized,
} from "./fork-runner-lib.js";

const PKG_DIR = path.resolve(import.meta.dirname, "..");
const REPO_ROOT = path.resolve(PKG_DIR, "../..");
const UPSTREAM_RPC =
  process.env.BSC_TESTNET_ARCHIVE_RPC_URL ||
  process.env.BSC_TESTNET_RPC_URL ||
  "https://97.rpc.thirdweb.com";
const FORGE_BIN = process.env.FORGE_BIN || "forge";

async function fetchBlockHeader(rpcUrl: string): Promise<BlockHeader> {
  const provider = redactRpcLabel(rpcUrl);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  let targetUrl = rpcUrl;
  try {
    const parsed = new URL(rpcUrl);
    if (parsed.username || parsed.password) {
      const creds = `${decodeURIComponent(parsed.username)}:${decodeURIComponent(parsed.password)}`;
      headers.Authorization = `Basic ${Buffer.from(creds).toString("base64")}`;
      parsed.username = "";
      parsed.password = "";
      targetUrl = parsed.toString();
    }
  } catch {
    // Let fetch report malformed URL (sanitized by caller).
  }
  const res = await fetch(targetUrl, {
    method: "POST",
    headers,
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

async function main() {
  const runId = process.env.ZEROXFOUR_FORK_RUN_ID || `fork-${Date.now()}-${process.pid}`;
  const gate05Dir = process.env.ZEROXFOUR_GATE05_DIR || path.join(REPO_ROOT, "evidence/gate05-fork");
  const gate1Dir = process.env.ZEROXFOUR_GATE1_DIR || path.join(REPO_ROOT, "evidence/gate1");

  await executeForkPipeline({
    gate05Dir,
    gate1Dir,
    upstreamRpc: UPSTREAM_RPC,
    runId,
    fetchBlockHeader,
    runForge: (args, extraEnv, onSanitizedLine) =>
      spawnForgeSanitized({
        forgeBin: FORGE_BIN,
        cwd: PKG_DIR,
        args,
        extraEnv,
        secretUrl: UPSTREAM_RPC,
        onSanitizedLine,
      }),
  });
}

main().catch((err) => {
  console.error(sanitizeOutput(err instanceof Error ? err.message : String(err), UPSTREAM_RPC));
  process.exit(1);
});
