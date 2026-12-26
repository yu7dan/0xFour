// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IClaimVerifier
/// @notice Groth16 BN254 verifier interface for `ZeroXFourClaimV1` (7 ordered public inputs).
interface IClaimVerifier {
    function verifyProof(
        uint256[2] calldata _pA,
        uint256[2][2] calldata _pB,
        uint256[2] calldata _pC,
        uint256[7] calldata _pubSignals
    ) external view returns (bool);
}
