import type { Hex } from "viem";
import { SdkClientError, assertNotAborted } from "./errors.js";

export interface VerifiedCircuitManifest {
  circuit: string;
  protocolVersion: number;
  depth: number;
  publicSignalsOrder: readonly string[];
  nConstraints: number;
  nPubInputs: number;
  nOutputs: number;
  hashes: {
    r1cs?: Hex;
    wasm: Hex;
    zkey: Hex;
    verificationKey: Hex;
  };
  assets?: {
    wasmUri?: string;
    zkeyUri?: string;
    vkUri?: string;
  };
  setup?: {
    phase2?: {
      zkeyDownloadUrl?: string;
    };
  };
  /** Base URL derived from manifest.uri for resolving sibling artifacts when assets URIs are omitted. */
  baseUri: string;
}

export async function sha256Hex(bytes: Uint8Array): Promise<Hex> {
  if (typeof globalThis.crypto === "undefined" || !globalThis.crypto.subtle) {
    throw new SdkClientError("assetMismatch", { retryable: false });
  }
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes as BufferSource);
  const arr = new Uint8Array(digest);
  let hex = "0x";
  for (let i = 0; i < arr.length; i++) {
    hex += arr[i]!.toString(16).padStart(2, "0");
  }
  return hex as Hex;
}

export function normalizeHexHash(value: string): string {
  return value.trim().toLowerCase();
}

export function resolveSiblingUri(manifestUri: string, filename: string): string {
  const slashIdx = manifestUri.lastIndexOf("/");
  if (slashIdx < 0) return filename;
  return `${manifestUri.slice(0, slashIdx + 1)}${filename}`;
}

export async function fetchAndVerifyManifest(
  manifestConfig: { uri: string; sha256: Hex },
  fetchFn: typeof fetch = globalThis.fetch,
  signal?: AbortSignal
): Promise<VerifiedCircuitManifest> {
  assertNotAborted(signal);
  if (!manifestConfig.uri || !/^0x[0-9a-fA-F]{64}$/.test(manifestConfig.sha256)) {
    throw new SdkClientError("assetMismatch", { retryable: false });
  }

  let res: Response;
  try {
    res = await fetchFn(manifestConfig.uri, { signal });
  } catch (err) {
    assertNotAborted(signal);
    throw new SdkClientError("assetMismatch", { retryable: true });
  }
  if (!res.ok) {
    throw new SdkClientError("assetMismatch", { retryable: res.status >= 500 });
  }

  const rawBytes = new Uint8Array(await res.arrayBuffer());
  const actualHash = await sha256Hex(rawBytes);
  if (normalizeHexHash(actualHash) !== normalizeHexHash(manifestConfig.sha256)) {
    throw new SdkClientError("assetMismatch", { retryable: false });
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(rawBytes));
  } catch {
    throw new SdkClientError("assetMismatch", { retryable: false });
  }

  if (typeof parsed !== "object" || parsed === null) {
    throw new SdkClientError("assetMismatch", { retryable: false });
  }
  const obj = parsed as Record<string, unknown>;
  const hashes = obj.hashes as Record<string, unknown> | undefined;
  if (
    obj.circuit !== "ZeroXFourClaimV1" ||
    obj.protocolVersion !== 1 ||
    obj.depth !== 12 ||
    obj.nPubInputs !== 7 ||
    obj.nOutputs !== 0 ||
    !hashes ||
    typeof hashes.wasm !== "string" ||
    typeof hashes.zkey !== "string" ||
    typeof hashes.verificationKey !== "string"
  ) {
    throw new SdkClientError("assetMismatch", { retryable: false });
  }

  const slashIdx = manifestConfig.uri.lastIndexOf("/");
  const baseUri = slashIdx >= 0 ? manifestConfig.uri.slice(0, slashIdx + 1) : "";

  return {
    circuit: obj.circuit,
    protocolVersion: obj.protocolVersion,
    depth: obj.depth,
    publicSignalsOrder: Array.isArray(obj.publicSignalsOrder)
      ? (obj.publicSignalsOrder as string[])
      : ["finalRoot", "D_L", "nullifier", "tier", "recipient", "relayerPacked", "bind"],
    nConstraints: typeof obj.nConstraints === "number" ? obj.nConstraints : 0,
    nPubInputs: 7,
    nOutputs: 0,
    hashes: {
      r1cs: typeof hashes.r1cs === "string" ? (hashes.r1cs as Hex) : undefined,
      wasm: hashes.wasm as Hex,
      zkey: hashes.zkey as Hex,
      verificationKey: hashes.verificationKey as Hex,
    },
    assets: typeof obj.assets === "object" && obj.assets !== null ? (obj.assets as VerifiedCircuitManifest["assets"]) : undefined,
    setup: typeof obj.setup === "object" && obj.setup !== null ? (obj.setup as VerifiedCircuitManifest["setup"]) : undefined,
    baseUri,
  };
}
