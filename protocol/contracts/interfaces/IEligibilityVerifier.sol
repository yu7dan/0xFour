// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @title IEligibilityVerifier
/// @notice Groth16 BN254 verifier interface exported by snarkjs for circuits/eligibility.circom.
/// @dev pubSignals order: [merkleRoot, uint160(tokenAddress), nullifierHash, uint160(stealthRecipient)]
interface IEligibilityVerifier {
    function verifyProof(
        uint256[2] calldata _pA,
        uint256[2][2] calldata _pB,
        uint256[2] calldata _pC,
        uint256[4] calldata _pubSignals
    ) external view returns (bool);
}
