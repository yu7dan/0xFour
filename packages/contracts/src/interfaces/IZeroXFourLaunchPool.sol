// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IZeroXFourLaunchPool {
    function isSettling(address token) external view returns (bool);
    function isSettled(address token) external view returns (bool);
}
