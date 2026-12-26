/**
 * Publishable Web Worker entry (`@0xfour/sdk/worker`) for Groth16 `ZeroXFourClaimV1` proving.
 * Verifies SHA-256 of wasm, zkey, and verificationKey against manifest hashes BEFORE running snarkjs,
 * and locally verifies every generated proof against the verified VK before returning.
 */
import * as snarkjs from "snarkjs";
import type { Hex } from "viem";
import { normalizeHexHash, sha256Hex } from "./manifest.js";
import type { ProverWorkerMessage, ProverWorkerRequest } from "./prover.js";

async function fetchVerifiedBytes(
  uri: string,
  expectedSha256: Hex,
  fetchFn: typeof fetch,
  fallbackUri?: string
): Promise<Uint8Array> {
  const candidates = fallbackUri && fallbackUri !== uri ? [uri, fallbackUri] : [uri];
  for (const candidate of candidates) {
    try {
      const res = await fetchFn(candidate);
      if (!res.ok) continue;
      const bytes = new Uint8Array(await res.arrayBuffer());
      const actual = await sha256Hex(bytes);
      if (normalizeHexHash(actual) === normalizeHexHash(expectedSha256)) {
        return bytes;
      }
    } catch {
      // Try fallback URI if provided.
    }
  }
  throw new Error("assetMismatch");
}

/**
 * Pure handler function exported so both real Web Workers and Node/unit test harnesses
 * execute the exact same verification & proving pipeline.
 */
export async function executeProverJob(
  req: ProverWorkerRequest,
  emit: (msg: ProverWorkerMessage) => void,
  fetchFn: typeof fetch = globalThis.fetch
): Promise<void> {
  try {
    emit({ type: "progress", jobId: req.jobId, stage: "loading" });

    const [wasmBytes, zkeyBytes, vkBytes] = await Promise.all([
      fetchVerifiedBytes(req.assets.wasmUri, req.assets.wasmSha256, fetchFn),
      fetchVerifiedBytes(
        req.assets.zkeyUri,
        req.assets.zkeySha256,
        fetchFn,
        req.assets.zkeyFallbackUri
      ),
      fetchVerifiedBytes(req.assets.vkUri, req.assets.vkSha256, fetchFn),
    ]);

    const vk = JSON.parse(new TextDecoder().decode(vkBytes));

    emit({ type: "progress", jobId: req.jobId, stage: "proving" });

    const { proof, publicSignals } = await snarkjs.groth16.fullProve(
      req.input,
      wasmBytes as unknown as string,
      zkeyBytes as unknown as string
    );

    const verified = await snarkjs.groth16.verify(vk, publicSignals, proof);
    if (!verified) {
      emit({ type: "error", jobId: req.jobId, code: "proof" });
      return;
    }

    emit({
      type: "result",
      jobId: req.jobId,
      proof,
      publicSignals,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    const code = msg === "assetMismatch" ? "assetMismatch" : "proof";
    emit({ type: "error", jobId: req.jobId, code });
  }
}

// Auto-bind only when executing inside an actual Web Worker global scope (SSR-safe in Node/browser main thread).
const maybeWorkerScope = globalThis as unknown as {
  postMessage?: (msg: unknown) => void;
  onmessage?: ((event: MessageEvent<ProverWorkerRequest>) => void) | null;
  document?: unknown;
  process?: { versions?: { node?: string } };
};

if (
  typeof maybeWorkerScope.postMessage === "function" &&
  typeof maybeWorkerScope.document === "undefined" &&
  !maybeWorkerScope.process?.versions?.node
) {
  maybeWorkerScope.onmessage = (event: MessageEvent<ProverWorkerRequest>) => {
    const req = event.data;
    if (!req || req.type !== "prove") return;
    void executeProverJob(req, (msg) => maybeWorkerScope.postMessage!(msg));
  };
}
