// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Initializable} from "@openzeppelin/contracts/proxy/utils/Initializable.sol";
import {IOpenFourTradeModule} from "../../interfaces/IOpenFourTradeModule.sol";
import {IOpenFourModuleSchema} from "../../interfaces/IOpenFourModuleSchema.sol";
import {IOpenFourToken} from "../../interfaces/IOpenFourToken.sol";
import {IEligibilityVerifier} from "../../interfaces/IEligibilityVerifier.sol";
import {OpenFourTypes, ParamDescriptor, ModuleEncodeSchema} from "../../libraries/OpenFourTypes.sol";
import {ZeroXFourTypes} from "../../libraries/ZeroXFourTypes.sol";

interface IZeroXFourCustomDataView {
    function getPrivacyConfig()
        external
        view
        returns (
            uint64 commitEnd,
            uint64 revealEnd,
            bytes32 zkMerkleRoot,
            uint256 maxPerParticipant,
            address authorizedRouter,
            address zkVerifier
        );

    function usedCommitments(bytes32 commitId) external view returns (bool);
    function usedNullifiers(bytes32 nullifierHash) external view returns (bool);
    function purchasedByNullifier(bytes32 nullifierHash) external view returns (uint256);
    function purchasedByCommitter(address committer) external view returns (uint256);
}

/// @title ZeroXFourTradeModule
/// @notice View-only OpenFour trade-policy module enforcing:
///         Phase 1 (Commit): blocks all plaintext buys/sells to eliminate 0-block sniping.
///         Phase 2 (Reveal): requires ZeroXFourRouter + valid Commitment + optional Groth16 ZK proof + cap.
///         Phase 3 (Open):   opens standard bonding-curve buys/sells for full Four.meme ecosystem compatibility.
contract ZeroXFourTradeModule is Initializable, IOpenFourTradeModule, IOpenFourModuleSchema {
    error MissingCustomData(address token);
    error SealedWindowActive(uint64 commitEnd);
    error SellLockedDuringReveal(uint64 revealEnd);
    error RouterRequiredDuringReveal(address expectedRouter);
    error InvalidRevealProof();
    error CommitmentAlreadyUsed(bytes32 commitId);
    error NullifierAlreadyUsed(bytes32 nullifierHash);
    error InvalidZkProof();
    error ParticipantCapExceeded(uint256 purchased, uint256 maxPerParticipant);

    uint16 private constant MAX_FEE_BPS = 1000; // 10% hard safety ceiling

    struct Params {
        uint256 maxBuyAmount;
        uint256 maxSellAmount;
        uint16 buyFeeBps;
        uint16 sellFeeBps;
        address feeRecipient;
    }

    address public boundToken;
    address public fourCore;
    Params public config;
    bytes private _initParams;
    string private _moduleVersion;

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    function init(address token, address fourCore_, bytes calldata rawParams, string calldata moduleVersion_)
        external
        override
        initializer
    {
        require(token != address(0) && fourCore_ != address(0), "0x4Trade: zero address");
        Params memory c = abi.decode(rawParams, (Params));
        require(c.maxBuyAmount > 0, "0x4Trade: zero maxBuyAmount");
        require(c.buyFeeBps <= MAX_FEE_BPS && c.sellFeeBps <= MAX_FEE_BPS, "0x4Trade: fee too high");
        require((c.buyFeeBps == 0 && c.sellFeeBps == 0) || c.feeRecipient != address(0), "0x4Trade: zero feeRecipient");

        boundToken = token;
        fourCore = fourCore_;
        config = c;
        _initParams = rawParams;
        _moduleVersion = moduleVersion_;
    }

    function descriptor() external view override returns (bytes8 tagId, string memory tag, string memory version) {
        tag = "module.trade.zeroxfour_privacy";
        return (bytes8(keccak256(bytes(tag))), tag, _moduleVersion);
    }

    function evaluate(OpenFourTypes.TradeContext calldata ctx)
        external
        view
        override
        returns (OpenFourTypes.TradeResult memory)
    {
        require(fourCore != address(0), "0x4Trade: not initialized");
        require(ctx.token == boundToken, "0x4Trade: wrong token");

        address customData = IOpenFourToken(ctx.token).customData();
        if (customData == address(0)) {
            return _blocked(abi.encodeWithSelector(MissingCustomData.selector, ctx.token));
        }

        (
            uint64 commitEnd,
            uint64 revealEnd,
            bytes32 zkMerkleRoot,
            uint256 maxPerParticipant,
            address authorizedRouter,
            address zkVerifier
        ) = IZeroXFourCustomDataView(customData).getPrivacyConfig();

        // Phase 1: Sealed Commit Window — block all plaintext buys & sells
        if (ctx.timestamp < commitEnd) {
            return _blocked(abi.encodeWithSelector(SealedWindowActive.selector, commitEnd));
        }

        // Phase 2: Reveal Window — router-gated settlement with optional Groth16 ZK verification
        if (ctx.timestamp < revealEnd) {
            if (!ctx.isBuy) {
                return _blocked(abi.encodeWithSelector(SellLockedDuringReveal.selector, revealEnd));
            }
            if (ctx.trader != authorizedRouter) {
                return _blocked(abi.encodeWithSelector(RouterRequiredDuringReveal.selector, authorizedRouter));
            }
            return _evaluateReveal(ctx, customData, zkMerkleRoot, maxPerParticipant, zkVerifier);
        }

        // Phase 3: Open Bonding Curve — open to direct OpenFourCore calls AND ZeroXFourRouter stealth buys
        if (ctx.isBuy) {
            return _allowed(config.maxBuyAmount, config.buyFeeBps);
        }
        uint256 maxSell = config.maxSellAmount == 0 ? type(uint256).max : config.maxSellAmount;
        return _allowed(maxSell, config.sellFeeBps);
    }

    function _evaluateReveal(
        OpenFourTypes.TradeContext calldata ctx,
        address customData,
        bytes32 zkMerkleRoot,
        uint256 maxPerParticipant,
        address zkVerifier
    ) internal view returns (OpenFourTypes.TradeResult memory) {
        if (ctx.proof.length < 32 * 12) {
            return _blocked(abi.encodeWithSelector(InvalidRevealProof.selector));
        }

        ZeroXFourTypes.RevealProof memory rp = abi.decode(ctx.proof, (ZeroXFourTypes.RevealProof));
        if (rp.commitId == bytes32(0) || rp.stealthRecipient == address(0)) {
            return _blocked(abi.encodeWithSelector(InvalidRevealProof.selector));
        }

        IZeroXFourCustomDataView cd = IZeroXFourCustomDataView(customData);
        if (cd.usedCommitments(rp.commitId)) {
            return _blocked(abi.encodeWithSelector(CommitmentAlreadyUsed.selector, rp.commitId));
        }

        uint256 purchased;
        if (zkMerkleRoot != bytes32(0)) {
            if (rp.nullifierHash == bytes32(0)) {
                return _blocked(abi.encodeWithSelector(InvalidZkProof.selector));
            }

            uint256[4] memory pubSignals = [
                uint256(zkMerkleRoot),
                uint256(uint160(ctx.token)),
                uint256(rp.nullifierHash),
                uint256(uint160(rp.stealthRecipient))
            ];
            bool ok = IEligibilityVerifier(zkVerifier).verifyProof(rp.pA, rp.pB, rp.pC, pubSignals);
            if (!ok) {
                return _blocked(abi.encodeWithSelector(InvalidZkProof.selector));
            }
            // Enforce cumulative per-identity allocation cap across split commits using deterministic nullifierHash
            purchased = cd.purchasedByNullifier(rp.nullifierHash);
        } else {
            purchased = cd.purchasedByCommitter(rp.committer);
        }

        if (purchased >= maxPerParticipant) {
            return _blocked(abi.encodeWithSelector(ParticipantCapExceeded.selector, purchased, maxPerParticipant));
        }

        uint256 remainingCap = maxPerParticipant - purchased;
        uint256 maxAmt = remainingCap < config.maxBuyAmount ? remainingCap : config.maxBuyAmount;
        return _allowed(maxAmt, config.buyFeeBps);
    }

    function _allowed(uint256 maxAmount, uint16 feeBps) internal view returns (OpenFourTypes.TradeResult memory) {
        OpenFourTypes.FeeTier[] memory fees;
        if (feeBps > 0) {
            fees = new OpenFourTypes.FeeTier[](1);
            fees[0] = OpenFourTypes.FeeTier({recipient: config.feeRecipient, bps: feeBps});
        } else {
            fees = new OpenFourTypes.FeeTier[](0);
        }
        return OpenFourTypes.TradeResult({
            allowed: true,
            minAmount: 0,
            maxAmount: maxAmount,
            fees: fees,
            revertData: ""
        });
    }

    function _blocked(bytes memory revertData) internal pure returns (OpenFourTypes.TradeResult memory) {
        return OpenFourTypes.TradeResult({
            allowed: false,
            minAmount: 0,
            maxAmount: 0,
            fees: new OpenFourTypes.FeeTier[](0),
            revertData: revertData
        });
    }

    function getInitParams() external view override returns (bytes memory) {
        return _initParams;
    }

    function moduleEncodeSchema() external pure override returns (ModuleEncodeSchema memory) {
        ParamDescriptor[] memory p = new ParamDescriptor[](5);
        p[0] = ParamDescriptor({
            name: "maxBuyAmount",
            abiType: "uint256",
            decimals: 18,
            optional: false,
            title: "Max single buy amount (tokens)",
            defaultValue: "50000000",
            hint: "",
            minValue: "1",
            maxValue: ""
        });
        p[1] = ParamDescriptor({
            name: "maxSellAmount",
            abiType: "uint256",
            decimals: 18,
            optional: true,
            title: "Max single sell amount (0 = unlimited)",
            defaultValue: "0",
            hint: "0 means unlimited during Open Curve.",
            minValue: "0",
            maxValue: ""
        });
        p[2] = ParamDescriptor({
            name: "buyFeeBps",
            abiType: "uint16",
            decimals: 0,
            optional: true,
            title: "Extra buy fee (bps)",
            defaultValue: "0",
            hint: "0-1000 bps",
            minValue: "0",
            maxValue: "1000"
        });
        p[3] = ParamDescriptor({
            name: "sellFeeBps",
            abiType: "uint16",
            decimals: 0,
            optional: true,
            title: "Extra sell fee (bps)",
            defaultValue: "0",
            hint: "0-1000 bps",
            minValue: "0",
            maxValue: "1000"
        });
        p[4] = ParamDescriptor({
            name: "feeRecipient",
            abiType: "address",
            decimals: 0,
            optional: true,
            title: "Fee recipient",
            defaultValue: "0x0000000000000000000000000000000000000000",
            hint: "Required when buyFeeBps or sellFeeBps > 0.",
            minValue: "",
            maxValue: ""
        });
        return ModuleEncodeSchema("trade", 1, p);
    }
}
