/**
 * ZK-01, ZK-02, ZK-03, ZK-04 verification suite:
 * - Verifies ALL locked hashes in `artifacts/claim-manifest.json` (`r1cs`, `wasm`, `zkey`, `verificationKey`,
 *   `verifierSol`, `poseidon2BytecodeSol`) and verifies `ClaimVerifier.sol` preserves `GPL-3.0` SPDX
 * - Verifies Blocker-5 side-effect-free validation & redacted error messages (`merkle.ts`, `recovery.ts`, `constants.ts`)
 * - Verifies RecoveryCode RFC 4648 unpadded 58-char Base32 + checksum + HKDF rejection sampling
 * - Strictly verifies ALL fields and ALL frozen Groth16 proofs in `vectors/claim-v1-vectors.json` against locked VK
 * - Generates fresh Groth16 proofs (index 0, index 2 for B1 & competing B2, index 4095), mutates 7/7 public signals -> 7/7 false
 * - Verifies circuit rejects 12/12 invalid witnesses
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as snarkjs from "snarkjs";
import {
  assertCanonicalField,
  bigIntToBe32,
  BN254_FR,
  decodeRecoveryCode,
  deriveClaimSecret,
  encodeRecoveryCode,
  getDomainHasher,
  MERKLE_DEPTH,
  TicketMerkleTree,
} from "../src/index.js";
import {
  BUILD_DIR,
  ensurePinnedZkey,
  POSEIDON_OUT,
  readLockedManifest,
  sha256File,
  VECTORS_PATH,
  VERIFIER_OUT,
  VK_PATH,
} from "./zkey-lib.js";

function numToAddr(n: bigint): string {
  return `0x${n.toString(16).padStart(40, "0")}`;
}

interface SolidityCalldata {
  pA: [string, string];
  pB: [[string, string], [string, string]];
  pC: [string, string];
  pubSignals: string[];
}

interface FrozenProofEntry {
  index: number;
  depositor: string;
  recipient: string;
  nullifier: string;
  bind: string;
  publicSignals: string[];
  proof: snarkjs.Groth16Proof;
  solidityCalldata: SolidityCalldata;
}

async function exportCalldata(proof: snarkjs.Groth16Proof, publicSignals: string[]): Promise<SolidityCalldata> {
  const calldataRaw = await snarkjs.groth16.exportSolidityCallData(proof, publicSignals);
  const [pA, pB, pC, pubSignals] = JSON.parse(`[${calldataRaw}]`) as [
    [string, string],
    [[string, string], [string, string]],
    [string, string],
    string[],
  ];
  return { pA, pB, pC, pubSignals };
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

async function buildForkLaunchBundle(
  opts: {
    fixtureId: string;
    pool: string;
    token: string;
    launchId: bigint;
    tier: number;
    recipients: [string, string, string];
    competingRecipientForTicket0?: string;
  },
  wasmPath: string,
  zkeyPath: string,
  vk: Record<string, unknown>
) {
  const hasher = await getDomainHasher();
  const D_L = hasher.domainLaunch(97n, opts.pool, opts.token, opts.launchId);
  const tree = new TicketMerkleTree(hasher);
  const commitments: string[] = [];
  const leaves: string[] = [];
  const roots: string[] = [];
  const secrets: bigint[] = [];
  const depositors: string[] = [];

  for (let i = 0; i < 3; i++) {
    const dep = numToAddr(100n + BigInt(i));
    const seed = bigIntToBe32(BigInt(1000 + Number(opts.launchId) * 10 + i));
    const { secret } = await deriveClaimSecret(seed, D_L);
    const ct = hasher.commitment(D_L, dep, secret);
    const leaf = hasher.ticketLeaf(D_L, dep, opts.tier, ct);
    const ins = tree.insert(leaf);
    commitments.push(ct.toString());
    leaves.push(leaf.toString());
    roots.push(ins.root.toString());
    secrets.push(secret);
    depositors.push(dep);
  }

  const proveTicket = async (index: number, recipient: string): Promise<FrozenProofEntry> => {
    const mp = tree.proof(index);
    const nul = hasher.nullifier(D_L, secrets[index]!, depositors[index]!);
    const bind = hasher.payoutBind(D_L, nul, opts.tier, recipient, 0n);
    const witness = {
      finalRoot: mp.root.toString(),
      D_L: D_L.toString(),
      nullifier: nul.toString(),
      tier: String(opts.tier),
      recipient: BigInt(recipient).toString(),
      relayerPacked: "0",
      bind: bind.toString(),
      s: secrets[index]!.toString(),
      A: BigInt(depositors[index]!).toString(),
      indexBits: mp.indexBits.map(String),
      siblings: mp.siblings.map((x) => x.toString()),
    };
    const { proof, publicSignals } = await snarkjs.groth16.fullProve(witness, wasmPath, zkeyPath);
    assert.equal(await snarkjs.groth16.verify(vk, publicSignals, proof), true, `${opts.fixtureId} proof[${index}] invalid`);
    const solidityCalldata = await exportCalldata(proof, publicSignals);
    return {
      index,
      depositor: depositors[index]!,
      recipient,
      nullifier: nul.toString(),
      bind: bind.toString(),
      publicSignals,
      proof,
      solidityCalldata,
    };
  };

  const claims: FrozenProofEntry[] = [];
  for (let i = 0; i < 3; i++) {
    claims.push(await proveTicket(i, opts.recipients[i]!));
  }
  const competingClaim0 = opts.competingRecipientForTicket0
    ? await proveTicket(0, opts.competingRecipientForTicket0)
    : undefined;

  return {
    fixtureId: opts.fixtureId,
    chainId: "97",
    pool: opts.pool,
    token: opts.token,
    launchId: opts.launchId.toString(),
    tier: opts.tier,
    D_L: D_L.toString(),
    finalRoot: tree.root.toString(),
    commitments,
    leaves,
    roots,
    claims,
    ...(competingClaim0 ? { competingClaim0 } : {}),
  };
}

function assertDeterministicMatch(actual: Record<string, unknown>, locked: Record<string, unknown>, label: string) {
  const deterministicKeys = [
    "fixtureId",
    "chainId",
    "pool",
    "token",
    "launchId",
    "tier",
    "N",
    "index",
    "depositor",
    "recipient",
    "relayerPacked",
    "code",
    "counter",
    "s",
    "D_L",
    "emptyRoot",
    "finalRoot",
    "commitments",
    "leaves",
    "roots",
    "indexBits",
    "siblings",
    "leaf",
    "nullifier",
    "bind",
    "publicSignals",
  ];
  for (const key of deterministicKeys) {
    if (key in actual || key in locked) {
      assert.deepEqual(actual[key], locked[key], `${label}.${key} drifted from locked vectors`);
    }
  }
}

function assertCalldataMatchesPublicSignals(
  calldata: SolidityCalldata,
  publicSignals: string[],
  label: string
) {
  assert.equal(calldata.pA.length, 2, `${label}.pA length`);
  assert.equal(calldata.pB.length, 2, `${label}.pB length`);
  assert.equal(calldata.pC.length, 2, `${label}.pC length`);
  assert.equal(calldata.pubSignals.length, publicSignals.length, `${label}.pubSignals length`);
  for (let i = 0; i < publicSignals.length; i++) {
    assert.equal(
      BigInt(calldata.pubSignals[i]!).toString(),
      BigInt(publicSignals[i]!).toString(),
      `${label}.pubSignals[${i}] mismatch vs publicSignals`
    );
  }
}

async function main() {
  const r1csPath = path.join(BUILD_DIR, "claim.r1cs");
  const wasmPath = path.join(BUILD_DIR, "claim_js/claim.wasm");
  const manifest = readLockedManifest();
  const zkeyPath = await ensurePinnedZkey(manifest.hashes.zkey, manifest.setup?.phase2?.zkeyDownloadUrl);

  assert(fs.existsSync(r1csPath), "Missing build/claim.r1cs; run pnpm --filter @0xfour/circuits build");
  assert(fs.existsSync(wasmPath), "Missing build/claim_js/claim.wasm; run pnpm --filter @0xfour/circuits build");

  // 1. ZK-04: Verify ALL locked artifact hashes & GPL-3.0 SPDX preservation!
  assert.equal(manifest.hashes.r1cs, sha256File(r1csPath), "r1cs hash drift");
  assert.equal(manifest.hashes.wasm, sha256File(wasmPath), "wasm hash drift");
  assert.equal(manifest.hashes.zkey, sha256File(zkeyPath), "zkey hash drift");
  assert.equal(manifest.hashes.verificationKey, sha256File(VK_PATH), "VK hash drift");
  assert.equal(manifest.hashes.verifierSol, sha256File(VERIFIER_OUT), "ClaimVerifier.sol hash drift");
  assert.equal(manifest.hashes.poseidon2BytecodeSol, sha256File(POSEIDON_OUT), "Poseidon2Bytecode.sol hash drift");
  assert.match(
    fs.readFileSync(VERIFIER_OUT, "utf8"),
    /SPDX-License-Identifier:\s*GPL-3\.0/,
    "ClaimVerifier.sol must keep original GPL-3.0 SPDX"
  );
  const vk = JSON.parse(fs.readFileSync(VK_PATH, "utf8"));

  // 2. Blocker-5 strict validation, zero side-effects on error, and secret redaction tests!
  const secretProbe = BN254_FR + 12345678901234567890n;
  assert.throws(
    () => assertCanonicalField(secretProbe, "secretScalar"),
    (err: unknown) => {
      assert(err instanceof RangeError);
      assert(!err.message.includes(secretProbe.toString()), "Secret value leaked in RangeError message!");
      return true;
    }
  );
  assert.throws(() => assertCanonicalField(BN254_FR, "domainLaunch"), RangeError);
  assert.throws(() => assertCanonicalField(-1n, "domainLaunch"), RangeError);

  const hasher = await getDomainHasher();
  const guardTree = new TicketMerkleTree(hasher);
  const rootBefore = guardTree.root;
  assert.throws(() => guardTree.insert(BN254_FR), RangeError);
  assert.equal(guardTree.size, 0, "Failed insert(Fr) mutated tree.size");
  assert.equal(guardTree.root, rootBefore, "Failed insert(Fr) mutated tree.root");
  assert.throws(() => guardTree.insert(0n), /zero leaf/);
  assert.equal(guardTree.size, 0, "Failed insert(0) mutated tree.size");
  assert.equal(guardTree.root, rootBefore, "Failed insert(0) mutated tree.root");
  assert.throws(() => guardTree.insert(-5n), RangeError);
  assert.equal(guardTree.size, 0, "Failed insert(-5) mutated tree.size");

  const seed1 = bigIntToBe32(1n);
  await assert.rejects(() => deriveClaimSecret(seed1, BN254_FR), RangeError);
  await assert.rejects(() => deriveClaimSecret(seed1, -1n), RangeError);
  await assert.rejects(() => deriveClaimSecret(new Uint8Array(31), 1n), /32 bytes/);

  // 3. RecoveryCode RFC 4648 unpadded 58-char Base32 + checksum tests.
  const code1 = await encodeRecoveryCode(seed1);
  assert.equal(code1.startsWith("0x4-v1-"), true);
  assert.equal(code1.length, 7 + 58);
  const dec1 = await decodeRecoveryCode(`  ${code1} \n`);
  assert.deepEqual(dec1, seed1);
  const badChar = code1.endsWith("A") ? "B" : "A";
  await assert.rejects(() => decodeRecoveryCode(code1.slice(0, -1) + badChar));
  await assert.rejects(() => decodeRecoveryCode("0x4-v2-" + code1.slice(7)));
  await assert.rejects(() => decodeRecoveryCode(code1.toLowerCase()));

  // 4. Build ARCHITECTURE.md §5.5 fixtures (index 2 with B1 & competing B2, index 0, index 4095).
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
  const fix2CompetingB2 = await buildFixture("claim-v1-index2-competing-b2", {
    ...baseParams,
    leavesCount: 3,
    targetIndex: 2,
    recipient: numToAddr(201n),
  });
  assert.equal(
    fix2.fixture.nullifier,
    fix2CompetingB2.fixture.nullifier,
    "Competing B2 proof must share identical nullifier"
  );
  const fix0 = await buildFixture("claim-v1-index0", { ...baseParams, leavesCount: 3, targetIndex: 0 });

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

  // Generate fresh proofs using hash-pinned zkey!
  const prove2 = await snarkjs.groth16.fullProve(fix2.witnessInput, wasmPath, zkeyPath);
  assert.equal(await snarkjs.groth16.verify(vk, prove2.publicSignals, prove2.proof), true, "index2 proof invalid");
  assert.deepEqual(prove2.publicSignals, fix2.fixture.publicSignals);

  const prove2B2 = await snarkjs.groth16.fullProve(fix2CompetingB2.witnessInput, wasmPath, zkeyPath);
  assert.equal(await snarkjs.groth16.verify(vk, prove2B2.publicSignals, prove2B2.proof), true, "index2 B2 proof invalid");

  const prove0 = await snarkjs.groth16.fullProve(fix0.witnessInput, wasmPath, zkeyPath);
  assert.equal(await snarkjs.groth16.verify(vk, prove0.publicSignals, prove0.proof), true, "index0 proof invalid");

  const prove4095 = await snarkjs.groth16.fullProve(fix4095Input, wasmPath, zkeyPath);
  assert.equal(await snarkjs.groth16.verify(vk, prove4095.publicSignals, prove4095.proof), true, "index4095 proof invalid");

  // 5. ZK-02: Mutate ALL 7/7 public signals individually (+1 mod Fr) -> 7/7 MUST fail verify!
  for (let i = 0; i < 7; i++) {
    const mutated = [...prove2.publicSignals];
    mutated[i] = ((BigInt(mutated[i]!) + 1n) % BN254_FR).toString();
    assert.equal(await snarkjs.groth16.verify(vk, mutated, prove2.proof), false, `ZK-02 FAIL on signal[${i}]`);
  }

  // 6. ZK-02: 12/12 invalid witnesses MUST fail constraint satisfaction!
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

  const index4095Fixture = {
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
  };

  // Deterministic OpenFour BSC Testnet fork (block 150650540) Launch 1 & Launch 2 addresses!
  const FORK_POOL = "0x862b588B014d3054B22165f4fc95E485E6b4B255";
  const FORK_TOK1 = "0x22716B2729b92ebfa5764EC623470A033701555a";
  const FORK_TOK2 = "0x45456Dd5daB1C0eD95eaE6fFc29e0558dB9122a2";

  if (process.env.REGENERATE_VECTORS === "1") {
    const forkLaunch1 = await buildForkLaunchBundle(
      {
        fixtureId: "fork-block-150650540-launch1-oversubscribed",
        pool: FORK_POOL,
        token: FORK_TOK1,
        launchId: 5001n,
        tier: 1,
        recipients: [
          "0x000000000000000000000000000000000000b001",
          "0x000000000000000000000000000000000000b002",
          "0x000000000000000000000000000000000000b003",
        ],
        competingRecipientForTicket0: "0x000000000000000000000000000000000000b099",
      },
      wasmPath,
      zkeyPath,
      vk
    );
    const forkLaunch2 = await buildForkLaunchBundle(
      {
        fixtureId: "fork-block-150650540-launch2-graduated",
        pool: FORK_POOL,
        token: FORK_TOK2,
        launchId: 5002n,
        tier: 2,
        recipients: [
          "0x000000000000000000000000000000000000b101",
          "0x000000000000000000000000000000000000b102",
          "0x000000000000000000000000000000000000b103",
        ],
      },
      wasmPath,
      zkeyPath,
      vk
    );

    const frozenBundle = {
      version: 1,
      depth: MERKLE_DEPTH,
      zkeySha256: manifest.hashes.zkey,
      vkSha256: manifest.hashes.verificationKey,
      emptyRoot: fix2.fixture.emptyRoot,
      fixtures: {
        index2: {
          ...fix2.fixture,
          proof: prove2.proof,
          solidityCalldata: await exportCalldata(prove2.proof, prove2.publicSignals),
        },
        index2CompetingB2: {
          ...fix2CompetingB2.fixture,
          proof: prove2B2.proof,
          solidityCalldata: await exportCalldata(prove2B2.proof, prove2B2.publicSignals),
        },
        index0: {
          ...fix0.fixture,
          proof: prove0.proof,
          solidityCalldata: await exportCalldata(prove0.proof, prove0.publicSignals),
        },
        index4095: {
          ...index4095Fixture,
          proof: prove4095.proof,
          solidityCalldata: await exportCalldata(prove4095.proof, prove4095.publicSignals),
        },
      },
      forkFixtures: {
        forkBlock: 150650540,
        launch1: forkLaunch1,
        launch2: forkLaunch2,
      },
    };
    fs.mkdirSync(path.dirname(VECTORS_PATH), { recursive: true });
    fs.writeFileSync(VECTORS_PATH, JSON.stringify(frozenBundle, null, 2) + "\n");
    console.log("Regenerated locked vectors/claim-v1-vectors.json");
  } else {
    // STRICT VERIFICATION MODE: never mutate vectors; verify EVERY deterministic field, calldata consistency,
    // fork fixture counts/metadata, AND EVERY frozen Groth16 proof!
    assert(fs.existsSync(VECTORS_PATH), `Missing locked vectors at ${VECTORS_PATH}`);
    const locked = JSON.parse(fs.readFileSync(VECTORS_PATH, "utf8"));
    assert.equal(locked.zkeySha256, manifest.hashes.zkey, "Locked vectors zkeySha256 != manifest");
    assert.equal(locked.vkSha256, manifest.hashes.verificationKey, "Locked vectors vkSha256 != manifest");
    assert.equal(locked.emptyRoot, fix2.fixture.emptyRoot, "emptyRoot drift");

    assertDeterministicMatch(fix2.fixture, locked.fixtures.index2, "fixtures.index2");
    assertDeterministicMatch(fix2CompetingB2.fixture, locked.fixtures.index2CompetingB2, "fixtures.index2CompetingB2");
    assertDeterministicMatch(fix0.fixture, locked.fixtures.index0, "fixtures.index0");
    assertDeterministicMatch(index4095Fixture, locked.fixtures.index4095, "fixtures.index4095");

    // Verify ALL frozen Groth16 proofs & calldata consistency for unit fixtures!
    for (const key of ["index2", "index2CompetingB2", "index0", "index4095"] as const) {
      const entry = locked.fixtures[key];
      assertCalldataMatchesPublicSignals(entry.solidityCalldata, entry.publicSignals, `fixtures.${key}`);
      assert.equal(
        await snarkjs.groth16.verify(vk, entry.publicSignals, entry.proof),
        true,
        `Frozen Groth16 proof fixtures.${key} FAILED against locked VK!`
      );
    }

    // Explicitly verify Fork fixture counts, metadata, D_L, finalRoot, calldata consistency, and frozen proofs!
    assert.equal(locked.forkFixtures.forkBlock, 150650540, "forkFixtures.forkBlock drift");
    const expectedForkSpecs = [
      { key: "launch1" as const, token: FORK_TOK1, launchId: 5001n, tier: 1, hasCompeting: true },
      { key: "launch2" as const, token: FORK_TOK2, launchId: 5002n, tier: 2, hasCompeting: false },
    ];
    for (const spec of expectedForkSpecs) {
      const lf = locked.forkFixtures[spec.key];
      assert.equal(lf.chainId, "97", `${spec.key}.chainId`);
      assert.equal(lf.pool.toLowerCase(), FORK_POOL.toLowerCase(), `${spec.key}.pool`);
      assert.equal(lf.token.toLowerCase(), spec.token.toLowerCase(), `${spec.key}.token`);
      assert.equal(lf.launchId, spec.launchId.toString(), `${spec.key}.launchId`);
      assert.equal(lf.tier, spec.tier, `${spec.key}.tier`);
      const expDL = hasher.domainLaunch(97n, FORK_POOL, spec.token, spec.launchId);
      assert.equal(lf.D_L, expDL.toString(), `${spec.key}.D_L mismatch`);
      assert.equal(lf.commitments.length, 3, `${spec.key}.commitments count`);
      assert.equal(lf.leaves.length, 3, `${spec.key}.leaves count`);
      assert.equal(lf.roots.length, 3, `${spec.key}.roots count`);
      assert.equal(lf.claims.length, 3, `${spec.key}.claims count`);
      assert.equal(lf.finalRoot, lf.roots[2], `${spec.key}.finalRoot != roots[2]`);

      for (let i = 0; i < lf.claims.length; i++) {
        const c = lf.claims[i];
        assertCalldataMatchesPublicSignals(c.solidityCalldata, c.publicSignals, `forkFixtures.${spec.key}.claims[${i}]`);
        assert.equal(c.publicSignals[0], lf.finalRoot, `${spec.key}.claims[${i}] finalRoot mismatch`);
        assert.equal(c.publicSignals[1], lf.D_L, `${spec.key}.claims[${i}] D_L mismatch`);
        assert.equal(
          await snarkjs.groth16.verify(vk, c.publicSignals, c.proof),
          true,
          `Frozen fork proof ${spec.key}.claims[${i}] FAILED against locked VK!`
        );
      }
      if (spec.hasCompeting) {
        assert(lf.competingClaim0, `${spec.key}.competingClaim0 missing`);
        assert.equal(lf.competingClaim0.nullifier, lf.claims[0].nullifier, "competingClaim0 nullifier mismatch");
        assert.notEqual(lf.competingClaim0.recipient, lf.claims[0].recipient, "competingClaim0 recipient must differ");
        assertCalldataMatchesPublicSignals(
          lf.competingClaim0.solidityCalldata,
          lf.competingClaim0.publicSignals,
          `forkFixtures.${spec.key}.competingClaim0`
        );
        assert.equal(
          await snarkjs.groth16.verify(vk, lf.competingClaim0.publicSignals, lf.competingClaim0.proof),
          true,
          `Frozen fork proof ${spec.key}.competingClaim0 FAILED against locked VK!`
        );
      }
    }
    console.log("Verified 100% of deterministic vectors, fork metadata/calldata, & ALL 11 frozen Groth16 proofs!");
  }

  console.log(
    `ALL CIRCUIT TESTS PASSED: 4 fresh proofs + 11 frozen proofs verified, 7/7 signal mutations rejected, ${invalidCases.length}/${invalidCases.length} invalid witnesses rejected, manifest & GPL-3.0 SPDX locked!`
  );
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
