import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import * as snarkjs from "snarkjs";
import { buildPoseidon } from "circomlibjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)));
const BUILD = path.join(ROOT, "build");
const SOL_OUT = path.resolve(
  ROOT,
  "../openfour-docs/developer/startup/contracts/verifiers/EligibilityGroth16Verifier.sol",
);

// Rebuilding the demo circuit changes the keys paired with the deployed verifier.
const deploymentDir = path.join(path.resolve(ROOT, ".."), "deployments");
if (
  ["testnet.pending", "testnet-transactions", "bsc-testnet.json"].some((name) =>
    fs.existsSync(path.join(deploymentDir, name)),
  )
)
  throw Error(
    "Preserving BSC testnet proving files. Build demo circuits in a clean checkout.",
  );

fs.mkdirSync(BUILD, { recursive: true });
fs.mkdirSync(path.dirname(SOL_OUT), { recursive: true });

// 1. Compile circuit via circom2 (or circom)
console.log("[1/5] Compiling eligibility.circom ...");
const circomBin = fs.existsSync(path.join(ROOT, "node_modules/.bin/circom2"))
  ? path.join(ROOT, "node_modules/.bin/circom2")
  : "circom";
execFileSync(
  circomBin,
  ["eligibility.circom", "--r1cs", "--wasm", "--sym", "-o", BUILD],
  { stdio: "inherit", cwd: ROOT },
);

const r1csPath = path.join(BUILD, "eligibility.r1cs");
const wasmPath = path.join(BUILD, "eligibility_js/eligibility.wasm");
const ptauFinal = path.join(BUILD, "demo_pot14.ptau");
const zkey0 = path.join(BUILD, "eligibility_0000.zkey");
const zkeyFinal = path.join(BUILD, "eligibility_final.zkey");
const vkeyPath = path.join(BUILD, "verification_key.json");

// Isolated demo only. No claim of a production trusted setup.
const snarkjsBin = path.join(ROOT, "node_modules/.bin/snarkjs");
function cli(...args) {
  execFileSync(snarkjsBin, args, { stdio: "inherit", cwd: ROOT });
}
function contribute(...args) {
  execFileSync(snarkjsBin, args, {
    cwd: ROOT,
    input: randomBytes(64).toString("hex") + "\n",
    stdio: ["pipe", "inherit", "inherit"],
  });
}
if (!fs.existsSync(ptauFinal)) {
  const p0 = path.join(BUILD, "pot14_0000.ptau"),
    p1 = path.join(BUILD, "pot14_0001.ptau");
  console.log("[2/5] Generating local demonstration parameters ...");
  cli("powersoftau", "new", "bn128", "14", p0);
  contribute("powersoftau", "contribute", p0, p1, "--name=0xFour demo");
  cli("powersoftau", "prepare", "phase2", p1, ptauFinal + ".tmp");
  fs.renameSync(ptauFinal + ".tmp", ptauFinal);
}
console.log("[3/5] Running Groth16 setup ...");
cli("groth16", "setup", r1csPath, ptauFinal, zkey0);
contribute("zkey", "contribute", zkey0, zkeyFinal, "--name=0xFour demo");
cli("zkey", "export", "verificationkey", zkeyFinal, vkeyPath);
const vKey = JSON.parse(fs.readFileSync(vkeyPath, "utf8"));
console.log("[4/5] Exporting verifier ...");
cli("zkey", "export", "solidityverifier", zkeyFinal, SOL_OUT);
let solCode = fs.readFileSync(SOL_OUT, "utf8");
solCode = solCode
  .replace(/pragma solidity >=0\.7\.0 <0\.9\.0;/, "pragma solidity ^0.8.20;")
  .replace(/contract Groth16Verifier/, "contract EligibilityGroth16Verifier");
fs.writeFileSync(SOL_OUT, solCode);

// 5. Smoke-test real witness generation + Groth16 proof + verification
console.log(
  "[5/5] Smoke-testing real Poseidon Merkle + Groth16 prove/verify ...",
);
const poseidon = await buildPoseidon();
const F = poseidon.F;
const H1 = (x) => F.toObject(poseidon([BigInt(x)]));
const H2 = (a, b) => F.toObject(poseidon([BigInt(a), BigInt(b)]));

const LEVELS = 12;
const zeros = [0n];
for (let i = 0; i < LEVELS; i++) zeros.push(H2(zeros[i], zeros[i]));

const secret = 123456789012345678901234567890n;
const leaf = H1(secret);
const pathElements = [];
const pathIndices = [];
let cur = leaf;
for (let i = 0; i < LEVELS; i++) {
  pathElements.push(zeros[i].toString());
  pathIndices.push(0);
  cur = H2(cur, zeros[i]);
}
const merkleRoot = cur;
const tokenAddress = BigInt("0x1111111111111111111111111111111111111111");
const recipientBinding = BigInt("0x2222222222222222222222222222222222222222");
const nullifierHash = H2(secret, tokenAddress);

const t0 = Date.now();
const { proof, publicSignals } = await snarkjs.groth16.fullProve(
  {
    merkleRoot: merkleRoot.toString(),
    tokenAddress: tokenAddress.toString(),
    nullifierHash: nullifierHash.toString(),
    recipientBinding: recipientBinding.toString(),
    identitySecret: secret.toString(),
    pathElements,
    pathIndices,
  },
  wasmPath,
  zkeyFinal,
);
const proveMs = Date.now() - t0;
const valid = await snarkjs.groth16.verify(vKey, publicSignals, proof);
if (!valid) throw new Error("Groth16 smoke verification failed!");

console.log(`SUCCESS! Proof generated in ${proveMs}ms, verified=${valid}`);
console.log("Public signals order:", publicSignals);
process.exit(0);
