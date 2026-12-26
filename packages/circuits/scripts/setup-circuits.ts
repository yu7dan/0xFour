/**
 * Explicit one-time Groth16 dev/testnet setup script (`pnpm --filter @0xfour/circuits setup -- --confirm-setup`).
 * Separated from `build` so normal builds NEVER regenerate random proving keys or drift locked artifacts!
 *
 * WARNING: Deterministic dev/testnet ptau & phase-2 contribution are ONLY for local/BSC Testnet
 * testing and hackathon verification. Mainnet MUST use an auditable multi-party trusted setup ceremony.
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import * as snarkjs from "snarkjs";
import {
  ARTIFACTS_DIR,
  BUILD_DIR,
  cacheDir,
  DEFAULT_ZKEY_DOWNLOAD_URL,
  findCircomBinary,
  MANIFEST_PATH,
  pinnedZkeyCachePath,
  PKG_DIR,
  POSEIDON_OUT,
  readInstalledPkgVersion,
  renderPoseidon2Sol,
  renderVerifierSol,
  sha256File,
  VERIFIER_OUT,
  VK_PATH,
} from "./zkey-lib.js";

async function main() {
  const confirm = process.argv.includes("--confirm-setup") || process.env.ALLOW_SETUP_OVERWRITE === "1";
  const reuseExistingZkey = process.argv.includes("--export-from-existing-zkey");
  if (!confirm && !reuseExistingZkey) {
    throw new Error(
      "Refusing to run random Groth16 setup accidentally. Use `pnpm --filter @0xfour/circuits build` for deterministic builds, " +
        "or pass `-- --confirm-setup` (or `-- --export-from-existing-zkey`) intentionally."
    );
  }

  fs.mkdirSync(BUILD_DIR, { recursive: true });
  fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });

  const circomBin = findCircomBinary();
  const circomVersion = execFileSync(circomBin, ["--version"], { encoding: "utf8" }).trim();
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
  if (r1csInfo.nPubInputs !== 7 || r1csInfo.nOutputs !== 0) {
    throw new Error(`Expected 7 public inputs and 0 public outputs, got ${r1csInfo.nPubInputs}/${r1csInfo.nOutputs}`);
  }

  let power = 12;
  while (1 << power < constraints + Number(r1csInfo.nPubInputs) + 64) power++;

  const ptauCache = cacheDir();
  fs.mkdirSync(ptauCache, { recursive: true });
  const ptau0 = path.join(BUILD_DIR, `pot${power}_0000.ptau`);
  const ptau1 = path.join(BUILD_DIR, `pot${power}_0001.ptau`);
  const ptauFinal = path.join(ptauCache, `pot${power}_final.ptau`);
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

  if (!reuseExistingZkey) {
    await snarkjs.zKey.newZKey(r1csPath, ptauFinal, zkey0);
    await snarkjs.zKey.contribute(
      zkey0,
      zkeyFinal,
      "0xFour-v3-dev-testnet-phase2",
      "0xFour-V3-deterministic-dev-testnet-only-entropy-phase2"
    );
  } else if (!fs.existsSync(zkeyFinal)) {
    throw new Error(`--export-from-existing-zkey requires existing ${zkeyFinal}`);
  }

  const zkeyHash = sha256File(zkeyFinal);
  fs.copyFileSync(zkeyFinal, pinnedZkeyCachePath(zkeyHash));

  const vk = await snarkjs.zKey.exportVerificationKey(zkeyFinal);
  fs.writeFileSync(VK_PATH, JSON.stringify(vk, null, 2) + "\n");

  const templatePath = path.join(PKG_DIR, "node_modules/snarkjs/templates/verifier_groth16.sol.ejs");
  const rawSol = await snarkjs.zKey.exportSolidityVerifier(zkeyFinal, {
    groth16: fs.readFileSync(templatePath, "utf8"),
  });
  const verifierSol = renderVerifierSol(rawSol);
  fs.mkdirSync(path.dirname(VERIFIER_OUT), { recursive: true });
  fs.writeFileSync(VERIFIER_OUT, verifierSol);

  const poseidonSol = renderPoseidon2Sol();
  fs.mkdirSync(path.dirname(POSEIDON_OUT), { recursive: true });
  fs.writeFileSync(POSEIDON_OUT, poseidonSol);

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
    setup: {
      ceremony: "deterministic-dev-testnet-only-NOT-FOR-MAINNET",
      ptau: {
        power,
        file: `pot${power}_final.ptau`,
        sha256: sha256File(ptauFinal),
        phase1Source:
          "snarkjs powersOfTau.newAccumulator(bn128, 14) + single dev contribution + preparePhase2 (remote Hermez ptau returned HTTP 403)",
        contributionName: "0xFour-v3-dev-testnet-ptau-contribution",
      },
      phase2: {
        source: "snarkjs zKey.newZKey(claim.r1cs, pot14_final.ptau) + single dev zKey.contribute",
        contributionName: "0xFour-v3-dev-testnet-phase2",
        zkeyDownloadUrl: process.env.ZEROXFOUR_ZKEY_URL || DEFAULT_ZKEY_DOWNLOAD_URL,
      },
    },
    toolchain: {
      circom: circomVersion,
      node: process.version,
      snarkjs: readInstalledPkgVersion("snarkjs"),
      circomlib: readInstalledPkgVersion("circomlib"),
      circomlibjs: readInstalledPkgVersion("circomlibjs"),
    },
    hashes: {
      r1cs: sha256File(r1csPath),
      wasm: sha256File(wasmPath),
      ptau: sha256File(ptauFinal),
      zkey: zkeyHash,
      verificationKey: sha256File(VK_PATH),
      verifierSol: sha256File(VERIFIER_OUT),
      poseidon2BytecodeSol: sha256File(POSEIDON_OUT),
    },
  };
  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + "\n");
  console.log("Setup exported & manifest locked:", manifest.hashes);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
