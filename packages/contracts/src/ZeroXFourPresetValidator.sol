// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IOpenFourPresetValidator} from "./openfour/interfaces/IOpenFourPresetValidator.sol";
import {OpenFourTypes} from "./openfour/libraries/OpenFourTypes.sol";
import {IZeroXFourCustomData} from "./interfaces/IZeroXFourCustomData.sol";

/// @title ZeroXFourPresetValidator
/// @notice Cross-slot OpenFour preset validator enforcing WBNB quote, supply bounds,
///         empty tradeParams, trusted Pool binding, and valid launch schedule/denomination/cap bounds.
contract ZeroXFourPresetValidator is IOpenFourPresetValidator {
    uint16 public constant MIN_PARTICIPANTS = 3;
    uint16 public constant MAX_TREE_PARTICIPANTS = 4096;
    uint16 public constant MAX_ALLOWED_FEE_BPS = 2000;
    uint64 public constant MAX_START_DELAY = 7 days;
    uint64 public constant MAX_WINDOW_SECONDS = 7 days;
    uint64 public constant MAX_GRACE_SECONDS = 7 days;

    error ZeroAddress();
    error UnsupportedQuoteAsset(address quoteAsset);
    error InvalidSupplyConfig(uint256 maxSupply, uint256 saleAmount, uint256 raiseAmount);
    error NonEmptyTradeParams();
    error UntrustedPool(address provided, address expected);
    error InvalidDenomination(uint256 denomination);
    error InvalidParticipants(uint16 maxParticipants);
    error InvalidCap(uint256 capWei, uint256 denomination, uint256 maxTotal);
    error InvalidSchedule(uint64 windowSeconds, uint64 graceSeconds);
    error InvalidPriceOrFee(uint256 maxPriceWeiPerToken, uint16 maxFeeBps);

    address public immutable trustedPool;
    address public immutable wrappedNative;

    constructor(address trustedPool_, address wrappedNative_) {
        if (trustedPool_ == address(0) || wrappedNative_ == address(0)) revert ZeroAddress();
        trustedPool = trustedPool_;
        wrappedNative = wrappedNative_;
    }

    function validate(uint256, OpenFourTypes.TokenInitParams calldata params) external view override {
        if (params.quoteAsset != wrappedNative) revert UnsupportedQuoteAsset(params.quoteAsset);
        if (params.saleAmount == 0 || params.maxSupply <= params.saleAmount || params.raiseAmount == 0) {
            revert InvalidSupplyConfig(params.maxSupply, params.saleAmount, params.raiseAmount);
        }
        if (params.tradeParams.length != 0) revert NonEmptyTradeParams();

        IZeroXFourCustomData.LaunchConfig memory cfg =
            abi.decode(params.customDataParams, (IZeroXFourCustomData.LaunchConfig));

        if (cfg.pool != trustedPool) revert UntrustedPool(cfg.pool, trustedPool);
        if (
            cfg.denomination != 0.01 ether &&
            cfg.denomination != 0.05 ether &&
            cfg.denomination != 0.10 ether &&
            cfg.denomination != 0.50 ether &&
            cfg.denomination != 1.00 ether
        ) {
            revert InvalidDenomination(cfg.denomination);
        }
        if (cfg.maxParticipants < MIN_PARTICIPANTS || cfg.maxParticipants > MAX_TREE_PARTICIPANTS) {
            revert InvalidParticipants(cfg.maxParticipants);
        }
        uint256 maxTotal = uint256(cfg.maxParticipants) * cfg.denomination;
        if (cfg.capWei < cfg.denomination || cfg.capWei > maxTotal) {
            revert InvalidCap(cfg.capWei, cfg.denomination, maxTotal);
        }
        if (
            cfg.startDelay > MAX_START_DELAY || cfg.windowSeconds == 0 || cfg.windowSeconds > MAX_WINDOW_SECONDS
                || cfg.graceSeconds == 0 || cfg.graceSeconds > MAX_GRACE_SECONDS
        ) {
            revert InvalidSchedule(cfg.windowSeconds, cfg.graceSeconds);
        }
        if (cfg.maxPriceWeiPerToken == 0 || cfg.maxFeeBps > MAX_ALLOWED_FEE_BPS) {
            revert InvalidPriceOrFee(cfg.maxPriceWeiPerToken, cfg.maxFeeBps);
        }
    }
}
