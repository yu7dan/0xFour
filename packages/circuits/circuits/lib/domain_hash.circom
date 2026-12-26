pragma circom 2.1.6;

include "../../node_modules/circomlib/circuits/poseidon.circom";

/// @notice Domain-separated length-prefixed fold using standard circomlib Poseidon(2):
///         H(tag, x_1, ..., x_n) = fold_left(P2, P2(tag, n), [x_1, ..., x_n])
template DomainHash(n) {
    assert(n >= 1);
    signal input tag;
    signal input inputs[n];
    signal output out;

    component init = Poseidon(2);
    init.inputs[0] <== tag;
    init.inputs[1] <== n;

    component step[n];
    for (var i = 0; i < n; i++) {
        step[i] = Poseidon(2);
        step[i].inputs[0] <== (i == 0) ? init.out : step[i - 1].out;
        step[i].inputs[1] <== inputs[i];
    }

    out <== step[n - 1].out;
}
