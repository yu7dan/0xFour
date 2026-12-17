const path = require("node:path");
const snarkjs = require("snarkjs");
const { buildPoseidon } = require("circomlibjs");

const LEVELS = 12;
const BUILD_DIR = path.join(__dirname, "build");
const WASM_PATH = path.join(BUILD_DIR, "eligibility_js", "eligibility.wasm");
const ZKEY_PATH = path.join(BUILD_DIR, "eligibility_final.zkey");

let _poseidonPromise = null;
async function getPoseidon() {
  if (!_poseidonPromise) _poseidonPromise = buildPoseidon();
  return _poseidonPromise;
}

async function createMerkleTree(leaves) {
  const poseidon = await getPoseidon();
  const F = poseidon.F;
  const H1 = (x) => F.toObject(poseidon([BigInt(x)]));
  const H2 = (a, b) => F.toObject(poseidon([BigInt(a), BigInt(b)]));

  const zeros = [0n];
  for (let i = 0; i < LEVELS; i++) zeros.push(H2(zeros[i], zeros[i]));

  const layers = [leaves.map((l) => BigInt(l))];
  for (let lvl = 0; lvl < LEVELS; lvl++) {
    const prev = layers[lvl];
    const next = [];
    const len = Math.max(1, Math.ceil(prev.length / 2));
    for (let i = 0; i < len; i++) {
      const left = prev[2 * i] !== undefined ? prev[2 * i] : zeros[lvl];
      const right = prev[2 * i + 1] !== undefined ? prev[2 * i + 1] : zeros[lvl];
      next.push(H2(left, right));
    }
    layers.push(next);
  }

  const root = layers[LEVELS][0];

  function getProof(index) {
    const pathElements = [];
    const pathIndices = [];
    let idx = index;
    for (let lvl = 0; lvl < LEVELS; lvl++) {
      const isRight = idx % 2;
      const sibIdx = isRight ? idx - 1 : idx + 1;
      const sib = layers[lvl][sibIdx] !== undefined ? layers[lvl][sibIdx] : zeros[lvl];
      pathElements.push(sib.toString());
      pathIndices.push(isRight);
      idx = Math.floor(idx / 2);
    }
    return { pathElements, pathIndices };
  }

  return { root, rootHex: "0x" + root.toString(16).padStart(64, "0"), getProof, H1, H2 };
}

async function generateEligibilityProof({ identitySecret, leaves, leafIndex, tokenAddress, stealthRecipient }) {
  const tree = await createMerkleTree(leaves);
  const { pathElements, pathIndices } = tree.getProof(leafIndex);
  const tokenBig = BigInt(tokenAddress);
  const recipientBig = BigInt(stealthRecipient);
  const nullifier = tree.H2(BigInt(identitySecret), tokenBig);

  const { proof, publicSignals } = await snarkjs.groth16.fullProve(
    {
      merkleRoot: tree.root.toString(),
      tokenAddress: tokenBig.toString(),
      nullifierHash: nullifier.toString(),
      recipientBinding: recipientBig.toString(),
      identitySecret: BigInt(identitySecret).toString(),
      pathElements,
      pathIndices,
    },
    WASM_PATH,
    ZKEY_PATH,
  );

  // Format for Solidity EligibilityGroth16Verifier.verifyProof(pA, pB, pC, pubSignals)
  const calldataStr = await snarkjs.groth16.exportSolidityCallData(proof, publicSignals);
  const [pA, pB, pC, pubSignals] = JSON.parse(`[${calldataStr}]`);

  return {
    root: tree.rootHex,
    nullifierHash: "0x" + nullifier.toString(16).padStart(64, "0"),
    pA,
    pB,
    pC,
    pubSignals,
    proof,
    publicSignals,
  };
}

async function computeLeaf(identitySecret) {
  const poseidon = await getPoseidon();
  return poseidon.F.toObject(poseidon([BigInt(identitySecret)]));
}

module.exports = {
  LEVELS,
  WASM_PATH,
  ZKEY_PATH,
  computeLeaf,
  createMerkleTree,
  generateEligibilityProof,
};
