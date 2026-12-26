/**
 * Compiles `circuits/claim.circom` with `circom --inspect`, runs deterministic dev/testnet Groth16 setup,
 * exports `ClaimVerifier.sol` and `Poseidon2Bytecode.sol` into `packages/contracts`, and locks
 * SHA-256 artifact digests in `artifacts/claim-manifest.json`.
 *
 * WARNING: Deterministic dev/testnet ptau & phase-2 contribution are ONLY for local/BSC Testnet
 * testing and hackathon verification. Mainnet MUST use an auditable multi-party trusted setup ceremony.
 */
import crypto from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as snarkjs from "snarkjs";
import { poseidonContract } from "circomlibjs";

const PKG_DIR = path.resolve(import.meta.dirname, "..");
const REPO_ROOT = path.resolve(PKG_DIR, "../..");
const BUILD_DIR = path.join(PKG_DIR, "build");
const ARTIFACTS_DIR = path.join(PKG_DIR, "artifacts");
const VERIFIER_OUT = path.join(REPO_ROOT, "packages/contracts/src/verifiers/ClaimVerifier.sol");
const POSEIDON_OUT = path.join(REPO_ROOT, "packages/contracts/src/libraries/Poseidon2Bytecode.sol");

function sha256File(filePath: string): string {
  const hash = crypto.createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return `0x${hash.digest("hex")}`;
}

function findCircomBinary(): string {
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

async function main() {
  fs.mkdirSync(BUILD_DIR, { recursive: true });
  fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });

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
  if (r1csInfo.nPubInputs !== 7 || r1csInfo.nOutputs !== 0) {
    throw new Error(`Expected 7 public inputs and 0 public outputs, got ${r1csInfo.nPubInputs}/${r1csInfo.nOutputs}`);
  }

  // Pick smallest power of 2 >= constraints + pubInputs + 64 (Groth16 domain size).
  let power = 12;
  while (1 << power < constraints + Number(r1csInfo.nPubInputs) + 64) power++;
  console.log(`Selected deterministic dev/testnet Powers of Tau power=${power} (2^${power} = ${1 << power})`);

  const ptauCacheDir = process.env.PTAU_CACHE_DIR || path.join(os.homedir(), ".cache/0xfour");
  fs.mkdirSync(ptauCacheDir, { recursive: true });
  const ptau0 = path.join(BUILD_DIR, `pot${power}_0000.ptau`);
  const ptau1 = path.join(BUILD_DIR, `pot${power}_0001.ptau`);
  const ptauFinal = path.join(ptauCacheDir, `pot${power}_final.ptau`);
  const zkey0 = path.join(BUILD_DIR, "claim_0000.zkey");
  const zkeyFinal = path.join(BUILD_DIR, "claim_final.zkey");

  if (!fs.existsSync(ptauFinal)) {
    await snarkjs.powersOfTau.newAccumulator(
      await snarkjs.curves.getCurveFromName("bn128"),
      power,
      ptau0
    );
    await snarkjs.powersOfTau.contribute(
      ptau0,
      ptau1,
      "0xFour-v3-dev-testnet-ptau-contribution",
      "0xFour-V3-deterministic-dev-testnet-only-entropy-ptau"
    );
    await snarkjs.powersOfTau.preparePhase2(ptau1, ptauFinal);
  }

  // Always rebuild zkey fresh from current r1cs.
  await snarkjs.zKey.newZKey(r1csPath, ptauFinal, zkey0);
  await snarkjs.zKey.contribute(
    zkey0,
    zkeyFinal,
    "0xFour-v3-dev-testnet-phase2",
    "0xFour-V3-deterministic-dev-testnet-only-entropy-phase2"
  );

  const vk = await snarkjs.zKey.exportVerificationKey(zkeyFinal);
  const vkPath = path.join(ARTIFACTS_DIR, "claim_verification_key.json");
  fs.writeFileSync(vkPath, JSON.stringify(vk, null, 2) + "\n");

  // Export Solidity Groth16 verifier cleanly into packages/contracts/src/verifiers/ClaimVerifier.sol.
  const templatePath = path.join(
    PKG_DIR,
    "node_modules/snarkjs/templates/verifier_groth16.sol.ejs"
  );
  const rawSol = await snarkjs.zKey.exportSolidityVerifier(zkeyFinal, {
    groth16: fs.readFileSync(templatePath, "utf8"),
  });
  const normalizedSol = rawSol
    .replace(/\/\/ SPDX-License-Identifier:[^\n]*\n/, "// SPDX-License-Identifier: MIT\n")
    .replace(/pragma solidity >=0\.7\.0 <0\.9\.0;/, "pragma solidity ^0.8.24;")
    .replace(/contract Groth16Verifier\b/, "contract ClaimVerifier");
  fs.mkdirSync(path.dirname(VERIFIER_OUT), { recursive: true });
  fs.writeFileSync(VERIFIER_OUT, normalizedSol);

  // Export official circomlibjs Poseidon(2) creation bytecode helper for Solidity.
  const poseidon2CreationCode: string = poseidonContract.createCode(2);
  const poseidonSol = `// SPDX-License-Identifier: MIT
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
  fs.mkdirSync(path.dirname(POSEIDON_OUT), { recursive: true });
  fs.writeFileSync(POSEIDON_OUT, poseidonSol);

  const pkgJson = JSON.parse(fs.readFileSync(path.join(PKG_DIR, "package.json"), "utf8"));
  const manifest = {
    circuit: "ZeroXFourClaimV1",
    protocolVersion: 1,
    depth: 12,
    publicSignalsOrder: [
      "finalRoot",
      "D_L",
      "nullifier",
      "tier",
      "recipient",
      "relayerPacked",
      "bind",
    ],
    nConstraints: constraints,
    nPubInputs: r1csInfo.nPubInputs,
    nOutputs: r1csInfo.nOutputs,
    setupSource: "deterministic-dev-testnet-only-NOT-FOR-MAINNET",
    ptauPower: power,
    toolchain: {
      circom: circomVersion,
      snarkjs: pkgJson.dependencies.snarkjs,
      circomlib: pkgJson.dependencies.circomlib,
      circomlibjs: pkgJson.dependencies.circomlibjs,
    },
    hashes: {
      r1cs: sha256File(r1csPath),
      wasm: sha256File(wasmPath),
      zkey: sha256File(zkeyFinal),
      verificationKey: sha256File(vkPath),
      verifierSol: sha256File(VERIFIER_OUT),
      poseidon2BytecodeSol: sha256File(POSEIDON_OUT),
    },
  };
  fs.writeFileSync(path.join(ARTIFACTS_DIR, "claim-manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  console.log("Built circuits & updated manifest:", manifest.hashes);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
