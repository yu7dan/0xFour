// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IPoseidon2} from "./Poseidon2Bytecode.sol";

/// @title ZeroXFourDomainHash
/// @notice Canonical BN254 Poseidon(2) domain-separated hashing matching `packages/circuits` and `ARCHITECTURE.md` §5.1:
///         H(tag, x_1, ..., x_n) = fold_left(P2, P2(tag, n), [x_1, ..., x_n]).
library ZeroXFourDomainHash {
    uint256 internal constant BN254_FR =
        21888242871839275222246405745257275088548364400416034343698204186575808495617;
    uint256 internal constant PROTOCOL_VERSION = 1;

    uint256 internal constant TAG_LAUNCH = 1000;
    uint256 internal constant TAG_COMMIT = 1001;
    uint256 internal constant TAG_TICKET = 1002;
    uint256 internal constant TAG_TICKET_NODE = 1003;
    uint256 internal constant TAG_SPEND = 2002;
    uint256 internal constant TAG_PAYOUT = 2003;

    function _p2(IPoseidon2 p2, uint256 a, uint256 b) internal pure returns (uint256) {
        return p2.poseidon([a, b]);
    }

    function domainLaunch(
        IPoseidon2 p2,
        uint256 chainId,
        address pool,
        address token,
        uint256 launchId
    ) internal pure returns (uint256) {
        uint256 acc = _p2(p2, TAG_LAUNCH, 5);
        acc = _p2(p2, acc, PROTOCOL_VERSION);
        acc = _p2(p2, acc, chainId);
        acc = _p2(p2, acc, uint256(uint160(pool)));
        acc = _p2(p2, acc, uint256(uint160(token)));
        acc = _p2(p2, acc, launchId);
        return acc;
    }

    function ticketLeaf(
        IPoseidon2 p2,
        uint256 dL,
        address depositor,
        uint8 tier,
        uint256 commitment
    ) internal pure returns (uint256) {
        uint256 acc = _p2(p2, TAG_TICKET, 4);
        acc = _p2(p2, acc, dL);
        acc = _p2(p2, acc, uint256(uint160(depositor)));
        acc = _p2(p2, acc, uint256(tier));
        acc = _p2(p2, acc, commitment);
        return acc;
    }

    function ticketNode(IPoseidon2 p2, uint256 level, uint256 left, uint256 right) internal pure returns (uint256) {
        uint256 acc = _p2(p2, TAG_TICKET_NODE, 3);
        acc = _p2(p2, acc, level);
        acc = _p2(p2, acc, left);
        acc = _p2(p2, acc, right);
        return acc;
    }

    function payoutBind(
        IPoseidon2 p2,
        uint256 dL,
        uint256 nullifier,
        uint8 tier,
        address recipient,
        uint256 relayerPacked
    ) internal pure returns (uint256) {
        uint256 acc = _p2(p2, TAG_PAYOUT, 5);
        acc = _p2(p2, acc, dL);
        acc = _p2(p2, acc, nullifier);
        acc = _p2(p2, acc, uint256(tier));
        acc = _p2(p2, acc, uint256(uint160(recipient)));
        acc = _p2(p2, acc, relayerPacked);
        return acc;
    }
}
