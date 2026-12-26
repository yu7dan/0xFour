// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IZeroXFourCustomData {
    struct LaunchConfig {
        address pool;
        uint256 denomination;
        uint256 capWei;
        uint16 maxParticipants;
        uint64 startDelay;
        uint64 windowSeconds;
        uint64 graceSeconds;
        uint256 maxPriceWeiPerToken;
        uint16 maxFeeBps;
    }

    function token() external view returns (address);
    function core() external view returns (address);
    function pool() external view returns (address);
    function denomination() external view returns (uint256);
    function tier() external view returns (uint8);
    function capWei() external view returns (uint256);
    function maxParticipants() external view returns (uint16);
    function startTime() external view returns (uint64);
    function endTime() external view returns (uint64);
    function deadline() external view returns (uint64);
    function maxPriceWeiPerToken() external view returns (uint256);
    function maxFeeBps() external view returns (uint16);

    function batchExecuted() external view returns (bool);
    function batchExecutedAmount() external view returns (uint256);
    function batchTraderQuote() external view returns (uint256);
    function batchCurveQuote() external view returns (uint256);
    function batchBlockNumber() external view returns (uint256);

    function migrated() external view returns (bool);
    function migrateTotalRaised() external view returns (uint256);
    function migrateRemainingForSale() external view returns (uint256);
    function migrateTimestamp() external view returns (uint256);
}
