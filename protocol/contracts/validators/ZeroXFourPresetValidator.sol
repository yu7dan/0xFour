// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IOpenFourPresetValidator} from "../interfaces/IOpenFourPresetValidator.sol";
import {OpenFourTypes} from "../libraries/OpenFourTypes.sol";

/// @title ZeroXFourPresetValidator
/// @notice Cross-module invariant validator executed by OpenFourCore before deploying a 0xFour token.
contract ZeroXFourPresetValidator is IOpenFourPresetValidator {
    uint256 private constant TOKEN_UNIT = 1e18;
    uint16 private constant MAX_FEE_BPS = 1000;

    struct Bounds {
        uint256 expectedPresetId;
        address requiredRouter;
        address requiredVerifier;
        uint256 minRaiseAmount;
    }

    struct CurveParams {
        uint256 sealedSupplyCap;
        uint256 fairPrice;
        uint256 minPurchase;
        uint256 maxPurchase;
    }

    struct TradeParams {
        uint256 maxBuyAmount;
        uint256 maxSellAmount;
        uint16 buyFeeBps;
        uint16 sellFeeBps;
        address feeRecipient;
    }

    struct CustomDataParams {
        uint64 commitDuration;
        uint64 revealDuration;
        bytes32 zkMerkleRoot;
        uint256 maxPerParticipant;
        address authorizedRouter;
        address zkVerifier;
    }

    Bounds public bounds;

    constructor(Bounds memory bounds_) {
        bounds = bounds_;
    }

    function validate(uint256 presetId, OpenFourTypes.TokenInitParams calldata params) external view override {
        Bounds memory b = bounds;
        if (b.expectedPresetId != 0) {
            require(presetId == b.expectedPresetId, "0x4Val: wrong preset");
        }
        require(bytes(params.name).length > 0 && bytes(params.symbol).length > 0, "0x4Val: empty name/symbol");
        require(params.maxSupply > 0 && params.saleAmount > 0, "0x4Val: zero supply");
        require(params.saleAmount < params.maxSupply, "0x4Val: need LP reserve");
        require(params.raiseAmount > 0 && params.raiseAmount >= b.minRaiseAmount, "0x4Val: raise too low");
        require(params.quoteAsset != address(0), "0x4Val: zero quoteAsset");

        CurveParams memory curve = abi.decode(params.curveParams, (CurveParams));
        TradeParams memory trade = abi.decode(params.tradeParams, (TradeParams));
        CustomDataParams memory cd = abi.decode(params.customDataParams, (CustomDataParams));

        // Curve invariants: strictly rising bonding curve starting at fairPrice
        require(curve.sealedSupplyCap > 0 && curve.sealedSupplyCap < params.saleAmount, "0x4Val: bad sealedCap");
        require(curve.fairPrice > 0, "0x4Val: zero fairPrice");
        uint256 sealedQuote = Math.mulDiv(curve.sealedSupplyCap, curve.fairPrice, TOKEN_UNIT);
        require(sealedQuote < params.raiseAmount, "0x4Val: sealedQuote >= raise");
        uint256 bondSupply = params.saleAmount - curve.sealedSupplyCap;
        uint256 twoAvgBondPrice = Math.mulDiv(2 * (params.raiseAmount - sealedQuote), TOKEN_UNIT, bondSupply);
        require(twoAvgBondPrice > 2 * curve.fairPrice, "0x4Val: fairPrice >= avgPrice");
        require(curve.minPurchase > 0 && curve.maxPurchase >= curve.minPurchase, "0x4Val: bad purchase range");
        require(curve.maxPurchase <= params.saleAmount, "0x4Val: maxPurchase > sale");

        // Trade invariants
        require(trade.maxBuyAmount >= curve.minPurchase && trade.maxBuyAmount <= curve.maxPurchase, "0x4Val: bad maxBuy");
        require(trade.buyFeeBps <= MAX_FEE_BPS && trade.sellFeeBps <= MAX_FEE_BPS, "0x4Val: fee > 10%");
        require((trade.buyFeeBps == 0 && trade.sellFeeBps == 0) || trade.feeRecipient != address(0), "0x4Val: zero feeRecipient");

        // Privacy CustomData invariants
        require(cd.commitDuration > 0 && cd.revealDuration > 0, "0x4Val: zero window");
        require(cd.maxPerParticipant >= curve.minPurchase && cd.maxPerParticipant <= curve.sealedSupplyCap, "0x4Val: bad cap");
        require(cd.authorizedRouter != address(0), "0x4Val: zero router");
        if (b.requiredRouter != address(0)) {
            require(cd.authorizedRouter == b.requiredRouter, "0x4Val: router mismatch");
        }
        if (cd.zkMerkleRoot != bytes32(0)) {
            require(cd.zkVerifier != address(0), "0x4Val: zero verifier");
            if (b.requiredVerifier != address(0)) {
                require(cd.zkVerifier == b.requiredVerifier, "0x4Val: verifier mismatch");
            }
        }
    }
}
