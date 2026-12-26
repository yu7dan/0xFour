import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { poseidonContract } from "circomlibjs";

export const PKG_DIR = path.resolve(import.meta.dirname, "..");
export const REPO_ROOT = path.resolve(PKG_DIR, "../..");
export const BUILD_DIR = path.join(PKG_DIR, "build");
export const ARTIFACTS_DIR = path.join(PKG_DIR, "artifacts");
export const VECTORS_PATH = path.join(PKG_DIR, "vectors/claim-v1-vectors.json");
export const MANIFEST_PATH = path.join(ARTIFACTS_DIR, "claim-manifest.json");
export const VK_PATH = path.join(ARTIFACTS_DIR, "claim_verification_key.json");
export const VERIFIER_OUT = path.join(REPO_ROOT, "packages/contracts/src/verifiers/ClaimVerifier.sol");
export const POSEIDON_OUT = path.join(REPO_ROOT, "packages/contracts/src/libraries/Poseidon2Bytecode.sol");
export const DEFAULT_ZKEY_DOWNLOAD_URL =
  "https://github.com/yu7dan/0xFour/releases/download/circuits-v1/claim_final.zkey";

export interface ClaimManifest {
  circuit: string;
  protocolVersion: number;
  depth: number;
  publicSignalsOrder: string[];
  nConstraints: number;
  nPubInputs: number;
  nOutputs: number;
  setupSource: string;
  ptauPower: number;
  setup: {
    ceremony: string;
    ptau: {
      power: number;
      file: string;
      sha256: string;
      phase1Source: string;
      contributionName: string;
    };
    phase2: {
      source: string;
      contributionName: string;
      zkeyDownloadUrl: string;
    };
  };
  toolchain: {
    circom: string;
    node: string;
    snarkjs: string;
    circomlib: string;
    circomlibjs: string;
  };
  hashes: {
    r1cs: string;
    wasm: string;
    ptau: string;
    zkey: string;
    verificationKey: string;
    verifierSol: string;
    poseidon2BytecodeSol: string;
  };
}

export function sha256Buffer(buf: Buffer | Uint8Array | string): string {
  const hash = crypto.createHash("sha256");
  hash.update(buf);
  return `0x${hash.digest("hex")}`;
}

export function sha256File(filePath: string): string {
  return sha256Buffer(fs.readFileSync(filePath));
}

export function findCircomBinary(): string {
  const candidates = [
    process.env.CIRCOM_BIN,
    path.join(process.env.HOME || "", ".local/bin/circom"),
    "circom",
  ].filter(Boolean) as string[];
  for (const bin of candidates) {
    try {
      execFileSync(bin, ["--version"], { stdio: "pipe" });
      return bin;
    } catch {
      // try next
    }
  }
  throw new Error("circom binary not found; install circom 2.x or set CIRCOM_BIN");
}

export function readInstalledPkgVersion(pkgName: string): string {
  const pkgPath = path.join(PKG_DIR, "node_modules", pkgName, "package.json");
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { version: string };
  return pkg.version;
}

export function renderVerifierSol(rawSol: string): string {
  // Preserve original snarkjs GPL-3.0 SPDX license header verbatim!
  if (!/SPDX-License-Identifier:\s*GPL-3\.0/.test(rawSol)) {
    throw new Error("Unexpected snarkjs Groth16 template: missing GPL-3.0 SPDX header");
  }
  return rawSol
    .replace(/pragma solidity >=0\.7\.0 <0\.9\.0;/, "pragma solidity ^0.8.24;")
    .replace(/contract Groth16Verifier\b/, "contract ClaimVerifier");
}

export function renderPoseidon2Sol(): string {
  const poseidon2CreationCode: string = poseidonContract.createCode(2);
  return `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IPoseidon2
/// @notice Standard 2-input circomlib BN254 Poseidon contract interface.
interface IPoseidon2 {
    function poseidon(uint256[2] calldata input) external pure returns (uint256);
}

/// @title Poseidon2Bytecode
/// @notice Official circomlibjs Poseidon(2) creation bytecode (exact match with circomlib Poseidon(2)).
library Poseidon2Bytecode {
    function creationCode() internal pure returns (bytes memory) {
        return hex"${poseidon2CreationCode.replace(/^0x/, "")}";
    }

    function deploy() internal returns (address deployed) {
        bytes memory code = creationCode();
        assembly ("memory-safe") {
            deployed := create(0, add(code, 0x20), mload(code))
        }
        require(deployed != address(0), "Poseidon2: deploy failed");
    }
}
`;
}

export function cacheDir(): string {
  return process.env.ZEROXFOUR_CACHE_DIR || process.env.PTAU_CACHE_DIR || path.join(os.homedir(), ".cache/0xfour");
}

export function pinnedZkeyCachePath(zkeySha256: string): string {
  const hex = zkeySha256.replace(/^0x/, "").toLowerCase();
  return path.join(cacheDir(), `claim_final-${hex}.zkey`);
}

export function readLockedManifest(): ClaimManifest {
  if (!fs.existsSync(MANIFEST_PATH)) {
    throw new Error(`Missing locked manifest at ${MANIFEST_PATH}; run setup intentionally first.`);
  }
  return JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8")) as ClaimManifest;
}

/**
 * Resolves `build/claim_final.zkey` strictly matching `expectedSha256` without running random setup.
 * Lookup order:
 *  1. Existing `packages/circuits/build/claim_final.zkey`
 *  2. `ZEROXFOUR_ZKEY_PATH` local file override
 *  3. `~/.cache/0xfour/claim_final-<sha256>.zkey` hash-addressed cache
 *  4. `ZEROXFOUR_ZKEY_URL` or `downloadUrl` HTTP(S) fetch (verified before atomic move)
 */
export async function ensurePinnedZkey(expectedSha256: string, downloadUrl?: string): Promise<string> {
  fs.mkdirSync(BUILD_DIR, { recursive: true });
  const target = path.join(BUILD_DIR, "claim_final.zkey");
  const expected = expectedSha256.toLowerCase();

  if (fs.existsSync(target)) {
    const actual = sha256File(target).toLowerCase();
    if (actual === expected) {
      return target;
    }
    throw new Error(
      `Existing build/claim_final.zkey SHA-256 mismatch (expected ${expected}, got ${actual}). Remove stale zkey or run fetch:zkey.`
    );
  }

  const localCandidates = [
    process.env.ZEROXFOUR_ZKEY_PATH,
    pinnedZkeyCachePath(expected),
  ].filter(Boolean) as string[];

  for (const src of localCandidates) {
    if (fs.existsSync(src)) {
      const actual = sha256File(src).toLowerCase();
      if (actual !== expected) {
        throw new Error(`Local zkey candidate ${src} SHA-256 mismatch (expected ${expected}, got ${actual})`);
      }
      fs.copyFileSync(src, target);
      return target;
    }
  }

  const url = process.env.ZEROXFOUR_ZKEY_URL || downloadUrl || DEFAULT_ZKEY_DOWNLOAD_URL;
  if (!url) {
    throw new Error(`Cannot locate pinned zkey ${expected}: not in build/, local cache, or ZKEY URL.`);
  }

  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to fetch pinned zkey from ${url}: HTTP ${res.status}`);
  }
  const bytes = Buffer.from(await res.arrayBuffer());
  const actual = sha256Buffer(bytes).toLowerCase();
  if (actual !== expected) {
    throw new Error(`Downloaded zkey from ${url} failed SHA-256 verification (expected ${expected}, got ${actual})`);
  }

  fs.mkdirSync(cacheDir(), { recursive: true });
  const cached = pinnedZkeyCachePath(expected);
  const tmp = `${target}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, bytes);
  fs.renameSync(tmp, target);
  if (!fs.existsSync(cached)) {
    fs.copyFileSync(target, cached);
  }
  return target;
}
