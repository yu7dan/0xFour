// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IOpenFourCurveModule} from "../interfaces/IOpenFourCurveModule.sol";
import {IOpenFourTradeModule} from "../interfaces/IOpenFourTradeModule.sol";
import {IOpenFourCustomDataModule} from "../interfaces/IOpenFourCustomDataModule.sol";
import {IOpenFourToken} from "../interfaces/IOpenFourToken.sol";
import {OpenFourTypes} from "../libraries/OpenFourTypes.sol";

/// @title MockZeroXFourCore
/// @notice Local unit-test harness replicating OpenFourCore's exact `buyByBudget` module dispatch
///         (Curve.evaluateReverse -> Trade.evaluate -> revertIfDisallowed -> token transfer -> CustomData.afterHook -> dust refund).
/// @dev Strictly for unit tests. Real OpenFourCore bytecode is exercised in the BSC Testnet Fork E2E suite.
contract MockZeroXFourCore {
    using SafeERC20 for IERC20;

    address public wrappedNative;
    function setWrappedNative(address wrapper) external { wrappedNative = wrapper; }

    mapping(address => uint256) public remainingForSale;
    mapping(address => uint256) public totalRaised;

    function phase() external pure returns (uint8) {
        return 1;
    }

    function registerToken(address token, uint256 saleAmount) external {
        remainingForSale[token] = saleAmount;
    }

    function sell(
        address token,
        uint256 amount,
        uint256 minReceiveAmount,
        uint256,
        bytes calldata proof
    ) external {
        IOpenFourToken tok = IOpenFourToken(token);
        OpenFourTypes.CurveResult memory cr = IOpenFourCurveModule(tok.curveModule()).evaluate(
            OpenFourTypes.CurveContext({
                token: token,
                trader: msg.sender,
                amount: amount,
                isBuy: false,
                remainingForSale: remainingForSale[token],
                totalRaised: totalRaised[token],
                timestamp: block.timestamp,
                proof: proof
            })
        );
        require(cr.executable && cr.quoteAmount >= minReceiveAmount, "MockCore: sell failed");

        OpenFourTypes.TradeResult memory tr = IOpenFourTradeModule(tok.tradeModule()).evaluate(
            OpenFourTypes.TradeContext({
                token: token,
                trader: msg.sender,
                amount: amount,
                isBuy: false,
                timestamp: block.timestamp,
                blockNumber: block.number,
                remainingForSale: remainingForSale[token],
                totalRaised: totalRaised[token],
                curveQuote: cr.quoteAmount,
                proof: proof
            })
        );
        OpenFourTypes.revertIfDisallowed(tr);

        IERC20(token).safeTransferFrom(msg.sender, address(this), amount);
        remainingForSale[token] += amount;
        totalRaised[token] = totalRaised[token] > cr.quoteAmount ? totalRaised[token] - cr.quoteAmount : 0;

        (bool ok,) = payable(msg.sender).call{value: cr.quoteAmount}("");
        require(ok, "MockCore: sell payout failed");
    }

    function buyByBudget(
        address token,
        uint256 maxPayAmount,
        uint256 minAmountOut,
        uint256,
        bytes calldata proof
    ) external payable {
        require(msg.value >= maxPayAmount, "MockCore: insufficient value");
        IOpenFourToken tok = IOpenFourToken(token);

        (uint256 tokenAmount, uint256 curveQuote) = IOpenFourCurveModule(tok.curveModule()).evaluateReverse(
            token,
            true,
            maxPayAmount,
            remainingForSale[token],
            totalRaised[token],
            block.timestamp
        );
        require(tokenAmount > 0 && tokenAmount >= minAmountOut, "MockCore: zero or below min");

        OpenFourTypes.TradeResult memory tr = IOpenFourTradeModule(tok.tradeModule()).evaluate(
            OpenFourTypes.TradeContext({
                token: token,
                trader: msg.sender,
                amount: tokenAmount,
                isBuy: true,
                timestamp: block.timestamp,
                blockNumber: block.number,
                remainingForSale: remainingForSale[token],
                totalRaised: totalRaised[token],
                curveQuote: curveQuote,
                proof: proof
            })
        );
        OpenFourTypes.revertIfDisallowed(tr);

        // Enforce TradeModule maxAmount cap just like OpenFourCore
        if (tr.maxAmount > 0 && tokenAmount > tr.maxAmount) {
            OpenFourTypes.CurveResult memory cr = IOpenFourCurveModule(tok.curveModule()).evaluate(
                OpenFourTypes.CurveContext({
                    token: token,
                    trader: msg.sender,
                    amount: tr.maxAmount,
                    isBuy: true,
                    remainingForSale: remainingForSale[token],
                    totalRaised: totalRaised[token],
                    timestamp: block.timestamp,
                    proof: proof
                })
            );
            require(cr.executable, cr.reason);
            tokenAmount = tr.maxAmount;
            curveQuote = cr.quoteAmount;
            require(tokenAmount >= minAmountOut, "MockCore: capped below min");
        }

        remainingForSale[token] -= tokenAmount;
        totalRaised[token] += curveQuote;

        IERC20(token).safeTransfer(msg.sender, tokenAmount);

        address cd = tok.customData();
        if (cd != address(0)) {
            IOpenFourCustomDataModule(cd).afterHook(
                OpenFourTypes.TradeHookContext({
                    token: token,
                    trader: msg.sender,
                    requestedAmount: tokenAmount,
                    executedAmount: tokenAmount,
                    isBuy: true,
                    timestamp: block.timestamp,
                    blockNumber: block.number,
                    curveQuote: curveQuote,
                    traderQuote: curveQuote,
                    proof: proof
                })
            );
        }

        uint256 dust = msg.value - curveQuote;
        if (dust > 0) {
            (bool ok,) = payable(msg.sender).call{value: dust}("");
            require(ok, "MockCore: dust refund failed");
        }
    }

    function triggerOnMigrate(address token) external {
        address cd = IOpenFourToken(token).customData();
        IOpenFourCustomDataModule(cd).onMigrate(
            OpenFourTypes.MigrateHookContext({
                vault: address(this),
                token: token,
                quoteAsset: address(0),
                creator: msg.sender,
                totalRaised: totalRaised[token],
                remainingForSale: remainingForSale[token],
                timestamp: block.timestamp
            })
        );
    }
}

contract TestRefundWrapper is ERC20("Test wrapped native", "TWBNB") {
    bool public mintEnabled = true;
    function disableMint() external { mintEnabled = false; }
    function deposit() external payable {
        if (mintEnabled) _mint(msg.sender, msg.value);
    }
}

interface ITestCommitRouter {
    function commitOrder(address token, bytes32 commitHash) external payable returns (bytes32);
}

// Deliberately has no payable receive or fallback.
contract TestContractWallet {
    function commit(ITestCommitRouter router, address token, bytes32 hash) external payable returns (bytes32) {
        return router.commitOrder{value: msg.value}(token, hash);
    }
}
