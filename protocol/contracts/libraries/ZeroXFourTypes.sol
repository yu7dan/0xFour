// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @title ZeroXFourTypes
/// @notice Shared ABI payload structures passed through OpenFourCore's native `bytes proof` channel.
library ZeroXFourTypes {
    struct ZkProof {
        bytes32 nullifierHash;
        uint256[2] pA;
        uint256[2][2] pB;
        uint256[2] pC;
    }

    struct RevealProof {
        bytes32 commitId;
        address committer;
        address stealthRecipient;
        bytes32 nullifierHash;
        uint256[2] pA;
        uint256[2][2] pB;
        uint256[2] pC;
    }
}
