pragma circom 2.1.6;

include "../node_modules/circomlib/circuits/bitify.circom";
include "../node_modules/circomlib/circuits/comparators.circom";
include "./lib/domain_hash.circom";

/// @notice Constrains `in` to be a canonical `n`-bit unsigned integer with zero unused output signals.
template RangeCheckBits(n) {
    signal input in;
    signal bits[n];
    var lc = 0;
    var e2 = 1;
    for (var i = 0; i < n; i++) {
        bits[i] <-- (in >> i) & 1;
        bits[i] * (bits[i] - 1) === 0;
        lc += bits[i] * e2;
        e2 = e2 + e2;
    }
    lc === in;
}

/// @title ZeroXFourClaimV1
/// @notice P0 Groth16 claim circuit (Depth-12 Poseidon Merkle tree).
///         Public inputs (fixed order, 7 signals, zero public outputs):
///           [finalRoot, D_L, nullifier, tier, recipient, relayerPacked, bind]
///         Private witness:
///           [s, A, indexBits[12], siblings[12]]
template ZeroXFourClaimV1(DEPTH) {
    // Domain tags (must match ARCHITECTURE.md §5.1)
    var TAG_COMMIT = 1001;
    var TAG_TICKET = 1002;
    var TAG_TICKET_NODE = 1003;
    var TAG_SPEND = 2002;
    var TAG_PAYOUT = 2003;

    // Public inputs (exact order)
    signal input finalRoot;
    signal input D_L;
    signal input nullifier;
    signal input tier;
    signal input recipient;
    signal input relayerPacked;
    signal input bind;

    // Private witness
    signal input s;
    signal input A;
    signal input indexBits[DEPTH];
    signal input siblings[DEPTH];

    // 1. Secret s must be non-zero.
    component sIsZero = IsZero();
    sIsZero.in <== s;
    sIsZero.out === 0;

    // 2. Depositor address A must be a non-zero canonical 160-bit integer.
    component aRange = RangeCheckBits(160);
    aRange.in <== A;
    component aIsZero = IsZero();
    aIsZero.in <== A;
    aIsZero.out === 0;

    // 3. Recipient address must be a non-zero canonical 160-bit integer.
    component recRange = RangeCheckBits(160);
    recRange.in <== recipient;
    component recIsZero = IsZero();
    recIsZero.in <== recipient;
    recIsZero.out === 0;

    // 4. Tier must be in {0, 1, 2, 3, 4} (exact prime-field root check; zero unused signals).
    signal t01 <== tier * (tier - 1);
    signal t012 <== t01 * (tier - 2);
    signal t0123 <== t012 * (tier - 3);
    t0123 * (tier - 4) === 0;

    // 5. relayerPacked = (uint160(relayer) << 16) | uint16(relayerFeeBps).
    //    Canonical 176-bit decomposition; v1 sponsored mode enforces both halves == 0.
    component relPackedBits = Num2Bits(176);
    relPackedBits.in <== relayerPacked;

    component relFeeNum = Bits2Num(16);
    for (var f = 0; f < 16; f++) {
        relFeeNum.in[f] <== relPackedBits.out[f];
    }
    component relAddrNum = Bits2Num(160);
    for (var r = 0; r < 160; r++) {
        relAddrNum.in[r] <== relPackedBits.out[16 + r];
    }
    relFeeNum.out === 0;
    relAddrNum.out === 0;

    // 6. Commitment C_t = H(1001, D_L, A, s), must be non-zero.
    component commitHash = DomainHash(3);
    commitHash.tag <== TAG_COMMIT;
    commitHash.inputs[0] <== D_L;
    commitHash.inputs[1] <== A;
    commitHash.inputs[2] <== s;

    component ctIsZero = IsZero();
    ctIsZero.in <== commitHash.out;
    ctIsZero.out === 0;

    // 7. Leaf = H(1002, D_L, A, tier, C_t), must be non-zero.
    component leafHash = DomainHash(4);
    leafHash.tag <== TAG_TICKET;
    leafHash.inputs[0] <== D_L;
    leafHash.inputs[1] <== A;
    leafHash.inputs[2] <== tier;
    leafHash.inputs[3] <== commitHash.out;

    component leafIsZero = IsZero();
    leafIsZero.in <== leafHash.out;
    leafIsZero.out === 0;

    // 8. Depth-12 Merkle path verification using H(1003, level, left, right).
    signal cur[DEPTH + 1];
    cur[0] <== leafHash.out;

    signal left[DEPTH];
    signal right[DEPTH];
    component nodeHash[DEPTH];

    for (var i = 0; i < DEPTH; i++) {
        // Strict boolean constraint on path selector bit.
        indexBits[i] * (indexBits[i] - 1) === 0;

        // If indexBits[i] == 0: (left, right) = (cur[i], siblings[i])
        // If indexBits[i] == 1: (left, right) = (siblings[i], cur[i])
        left[i] <== cur[i] + indexBits[i] * (siblings[i] - cur[i]);
        right[i] <== siblings[i] + indexBits[i] * (cur[i] - siblings[i]);

        nodeHash[i] = DomainHash(3);
        nodeHash[i].tag <== TAG_TICKET_NODE;
        nodeHash[i].inputs[0] <== i;
        nodeHash[i].inputs[1] <== left[i];
        nodeHash[i].inputs[2] <== right[i];
        cur[i + 1] <== nodeHash[i].out;
    }

    cur[DEPTH] === finalRoot;

    // 9. Nullifier = H(2002, D_L, s, A).
    component spendHash = DomainHash(3);
    spendHash.tag <== TAG_SPEND;
    spendHash.inputs[0] <== D_L;
    spendHash.inputs[1] <== s;
    spendHash.inputs[2] <== A;
    spendHash.out === nullifier;

    // 10. Payout binding = H(2003, D_L, nullifier, tier, recipient, relayerPacked).
    component payoutHash = DomainHash(5);
    payoutHash.tag <== TAG_PAYOUT;
    payoutHash.inputs[0] <== D_L;
    payoutHash.inputs[1] <== nullifier;
    payoutHash.inputs[2] <== tier;
    payoutHash.inputs[3] <== recipient;
    payoutHash.inputs[4] <== relayerPacked;
    payoutHash.out === bind;
}

component main { public [finalRoot, D_L, nullifier, tier, recipient, relayerPacked, bind] } = ZeroXFourClaimV1(12);
