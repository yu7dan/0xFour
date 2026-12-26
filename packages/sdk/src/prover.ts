import { encodeAbiParameters, decodeAbiParameters, type Hex } from "viem";
import type { ErrorCode } from "./types.js";
import { SdkClientError, assertNotAborted } from "./errors.js";

export interface ProverWorkerRequest {
  type: "prove";
  jobId: string;
  input: {
    finalRoot: string;
    D_L: string;
    nullifier: string;
    tier: string;
    recipient: string;
    relayerPacked: string;
    bind: string;
    s: string;
    A: string;
    indexBits: number[];
    siblings: string[];
  };
  assets: {
    wasmUri: string;
    wasmSha256: Hex;
    zkeyUri: string;
    zkeyFallbackUri?: string;
    zkeySha256: Hex;
    vkUri: string;
    vkSha256: Hex;
  };
}

export type ProverWorkerMessage =
  | { type: "progress"; jobId: string; stage: "loading" | "proving" }
  | {
      type: "result";
      jobId: string;
      proof: {
        pi_a: [string, string, ...string[]];
        pi_b: [[string, string], [string, string], ...string[][]];
        pi_c: [string, string, ...string[]];
      };
      publicSignals: string[];
    }
  | { type: "error"; jobId: string; code: ErrorCode };

export interface SolidityProof {
  pA: readonly [bigint, bigint];
  pB: readonly [readonly [bigint, bigint], readonly [bigint, bigint]];
  pC: readonly [bigint, bigint];
}

/**
 * Encodes Groth16 proof in exact `snarkjs` / `ClaimVerifier.sol` coordinate order
 * (note: `pi_b` coordinates are swapped per BN254 EIP-197 G2 pairing convention).
 */
export function encodeGroth16ProofForSolidity(proof: {
  pi_a: readonly [string, string, ...string[]];
  pi_b: readonly [readonly [string, string], readonly [string, string], ...readonly (readonly string[])[]];
  pi_c: readonly [string, string, ...string[]];
}): Hex {
  const pA: [bigint, bigint] = [BigInt(proof.pi_a[0]), BigInt(proof.pi_a[1])];
  const pB: [[bigint, bigint], [bigint, bigint]] = [
    [BigInt(proof.pi_b[0][1]), BigInt(proof.pi_b[0][0])],
    [BigInt(proof.pi_b[1][1]), BigInt(proof.pi_b[1][0])],
  ];
  const pC: [bigint, bigint] = [BigInt(proof.pi_c[0]), BigInt(proof.pi_c[1])];

  return encodeAbiParameters(
    [
      { name: "pA", type: "uint256[2]" },
      { name: "pB", type: "uint256[2][2]" },
      { name: "pC", type: "uint256[2]" },
    ],
    [pA, pB, pC]
  );
}

export function decodeGroth16ProofForSolidity(encoded: Hex): SolidityProof {
  try {
    const [pA, pB, pC] = decodeAbiParameters(
      [
        { name: "pA", type: "uint256[2]" },
        { name: "pB", type: "uint256[2][2]" },
        { name: "pC", type: "uint256[2]" },
      ],
      encoded
    );
    return { pA, pB, pC };
  } catch {
    throw new SdkClientError("proof", { retryable: false });
  }
}

export async function runProverInWorker(
  workerFactory: () => Worker,
  request: ProverWorkerRequest,
  options?: {
    signal?: AbortSignal;
    onStage?: (stage: "loading" | "proving") => void;
  }
): Promise<{
  proofHex: Hex;
  publicSignals: bigint[];
}> {
  assertNotAborted(options?.signal);
  const worker = workerFactory();

  return new Promise((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      if (options?.signal) {
        options.signal.removeEventListener("abort", onAbort);
      }
      worker.onmessage = null;
      worker.onerror = null;
      try {
        worker.terminate();
      } catch {
        // Best-effort worker cleanup.
      }
    };

    const fail = (err: SdkClientError) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const onAbort = () => {
      fail(new SdkClientError("cancelled", { retryable: false }));
    };

    if (options?.signal) {
      if (options.signal.aborted) {
        onAbort();
        return;
      }
      options.signal.addEventListener("abort", onAbort, { once: true });
    }

    worker.onerror = () => {
      fail(new SdkClientError("proof", { retryable: false }));
    };

    worker.onmessage = (event: MessageEvent<ProverWorkerMessage>) => {
      const msg = event.data;
      if (!msg || msg.jobId !== request.jobId) return;
      if (msg.type === "progress") {
        options?.onStage?.(msg.stage);
        return;
      }
      if (msg.type === "error") {
        fail(new SdkClientError(msg.code, { retryable: false }));
        return;
      }
      if (msg.type === "result") {
        if (settled) return;
        settled = true;
        cleanup();
        try {
          if (!Array.isArray(msg.publicSignals) || msg.publicSignals.length !== 7) {
            reject(new SdkClientError("proof", { retryable: false }));
            return;
          }
          const proofHex = encodeGroth16ProofForSolidity(msg.proof);
          const publicSignals = msg.publicSignals.map((s) => BigInt(s));
          resolve({ proofHex, publicSignals });
        } catch {
          reject(new SdkClientError("proof", { retryable: false }));
        }
      }
    };

    worker.postMessage(request);
  });
}
