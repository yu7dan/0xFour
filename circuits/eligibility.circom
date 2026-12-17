pragma circom 2.0.0;

include "node_modules/circomlib/circuits/poseidon.circom";

/// @title DualMux
/// @notice Selects (left, right) ordering based on binary selector bit s in {0, 1}.
template DualMux() {
    signal input in[2];
    signal input s;
    signal output out[2];

    s * (1 - s) === 0;
    out[0] <== (in[1] - in[0]) * s + in[0];
    out[1] <== (in[0] - in[1]) * s + in[1];
}

/// @title Eligibility
/// @notice Proves membership of Poseidon(identitySecret) in a depth-N Poseidon Merkle tree,
///         derives a token-scoped nullifierHash, and binds the proof to a stealth recipient.
template Eligibility(levels) {
    // Public inputs (exact order in pubSignals[0..3])
    signal input merkleRoot;
    signal input tokenAddress;
    signal input nullifierHash;
    signal input recipientBinding;

    // Private witness inputs
    signal input identitySecret;
    signal input pathElements[levels];
    signal input pathIndices[levels];

    // 1. Derive leaf commitment from identitySecret
    component leafHasher = Poseidon(1);
    leafHasher.inputs[0] <== identitySecret;

    // 2. Verify Poseidon Merkle inclusion proof
    component selectors[levels];
    component hashers[levels];
    signal hashes[levels + 1];
    hashes[0] <== leafHasher.out;

    for (var i = 0; i < levels; i++) {
        selectors[i] = DualMux();
        selectors[i].in[0] <== hashes[i];
        selectors[i].in[1] <== pathElements[i];
        selectors[i].s <== pathIndices[i];

        hashers[i] = Poseidon(2);
        hashers[i].inputs[0] <== selectors[i].out[0];
        hashers[i].inputs[1] <== selectors[i].out[1];
        hashes[i + 1] <== hashers[i].out;
    }

    hashes[levels] === merkleRoot;

    // 3. Verify token-scoped nullifierHash = Poseidon(identitySecret, tokenAddress)
    component nullHasher = Poseidon(2);
    nullHasher.inputs[0] <== identitySecret;
    nullHasher.inputs[1] <== tokenAddress;
    nullHasher.out === nullifierHash;

    // 4. Bind recipientBinding into R1CS so mempool observers cannot swap stealthRecipient
    signal recipientSquare;
    recipientSquare <== recipientBinding * recipientBinding;
}

component main {public [merkleRoot, tokenAddress, nullifierHash, recipientBinding]} = Eligibility(12);
