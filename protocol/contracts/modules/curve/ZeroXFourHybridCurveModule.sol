// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Initializable} from "@openzeppelin/contracts/proxy/utils/Initializable.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IOpenFourCurveModule} from "../../interfaces/IOpenFourCurveModule.sol";
import {IOpenFourModuleSchema} from "../../interfaces/IOpenFourModuleSchema.sol";
import {OpenFourTypes, ParamDescriptor, ModuleEncodeSchema} from "../../libraries/OpenFourTypes.sol";

/// @title ZeroXFourHybridCurveModule
/// @notice Continuous two-segment pricing curve for 0xFour privacy launches on OpenFour:
///         1) Uniform fair-launch floor for sold in [0, sealedSupplyCap] (eliminates Reveal gas wars).
///         2) Smooth linear-slope bonding curve for sold in [sealedSupplyCap, saleAmount] with zero
///            price discontinuity at the boundary, converging to `raiseAmount` at sell-out.
/// @dev Strictly view-only; OpenFourCore supplies live `remainingForSale` / `totalRaised` via CurveContext.
contract ZeroXFourHybridCurveModule is Initializable, IOpenFourCurveModule, IOpenFourModuleSchema {
    uint256 private constant TOKEN_UNIT = 1e18;

    /// @notice ABI-encoded curve configuration (single-tuple encoded per OpenFour schema spec).
    /// @param sealedSupplyCap Token units (1e18) sold at uniform fairPrice before bonding slope starts.
    /// @param fairPrice Uniform price per 1e18 token (in quote wei) during the sealed fair zone.
    /// @param minPurchase Minimum executable token amount per buy.
    /// @param maxPurchase Maximum executable token amount per single buy.
    struct Params {
        uint256 sealedSupplyCap;
        uint256 fairPrice;
        uint256 minPurchase;
        uint256 maxPurchase;
    }

    address public boundToken;
    address public fourCore;
    uint256 public saleAmount;
    uint256 public raiseAmount;
    uint256 public bondSupply;
    uint256 public endPrice;
    Params public params;
    bytes private _initParams;
    string private _moduleVersion;

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    function init(
        address token,
        address fourCore_,
        OpenFourTypes.TokenCreateParams calldata tokenParams,
        bytes calldata rawParams,
        string calldata moduleVersion_
    ) external override initializer {
        require(token != address(0) && fourCore_ != address(0), "0x4Curve: zero address");
        require(tokenParams.saleAmount > 0 && tokenParams.raiseAmount > 0, "0x4Curve: zero sale/raise");

        Params memory p = abi.decode(rawParams, (Params));
        require(p.fairPrice > 0, "0x4Curve: zero fairPrice");
        require(p.sealedSupplyCap > 0 && p.sealedSupplyCap < tokenParams.saleAmount, "0x4Curve: bad sealedCap");
        require(p.minPurchase > 0 && p.maxPurchase >= p.minPurchase, "0x4Curve: bad purchase bounds");

        uint256 sealedQuote = Math.mulDiv(p.sealedSupplyCap, p.fairPrice, TOKEN_UNIT);
        require(sealedQuote < tokenParams.raiseAmount, "0x4Curve: sealedQuote >= raise");

        uint256 bondSupply_ = tokenParams.saleAmount - p.sealedSupplyCap;
        uint256 bondQuoteTarget = tokenParams.raiseAmount - sealedQuote;
        // Trapezoid area: bondQuoteTarget = bondSupply * (fairPrice + endPrice) / (2 * 1e18)
        uint256 twoAvgBondPrice = Math.mulDiv(2 * bondQuoteTarget, TOKEN_UNIT, bondSupply_);
        require(twoAvgBondPrice > 2 * p.fairPrice, "0x4Curve: fairPrice >= avgPrice");
        uint256 endPrice_ = twoAvgBondPrice - p.fairPrice;

        boundToken = token;
        fourCore = fourCore_;
        saleAmount = tokenParams.saleAmount;
        raiseAmount = tokenParams.raiseAmount;
        bondSupply = bondSupply_;
        endPrice = endPrice_;
        params = p;
        _initParams = rawParams;
        _moduleVersion = moduleVersion_;
    }

    function descriptor() external view override returns (bytes8 tagId, string memory tag, string memory version) {
        tag = "module.curve.zeroxfour_hybrid";
        return (bytes8(keccak256(bytes(tag))), tag, _moduleVersion);
    }

    function evaluate(OpenFourTypes.CurveContext calldata ctx)
        external
        view
        override
        returns (OpenFourTypes.CurveResult memory)
    {
        require(fourCore != address(0), "0x4Curve: not initialized");
        require(ctx.token == boundToken, "0x4Curve: wrong token");
        if (ctx.amount == 0) {
            return OpenFourTypes.CurveResult(false, 0, 0, "amount is zero");
        }

        uint256 sold = saleAmount > ctx.remainingForSale ? saleAmount - ctx.remainingForSale : 0;

        if (ctx.isBuy) {
            if (ctx.remainingForSale == 0) {
                return OpenFourTypes.CurveResult(false, 0, 0, "sold out");
            }
            uint256 execAmount = ctx.amount;
            uint256 adjusted = 0;
            if (execAmount > ctx.remainingForSale) {
                execAmount = ctx.remainingForSale;
                adjusted = execAmount;
            }
            if (execAmount > params.maxPurchase) {
                execAmount = params.maxPurchase;
                adjusted = execAmount;
            }
            if (execAmount < params.minPurchase && execAmount < ctx.remainingForSale) {
                return OpenFourTypes.CurveResult(false, 0, 0, "below min purchase");
            }
            uint256 quote = _quoteRange(sold, sold + execAmount, true);
            return OpenFourTypes.CurveResult(true, quote, adjusted, "");
        }

        // Sell integrates symmetrically backward along the exact curve to preserve vault solvency.
        if (ctx.amount > sold) {
            return OpenFourTypes.CurveResult(false, 0, 0, "exceeds sold supply");
        }
        uint256 sellQuote = _quoteRange(sold - ctx.amount, sold, false);
        if (sellQuote > ctx.totalRaised) {
            sellQuote = ctx.totalRaised;
        }
        return OpenFourTypes.CurveResult(true, sellQuote, 0, "");
    }

    function evaluateReverse(
        address token,
        bool isBuy,
        uint256 quoteBudget,
        uint256 remainingForSale,
        uint256,
        uint256
    ) external view override returns (uint256 tokenAmount, uint256 curveQuote) {
        require(fourCore != address(0), "0x4Curve: not initialized");
        require(token == boundToken, "0x4Curve: wrong token");
        if (!isBuy || quoteBudget == 0 || remainingForSale == 0) {
            return (0, 0);
        }

        uint256 sold = saleAmount > remainingForSale ? saleAmount - remainingForSale : 0;
        uint256 hi = remainingForSale < params.maxPurchase ? remainingForSale : params.maxPurchase;

        // Fast-path: budget buys all remaining allowed tokens
        uint256 maxCost = _quoteRange(sold, sold + hi, true);
        if (maxCost <= quoteBudget) {
            return (hi, maxCost);
        }

        // Overflow-free exact monotonic binary search over [0, hi]
        uint256 lo = 0;
        for (uint256 i = 0; i < 96 && lo + 1 < hi; i++) {
            uint256 mid = lo + ((hi - lo) >> 1);
            if (_quoteRange(sold, sold + mid, true) <= quoteBudget) {
                lo = mid;
            } else {
                hi = mid;
            }
        }

        if (lo == 0 || (lo < params.minPurchase && lo < remainingForSale)) {
            return (0, 0);
        }
        return (lo, _quoteRange(sold, sold + lo, true));
    }

    function getInitialPrice() external view override returns (uint256) {
        require(fourCore != address(0), "0x4Curve: not initialized");
        return params.fairPrice;
    }

    function getLastPrice(address token, uint256 remainingForSale, uint256) external view override returns (uint256) {
        require(fourCore != address(0), "0x4Curve: not initialized");
        require(token == boundToken, "0x4Curve: wrong token");
        uint256 sold = saleAmount > remainingForSale ? saleAmount - remainingForSale : 0;
        return _spotPrice(sold);
    }

    function getLiquiditySnapshot(address token, uint256 remainingForSale, uint256 totalRaised)
        external
        view
        override
        returns (OpenFourTypes.CurveLiquiditySnapshot memory snapshot)
    {
        require(fourCore != address(0), "0x4Curve: not initialized");
        require(token == boundToken, "0x4Curve: wrong token");
        uint256 sold = saleAmount > remainingForSale ? saleAmount - remainingForSale : 0;
        snapshot.available = true;
        snapshot.initialQuoteLiquidity = raiseAmount;
        snapshot.initialTokenLiquidity = saleAmount;
        snapshot.currentQuoteLiquidity = totalRaised;
        snapshot.currentTokenLiquidity = remainingForSale;
        snapshot.remainingForSale = remainingForSale;
        snapshot.totalRaised = totalRaised;
        snapshot.lastPrice = _spotPrice(sold);
    }

    function getInitParams() external view override returns (bytes memory) {
        return _initParams;
    }

    function moduleEncodeSchema() external pure override returns (ModuleEncodeSchema memory) {
        ParamDescriptor[] memory p = new ParamDescriptor[](4);
        p[0] = ParamDescriptor({
            name: "sealedSupplyCap",
            abiType: "uint256",
            decimals: 18,
            optional: false,
            title: "Sealed fair-launch supply cap (tokens)",
            defaultValue: "320000000",
            hint: "Sold at uniform fairPrice before continuous bonding slope starts.",
            minValue: "1",
            maxValue: ""
        });
        p[1] = ParamDescriptor({
            name: "fairPrice",
            abiType: "uint256",
            decimals: 18,
            optional: false,
            title: "Uniform fair price (quote per token)",
            defaultValue: "0.000000015",
            hint: "Must be strictly below raiseAmount / saleAmount so bonding slope rises.",
            minValue: "0",
            maxValue: ""
        });
        p[2] = ParamDescriptor({
            name: "minPurchase",
            abiType: "uint256",
            decimals: 18,
            optional: false,
            title: "Minimum purchase (tokens)",
            defaultValue: "100",
            hint: "",
            minValue: "1",
            maxValue: ""
        });
        p[3] = ParamDescriptor({
            name: "maxPurchase",
            abiType: "uint256",
            decimals: 18,
            optional: false,
            title: "Maximum single purchase (tokens)",
            defaultValue: "50000000",
            hint: "",
            minValue: "1",
            maxValue: ""
        });
        return ModuleEncodeSchema("curve", 1, p);
    }

    /// @dev Continuous spot price P(sold) scaled by 1e18.
    function _spotPrice(uint256 sold) internal view returns (uint256) {
        if (sold <= params.sealedSupplyCap) {
            return params.fairPrice;
        }
        uint256 u = sold - params.sealedSupplyCap;
        if (u >= bondSupply) return endPrice;
        return params.fairPrice + Math.mulDiv(endPrice - params.fairPrice, u, bondSupply);
    }

    /// @dev Exact integral of P(s) over [s1, s2]. Rounds up on buys, down on sells.
    function _quoteRange(uint256 s1, uint256 s2, bool roundUp) internal view returns (uint256 totalQuote) {
        if (s2 <= s1) return 0;
        Math.Rounding rounding = roundUp ? Math.Rounding.Up : Math.Rounding.Down;

        // 1. Uniform fair-price portion in [0, sealedSupplyCap]
        if (s1 < params.sealedSupplyCap) {
            uint256 flatEnd = s2 < params.sealedSupplyCap ? s2 : params.sealedSupplyCap;
            totalQuote += Math.mulDiv(flatEnd - s1, params.fairPrice, TOKEN_UNIT, rounding);
        }

        // 2. Smooth linear-slope bonding portion in [sealedSupplyCap, saleAmount]
        if (s2 > params.sealedSupplyCap) {
            uint256 bondStart = s1 > params.sealedSupplyCap ? s1 : params.sealedSupplyCap;
            uint256 p1 = _spotPrice(bondStart);
            uint256 p2 = _spotPrice(s2);
            totalQuote += Math.mulDiv(s2 - bondStart, p1 + p2, 2 * TOKEN_UNIT, rounding);
        }
    }
}
