// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Initializable} from "@openzeppelin/contracts/proxy/utils/Initializable.sol";
import {IOpenFourCustomDataModule} from "./openfour/interfaces/IOpenFourCustomDataModule.sol";
import {IOpenFourModuleSchema} from "./openfour/interfaces/IOpenFourModuleSchema.sol";
import {OpenFourTypes, ParamDescriptor, ModuleEncodeSchema} from "./openfour/libraries/OpenFourTypes.sol";
import {IZeroXFourCustomData} from "./interfaces/IZeroXFourCustomData.sol";

/// @title ZeroXFourCustomDataModule
/// @notice Per-token immutable launch configuration + single batch-buy receipt + migration hook recorder.
contract ZeroXFourCustomDataModule is
    Initializable,
    IOpenFourCustomDataModule,
    IOpenFourModuleSchema,
    IZeroXFourCustomData
{
    uint16 public constant MIN_PARTICIPANTS = 3;
    uint16 public constant MAX_TREE_PARTICIPANTS = 4096;
    uint16 public constant MAX_ALLOWED_FEE_BPS = 2000;
    uint64 public constant MAX_START_DELAY = 7 days;
    uint64 public constant MAX_WINDOW_SECONDS = 7 days;
    uint64 public constant MAX_GRACE_SECONDS = 7 days;

    error OnlyCore();
    error ZeroAddress();
    error WrongToken();
    error InvalidDenomination(uint256 denomination);
    error InvalidParticipants(uint16 maxParticipants);
    error InvalidCap(uint256 capWei, uint256 denomination, uint256 maxTotal);
    error InvalidSchedule(uint64 windowSeconds, uint64 graceSeconds);
    error InvalidPriceOrFee(uint256 maxPriceWeiPerToken, uint16 maxFeeBps);
    error InvalidBatchCaller(address trader, bool isBuy);

    address public override token;
    address public override core;
    address public override pool;
    uint256 public override denomination;
    uint8 public override tier;
    uint256 public override capWei;
    uint16 public override maxParticipants;
    uint64 public override startTime;
    uint64 public override endTime;
    uint64 public override deadline;
    uint256 public override maxPriceWeiPerToken;
    uint16 public override maxFeeBps;

    bool public override batchExecuted;
    uint256 public override batchExecutedAmount;
    uint256 public override batchTraderQuote;
    uint256 public override batchCurveQuote;
    uint256 public override batchBlockNumber;

    bool public override migrated;
    uint256 public override migrateTotalRaised;
    uint256 public override migrateRemainingForSale;
    uint256 public override migrateTimestamp;

    string private _moduleVersion;

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    modifier onlyCore() {
        if (msg.sender != core) revert OnlyCore();
        _;
    }

    function tierOf(uint256 d) public pure returns (uint8 t, bool ok) {
        if (d == 0.01 ether) return (0, true);
        if (d == 0.05 ether) return (1, true);
        if (d == 0.10 ether) return (2, true);
        if (d == 0.50 ether) return (3, true);
        if (d == 1.00 ether) return (4, true);
        return (0, false);
    }

    function init(
        address token_,
        address core_,
        bytes calldata params,
        string calldata moduleVersion_
    ) external override initializer {
        if (token_ == address(0) || core_ == address(0)) revert ZeroAddress();
        LaunchConfig memory cfg = abi.decode(params, (LaunchConfig));
        if (cfg.pool == address(0)) revert ZeroAddress();

        (uint8 t, bool validTier) = tierOf(cfg.denomination);
        if (!validTier) revert InvalidDenomination(cfg.denomination);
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

        uint64 start_ = uint64(block.timestamp) + cfg.startDelay;
        uint64 end_ = start_ + cfg.windowSeconds;
        uint64 deadline_ = end_ + cfg.graceSeconds;

        token = token_;
        core = core_;
        pool = cfg.pool;
        denomination = cfg.denomination;
        tier = t;
        capWei = cfg.capWei;
        maxParticipants = cfg.maxParticipants;
        startTime = start_;
        endTime = end_;
        deadline = deadline_;
        maxPriceWeiPerToken = cfg.maxPriceWeiPerToken;
        maxFeeBps = cfg.maxFeeBps;
        _moduleVersion = moduleVersion_;
    }

    function descriptor() external view override returns (bytes8 tagId, string memory tag, string memory version) {
        tag = "module.data.0xfour.v1";
        return (bytes8(keccak256(bytes(tag))), tag, _moduleVersion);
    }

    function afterHook(OpenFourTypes.TradeHookContext calldata ctx) external override onlyCore {
        if (ctx.token != token) revert WrongToken();
        if (batchExecuted) {
            return;
        }
        if (!ctx.isBuy || ctx.trader != pool) {
            revert InvalidBatchCaller(ctx.trader, ctx.isBuy);
        }
        batchExecuted = true;
        batchExecutedAmount = ctx.executedAmount;
        batchTraderQuote = ctx.traderQuote;
        batchCurveQuote = ctx.curveQuote;
        batchBlockNumber = ctx.blockNumber;
    }

    function onMigrate(OpenFourTypes.MigrateHookContext calldata ctx) external override onlyCore {
        if (ctx.token != token) revert WrongToken();
        migrated = true;
        migrateTotalRaised = ctx.totalRaised;
        migrateRemainingForSale = ctx.remainingForSale;
        migrateTimestamp = ctx.timestamp;
    }

    function moduleEncodeSchema() external pure override returns (ModuleEncodeSchema memory) {
        ParamDescriptor[] memory p = new ParamDescriptor[](9);
        p[0] = ParamDescriptor("pool", "address", 0, false, "Launch Pool", "", "Trusted 0xFour LaunchPool address", "", "");
        p[1] = ParamDescriptor("denomination", "uint256", 18, false, "Ticket Size (BNB)", "0.05", "Fixed ticket denomination in BNB", "0.01", "1");
        p[2] = ParamDescriptor("capWei", "uint256", 18, false, "Settlement Budget Cap (BNB)", "0.5", "Maximum all-in settlement budget", "0.01", "4096");
        p[3] = ParamDescriptor("maxParticipants", "uint16", 0, false, "Max Tickets", "256", "Maximum ticket capacity (3..4096)", "3", "4096");
        p[4] = ParamDescriptor("startDelay", "uint64", 0, true, "Start Delay (s)", "0", "Seconds until join window opens", "0", "604800");
        p[5] = ParamDescriptor("windowSeconds", "uint64", 0, false, "Window Duration (s)", "300", "Join window duration in seconds", "1", "604800");
        p[6] = ParamDescriptor("graceSeconds", "uint64", 0, false, "Settlement Grace (s)", "3600", "Grace period before expiry cancel", "1", "604800");
        p[7] = ParamDescriptor("maxPriceWeiPerToken", "uint256", 0, false, "Max Unit Price (wei)", "1000000000000000000", "Max all-in wei per 1e18 token", "1", "");
        p[8] = ParamDescriptor("maxFeeBps", "uint16", 0, false, "Max Fee Cap (bps)", "500", "Maximum curve fee bps tolerated", "0", "2000");
        return ModuleEncodeSchema("customData", 1, p);
    }
}
