// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Initializable} from "@openzeppelin/contracts/proxy/utils/Initializable.sol";
import {IOpenFourTradeModule} from "./openfour/interfaces/IOpenFourTradeModule.sol";
import {IOpenFourModuleSchema} from "./openfour/interfaces/IOpenFourModuleSchema.sol";
import {IOpenFourToken} from "./openfour/interfaces/IOpenFourToken.sol";
import {OpenFourTypes, ParamDescriptor, ModuleEncodeSchema} from "./openfour/libraries/OpenFourTypes.sol";
import {IZeroXFourCustomData} from "./interfaces/IZeroXFourCustomData.sol";
import {IZeroXFourLaunchPool} from "./interfaces/IZeroXFourLaunchPool.sol";

/// @title ZeroXFourTradeModule
/// @notice Default-locked OpenFour trade gate: blocks all pre-settlement buys, sells, and creation presales;
///         permits exactly one atomic Pool batch buy during Settling, then hands off to standard open trading.
contract ZeroXFourTradeModule is Initializable, IOpenFourTradeModule, IOpenFourModuleSchema {
    error ZeroAddress();
    error ParamsNotEmpty();
    error NotInitialized();
    error WrongToken();
    error LaunchLocked();

    address public boundToken;
    address public fourCore;
    bytes private _initParams;
    string private _moduleVersion;

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    function init(
        address token_,
        address fourCore_,
        bytes calldata params,
        string calldata moduleVersion_
    ) external override initializer {
        if (token_ == address(0) || fourCore_ == address(0)) revert ZeroAddress();
        if (params.length != 0) revert ParamsNotEmpty();
        boundToken = token_;
        fourCore = fourCore_;
        _initParams = params;
        _moduleVersion = moduleVersion_;
    }

    function descriptor() external view override returns (bytes8 tagId, string memory tag, string memory version) {
        tag = "module.trade.0xfour.v1";
        return (bytes8(keccak256(bytes(tag))), tag, _moduleVersion);
    }

    function evaluate(OpenFourTypes.TradeContext calldata ctx)
        external
        view
        override
        returns (OpenFourTypes.TradeResult memory)
    {
        if (fourCore == address(0)) revert NotInitialized();
        if (ctx.token != boundToken) revert WrongToken();

        address customDataAddr = IOpenFourToken(boundToken).customData();
        if (customDataAddr == address(0)) {
            return _deny();
        }

        IZeroXFourCustomData cd = IZeroXFourCustomData(customDataAddr);
        address poolAddr = cd.pool();
        if (poolAddr == address(0)) {
            return _deny();
        }

        if (cd.batchExecuted()) {
            // In the settlement block itself, require the Pool to have flipped Settled
            // so callback re-entrancy cannot trade before settlement reconciliation commits.
            if (ctx.blockNumber == cd.batchBlockNumber()) {
                if (!IZeroXFourLaunchPool(poolAddr).isSettled(boundToken)) {
                    return _deny();
                }
            }
            return _allow();
        }

        // Pre-settlement: strictly locked except for the single atomic Pool batch buy.
        if (ctx.isBuy && ctx.trader == poolAddr && IZeroXFourLaunchPool(poolAddr).isSettling(boundToken)) {
            return _allow();
        }

        return _deny();
    }

    function moduleEncodeSchema() external pure override returns (ModuleEncodeSchema memory) {
        return ModuleEncodeSchema("trade", 1, new ParamDescriptor[](0));
    }

    function getInitParams() external view override returns (bytes memory) {
        return _initParams;
    }

    function _allow() private pure returns (OpenFourTypes.TradeResult memory) {
        return OpenFourTypes.TradeResult({
            allowed: true,
            minAmount: 0,
            maxAmount: type(uint256).max,
            fees: new OpenFourTypes.FeeTier[](0),
            revertData: ""
        });
    }

    function _deny() private pure returns (OpenFourTypes.TradeResult memory) {
        return OpenFourTypes.TradeResult({
            allowed: false,
            minAmount: 0,
            maxAmount: 0,
            fees: new OpenFourTypes.FeeTier[](0),
            revertData: abi.encodeWithSelector(LaunchLocked.selector)
        });
    }
}
