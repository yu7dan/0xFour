/**
 * Deterministic circuit build & artifact integrity verification (`pnpm --filter @0xfour/circuits build`).
 * - Compiles `circuits/claim.circom` with `circom --O2 --inspect` (0 warnings required)
 * - Verifies compiled `claim.r1cs` and `claim.wasm` match locked `artifacts/claim-manifest.json`
 * - Resolves hash-pinned `build/claim_final.zkey` (NEVER runs random Groth16 setup!)
 * - Re-derives verification key, `ClaimVerifier.sol` (GPL-3.0), and `Poseidon2Bytecode.sol` in memory
 *   and verifies byte-for-byte equality with committed locked artifacts!
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import * as snarkjs from "snarkjs";
import {
  BUILD_DIR,
  ensurePinnedZkey,
  findCircomBinary,
  PKG_DIR,
  POSEIDON_OUT,
  readLockedManifest,
  renderPoseidon2Sol,
  renderVerifierSol,
  sha256Buffer,
  sha256File,
  VERIFIER_OUT,
  VK_PATH,
} from "./zkey-lib.js";

async function main() {
  fs.mkdirSync(BUILD_DIR, { recursive: true });
  const manifest = readLockedManifest();

  const circomBin = findCircomBinary();
  const circomVersion = execFileSync(circomBin, ["--version"], { encoding: "utf8" }).trim();
  console.log(`Using ${circomVersion} (${circomBin})`);

  const circuitPath = path.join(PKG_DIR, "circuits/claim.circom");
  const comp = spawnSync(
    circomBin,
    [circuitPath, "--O2", "--r1cs", "--wasm", "--sym", "--inspect", "-o", BUILD_DIR],
    { encoding: "utf8", cwd: PKG_DIR }
  );
  const compileCombined = `${comp.stdout ?? ""}\n${comp.stderr ?? ""}`;
  console.log(compileCombined);
  if (comp.status !== 0) {
    throw new Error(`circom failed with exit code ${comp.status}:\n${compileCombined}`);
  }
  if (/warning/i.test(compileCombined)) {
    throw new Error(`Circom --inspect reported unexplained warnings:\n${compileCombined}`);
  }

  const r1csPath = path.join(BUILD_DIR, "claim.r1cs");
  const wasmPath = path.join(BUILD_DIR, "claim_js/claim.wasm");
  const r1csInfo = await snarkjs.r1cs.info(r1csPath);
  const constraints = Number(r1csInfo.nConstraints);
  console.log(`claim.r1cs constraints=${constraints}, pubInputs=${r1csInfo.nPubInputs}, pubOutputs=${r1csInfo.nOutputs}`);

  assert.equal(constraints, manifest.nConstraints, "Constraint count drift vs locked manifest");
  assert.equal(Number(r1csInfo.nPubInputs), manifest.nPubInputs, "Public input count drift vs locked manifest");
  assert.equal(Number(r1csInfo.nOutputs), manifest.nOutputs, "Public output count drift vs locked manifest");
  assert.equal(sha256File(r1csPath), manifest.hashes.r1cs, "claim.r1cs SHA-256 drift vs locked manifest");
  assert.equal(sha256File(wasmPath), manifest.hashes.wasm, "claim.wasm SHA-256 drift vs locked manifest");

  // Resolve hash-pinned zkey (cache or release URL) without regenerating setup!
  const zkeyPath = await ensurePinnedZkey(
    manifest.hashes.zkey,
    manifest.setup?.phase2?.zkeyDownloadUrl
  );
  assert.equal(sha256File(zkeyPath), manifest.hashes.zkey, "claim_final.zkey SHA-256 mismatch");

  // Re-export VK, ClaimVerifier.sol, and Poseidon2Bytecode.sol in memory and assert exact byte-for-byte lock!
  const derivedVk = JSON.stringify(await snarkjs.zKey.exportVerificationKey(zkeyPath), null, 2) + "\n";
  const committedVk = fs.readFileSync(VK_PATH, "utf8");
  assert.equal(sha256Buffer(derivedVk), manifest.hashes.verificationKey, "Derived VK hash mismatch");
  assert.equal(committedVk, derivedVk, "Committed artifacts/claim_verification_key.json drifted from pinned zkey");

  const templatePath = path.join(PKG_DIR, "node_modules/snarkjs/templates/verifier_groth16.sol.ejs");
  const rawSol = await snarkjs.zKey.exportSolidityVerifier(zkeyPath, {
    groth16: fs.readFileSync(templatePath, "utf8"),
  });
  const derivedVerifier = renderVerifierSol(rawSol);
  const committedVerifier = fs.readFileSync(VERIFIER_OUT, "utf8");
  assert.match(committedVerifier, /SPDX-License-Identifier:\s*GPL-3\.0/, "ClaimVerifier.sol must retain GPL-3.0 SPDX");
  assert.equal(sha256Buffer(derivedVerifier), manifest.hashes.verifierSol, "Derived ClaimVerifier.sol hash mismatch");
  assert.equal(committedVerifier, derivedVerifier, "Committed ClaimVerifier.sol drifted from pinned zkey");

  const derivedPoseidon = renderPoseidon2Sol();
  const committedPoseidon = fs.readFileSync(POSEIDON_OUT, "utf8");
  assert.equal(
    sha256Buffer(derivedPoseidon),
    manifest.hashes.poseidon2BytecodeSol,
    "Derived Poseidon2Bytecode.sol hash mismatch"
  );
  assert.equal(committedPoseidon, derivedPoseidon, "Committed Poseidon2Bytecode.sol drifted");

  console.log("Deterministic circuit build & full artifact lock verified 100%!");
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
