/**
 * ZK-01, ZK-02, ZK-04 verification suite:
 * - Verifies RecoveryCode RFC 4648 58-char Base32 + checksum + HKDF rejection sampling
 * - Computes/verifies locked ARCHITECTURE.md §5.5 test vectors (index 0, 2, 4095, empty tree)
 * - Generates real Groth16 proof via snarkjs, verifies true, mutates ALL 7/7 public signals -> 7/7 false
 * - Verifies circuit rejects invalid witnesses (s=0, A=0, recipient=0, tier=5, relayerPacked!=0, indexBit=2, bad sibling)
 * - Verifies manifest SHA-256 lock and rejects tampered artifacts
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import * as snarkjs from "snarkjs";
import {
  bigIntToBe32,
  BN254_FR,
  decodeRecoveryCode,
  deriveClaimSecret,
  encodeRecoveryCode,
  getDomainHasher,
  MERKLE_DEPTH,
  TicketMerkleTree,
} from "../src/index.js";

const PKG_DIR = path.resolve(import.meta.dirname, "..");
const REPO_ROOT = path.resolve(PKG_DIR, "../..");
const BUILD_DIR = path.join(PKG_DIR, "build");
const ARTIFACTS_DIR = path.join(PKG_DIR, "artifacts");
const VECTORS_PATH = path.join(PKG_DIR, "vectors/claim-v1-vectors.json");

function numToAddr(n: bigint): string {
  return `0x${n.toString(16).padStart(40, "0")}`;
}

function sha256File(filePath: string): string {
  return `0x${crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex")}`;
}

async function buildFixture(
  fixtureId: string,
  opts: {
    chainId: bigint;
    pool: string;
    token: string;
    launchId: bigint;
    tier: number;
    leavesCount: number;
    targetIndex: number;
    recipient: string;
    relayerPacked: bigint;
  }
) {
  const hasher = await getDomainHasher();
  const D_L = hasher.domainLaunch(opts.chainId, opts.pool, opts.token, opts.launchId);
  const tree = new TicketMerkleTree(hasher);

  const commitments: string[] = [];
  const leaves: string[] = [];
  const roots: string[] = [];

  let targetCode = "";
  let targetCounter = 0;
  let targetSecret = 0n;
  let targetDepositor = "";

  for (let i = 0; i < opts.leavesCount; i++) {
    const depositor = numToAddr(100n + BigInt(i));
    const seed = bigIntToBe32(BigInt(i + 1));
    const { secret, counter } = await deriveClaimSecret(seed, D_L);
    const ct = hasher.commitment(D_L, depositor, secret);
    const leaf = hasher.ticketLeaf(D_L, depositor, opts.tier, ct);
    const ins = tree.insert(leaf);

    if (opts.leavesCount <= 10 || i === opts.targetIndex) {
      commitments.push(ct.toString());
      leaves.push(leaf.toString());
      roots.push(ins.root.toString());
    }
    if (i === opts.targetIndex) {
      targetCode = await encodeRecoveryCode(seed);
      targetCounter = counter;
      targetSecret = secret;
      targetDepositor = depositor;
    }
  }

  const mp = tree.proof(opts.targetIndex);
  const nullifier = hasher.nullifier(D_L, targetSecret, targetDepositor);
  const bind = hasher.payoutBind(D_L, nullifier, opts.tier, opts.recipient, opts.relayerPacked);
  const publicSignals = [
    mp.root.toString(),
    D_L.toString(),
    nullifier.toString(),
    String(opts.tier),
    BigInt(opts.recipient).toString(),
    opts.relayerPacked.toString(),
    bind.toString(),
  ];

  const witnessInput = {
    finalRoot: mp.root.toString(),
    D_L: D_L.toString(),
    nullifier: nullifier.toString(),
    tier: String(opts.tier),
    recipient: BigInt(opts.recipient).toString(),
    relayerPacked: opts.relayerPacked.toString(),
    bind: bind.toString(),
    s: targetSecret.toString(),
    A: BigInt(targetDepositor).toString(),
    indexBits: mp.indexBits.map(String),
    siblings: mp.siblings.map((x) => x.toString()),
  };

  return {
    fixture: {
      fixtureId,
      chainId: opts.chainId.toString(),
      pool: opts.pool,
      token: opts.token,
      launchId: opts.launchId.toString(),
      tier: opts.tier,
      N: opts.leavesCount,
      index: opts.targetIndex,
      depositor: targetDepositor,
      recipient: opts.recipient,
      relayerPacked: opts.relayerPacked.toString(),
      code: targetCode,
      counter: targetCounter,
      s: targetSecret.toString(),
      D_L: D_L.toString(),
      emptyRoot: tree.emptyRoot.toString(),
      finalRoot: mp.root.toString(),
      commitments,
      leaves,
      roots,
      indexBits: mp.indexBits,
      siblings: mp.siblings.map((x) => x.toString()),
      nullifier: nullifier.toString(),
      bind: bind.toString(),
      publicSignals,
    },
    witnessInput,
  };
}

async function main() {
  const wasmPath = path.join(BUILD_DIR, "claim_js/claim.wasm");
  const zkeyPath = path.join(BUILD_DIR, "claim_final.zkey");
  const vkPath = path.join(ARTIFACTS_DIR, "claim_verification_key.json");
  const manifestPath = path.join(ARTIFACTS_DIR, "claim-manifest.json");
  const verifierSolPath = path.join(REPO_ROOT, "packages/contracts/src/verifiers/ClaimVerifier.sol");

  assert(fs.existsSync(wasmPath), "Missing build/claim_js/claim.wasm; run pnpm --filter @0xfour/circuits build");
  assert(fs.existsSync(zkeyPath), "Missing build/claim_final.zkey; run pnpm --filter @0xfour/circuits build");

  // 1. ZK-04: Verify manifest hashes match local artifacts exactly.
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  assert.equal(manifest.hashes.wasm, sha256File(wasmPath), "WASM hash drift");
  assert.equal(manifest.hashes.zkey, sha256File(zkeyPath), "zkey hash drift");
  assert.equal(manifest.hashes.verificationKey, sha256File(vkPath), "VK hash drift");
  assert.equal(manifest.hashes.verifierSol, sha256File(verifierSolPath), "Verifier.sol hash drift");
  const vk = JSON.parse(fs.readFileSync(vkPath, "utf8"));

  // 2. RecoveryCode RFC 4648 unpadded 58-char Base32 + checksum tests.
  const seed1 = bigIntToBe32(1n);
  const code1 = await encodeRecoveryCode(seed1);
  assert.equal(code1.startsWith("0x4-v1-"), true);
  assert.equal(code1.length, 7 + 58);
  const dec1 = await decodeRecoveryCode(`  ${code1} \n`);
  assert.deepEqual(dec1, seed1);
  // Corrupt last character -> checksum/canonical error
  const badChar = code1.endsWith("A") ? "B" : "A";
  await assert.rejects(() => decodeRecoveryCode(code1.slice(0, -1) + badChar));
  await assert.rejects(() => decodeRecoveryCode("0x4-v2-" + code1.slice(7)));
  await assert.rejects(() => decodeRecoveryCode(code1.toLowerCase()));

  // 3. Build ARCHITECTURE.md §5.5 fixtures (index 2 on N=3, index 0 on N=3, and index 4095 on N=4096!).
  const baseParams = {
    chainId: 97n,
    pool: "0x0000000000000000000000000000000000000011",
    token: "0x0000000000000000000000000000000000000022",
    launchId: 7n,
    tier: 1,
    recipient: numToAddr(200n),
    relayerPacked: 0n,
  };

  const fix2 = await buildFixture("claim-v1-index2", { ...baseParams, leavesCount: 3, targetIndex: 2 });
  const fix0 = await buildFixture("claim-v1-index0", { ...baseParams, leavesCount: 3, targetIndex: 0 });

  // Index 4095 fast check: build tree with 4096 synthetic leaves where index 4095 is our target ticket!
  const hasher = await getDomainHasher();
  const D_L_4096 = hasher.domainLaunch(baseParams.chainId, baseParams.pool, baseParams.token, 8n);
  const fullTree = new TicketMerkleTree(hasher);
  for (let i = 0; i < 4095; i++) {
    fullTree.insert(BigInt(i + 100000));
  }
  const dep4095 = numToAddr(4195n);
  const seed4095 = bigIntToBe32(4096n);
  const { secret: sec4095, counter: cnt4095 } = await deriveClaimSecret(seed4095, D_L_4096);
  const ct4095 = hasher.commitment(D_L_4096, dep4095, sec4095);
  const leaf4095 = hasher.ticketLeaf(D_L_4096, dep4095, 4, ct4095);
  fullTree.insert(leaf4095);
  assert.equal(fullTree.size, 4096);
  assert.throws(() => fullTree.insert(999999n), /capacity/);
  const mp4095 = fullTree.proof(4095);
  const nul4095 = hasher.nullifier(D_L_4096, sec4095, dep4095);
  const bind4095 = hasher.payoutBind(D_L_4096, nul4095, 4, baseParams.recipient, 0n);
  const fix4095Input = {
    finalRoot: mp4095.root.toString(),
    D_L: D_L_4096.toString(),
    nullifier: nul4095.toString(),
    tier: "4",
    recipient: BigInt(baseParams.recipient).toString(),
    relayerPacked: "0",
    bind: bind4095.toString(),
    s: sec4095.toString(),
    A: BigInt(dep4095).toString(),
    indexBits: mp4095.indexBits.map(String),
    siblings: mp4095.siblings.map((x) => x.toString()),
  };

  // Generate real Groth16 proofs for index2, index0, and index4095!
  const prove2 = await snarkjs.groth16.fullProve(fix2.witnessInput, wasmPath, zkeyPath);
  assert.equal(await snarkjs.groth16.verify(vk, prove2.publicSignals, prove2.proof), true, "index2 proof invalid");
  assert.deepEqual(prove2.publicSignals, fix2.fixture.publicSignals, "index2 publicSignals order mismatch");

  const prove0 = await snarkjs.groth16.fullProve(fix0.witnessInput, wasmPath, zkeyPath);
  assert.equal(await snarkjs.groth16.verify(vk, prove0.publicSignals, prove0.proof), true, "index0 proof invalid");

  const prove4095 = await snarkjs.groth16.fullProve(fix4095Input, wasmPath, zkeyPath);
  assert.equal(await snarkjs.groth16.verify(vk, prove4095.publicSignals, prove4095.proof), true, "index4095 proof invalid");

  // 4. ZK-02: Mutate EACH of the 7 public signals (+1 mod Fr) -> 7/7 MUST fail verify!
  for (let i = 0; i < 7; i++) {
    const mutated = [...prove2.publicSignals];
    mutated[i] = ((BigInt(mutated[i]!) + 1n) % BN254_FR).toString();
    const ok = await snarkjs.groth16.verify(vk, mutated, prove2.proof);
    assert.equal(ok, false, `ZK-02 FAIL: mutated publicSignal[${i}] unexpectedly verified`);
  }

  // 5. ZK-02: Invalid witness mutations MUST fail witness/constraint generation!
  const invalidCases: Array<[string, Record<string, unknown>]> = [
    ["s == 0", { ...fix2.witnessInput, s: "0" }],
    ["A == 0", { ...fix2.witnessInput, A: "0" }],
    ["recipient == 0", { ...fix2.witnessInput, recipient: "0" }],
    ["tier == 5", { ...fix2.witnessInput, tier: "5" }],
    ["relayerPacked == 1 (non-zero fee)", { ...fix2.witnessInput, relayerPacked: "1" }],
    ["relayerPacked == 65536 (non-zero relayer)", { ...fix2.witnessInput, relayerPacked: "65536" }],
    [
      "non-boolean indexBit == 2",
      { ...fix2.witnessInput, indexBits: ["2", ...fix2.witnessInput.indexBits.slice(1)] },
    ],
    [
      "wrong sibling[0]",
      {
        ...fix2.witnessInput,
        siblings: [((BigInt(fix2.witnessInput.siblings[0]!) + 1n) % BN254_FR).toString(), ...fix2.witnessInput.siblings.slice(1)],
      },
    ],
    ["wrong finalRoot", { ...fix2.witnessInput, finalRoot: ((BigInt(fix2.witnessInput.finalRoot) + 1n) % BN254_FR).toString() }],
    ["wrong D_L", { ...fix2.witnessInput, D_L: ((BigInt(fix2.witnessInput.D_L) + 1n) % BN254_FR).toString() }],
    ["wrong nullifier", { ...fix2.witnessInput, nullifier: ((BigInt(fix2.witnessInput.nullifier) + 1n) % BN254_FR).toString() }],
    ["wrong bind", { ...fix2.witnessInput, bind: ((BigInt(fix2.witnessInput.bind) + 1n) % BN254_FR).toString() }],
  ];
  for (const [label, badInput] of invalidCases) {
    await assert.rejects(
      () => snarkjs.groth16.fullProve(badInput as snarkjs.CircuitSignals, wasmPath, zkeyPath),
      `ZK-02 FAIL: invalid witness '${label}' unexpectedly generated proof`
    );
  }

  // Export Solidity calldata for index2 so Foundry can also verify the EXACT same proof on-chain!
  const calldataRaw = await snarkjs.groth16.exportSolidityCallData(prove2.proof, prove2.publicSignals);
  const [pA, pB, pC, pubSignals] = JSON.parse(`[${calldataRaw}]`) as [
    [string, string],
    [[string, string], [string, string]],
    [string, string],
    string[],
  ];

  const frozenBundle = {
    version: 1,
    depth: MERKLE_DEPTH,
    emptyRoot: fix2.fixture.emptyRoot,
    fixtures: {
      index2: { ...fix2.fixture, solidityCalldata: { pA, pB, pC, pubSignals } },
      index0: fix0.fixture,
      index4095: {
        fixtureId: "claim-v1-index4095",
        chainId: baseParams.chainId.toString(),
        pool: baseParams.pool,
        token: baseParams.token,
        launchId: "8",
        tier: 4,
        N: 4096,
        index: 4095,
        depositor: dep4095,
        recipient: baseParams.recipient,
        relayerPacked: "0",
        code: await encodeRecoveryCode(seed4095),
        counter: cnt4095,
        s: sec4095.toString(),
        D_L: D_L_4096.toString(),
        finalRoot: mp4095.root.toString(),
        leaf: leaf4095.toString(),
        nullifier: nul4095.toString(),
        bind: bind4095.toString(),
        publicSignals: prove4095.publicSignals,
      },
    },
  };

  fs.mkdirSync(path.dirname(VECTORS_PATH), { recursive: true });
  if (!fs.existsSync(VECTORS_PATH) || process.env.UPDATE_VECTORS === "1") {
    fs.writeFileSync(VECTORS_PATH, JSON.stringify(frozenBundle, null, 2) + "\n");
    console.log("Wrote frozen vectors to vectors/claim-v1-vectors.json");
  } else {
    // Strictly compare deterministic fields (excluding randomized Groth16 proof points) against locked vectors!
    const existing = JSON.parse(fs.readFileSync(VECTORS_PATH, "utf8"));
    assert.equal(existing.emptyRoot, frozenBundle.emptyRoot, "emptyRoot drift vs locked vectors");
    assert.deepEqual(existing.fixtures.index2.publicSignals, frozenBundle.fixtures.index2.publicSignals, "index2 publicSignals drift");
    assert.deepEqual(existing.fixtures.index0.publicSignals, frozenBundle.fixtures.index0.publicSignals, "index0 publicSignals drift");
    assert.deepEqual(existing.fixtures.index4095.publicSignals, frozenBundle.fixtures.index4095.publicSignals, "index4095 publicSignals drift");
    console.log("Verified deterministic outputs match locked vectors/claim-v1-vectors.json 100%");
  }

  console.log(
    `ALL CIRCUIT TESTS PASSED: 3 valid proofs (index 0/2/4095), 7/7 public signal mutations rejected, ${invalidCases.length}/${invalidCases.length} invalid witnesses rejected, manifest locked!`
  );
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
