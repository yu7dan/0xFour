// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IOpenFourCore} from "./openfour/interfaces/IOpenFourCore.sol";
import {IOpenFourRegistry} from "./openfour/interfaces/IOpenFourRegistry.sol";
import {IOpenFourToken} from "./openfour/interfaces/IOpenFourToken.sol";
import {IOpenFourVault} from "./openfour/interfaces/IOpenFourVault.sol";
import {IWrappedNative} from "./openfour/interfaces/IWrappedNative.sol";
import {OpenFourTypes} from "./openfour/libraries/OpenFourTypes.sol";
import {IZeroXFourCustomData} from "./interfaces/IZeroXFourCustomData.sol";
import {IZeroXFourLaunchPool} from "./interfaces/IZeroXFourLaunchPool.sol";

interface IZeroXFourPresetValidatorView {
    function trustedPool() external view returns (address);
    function wrappedNative() external view returns (address);
}

/// @title ZeroXFourSpikePool
/// @notice Minimal Gate 0.5 settlement pool validating OpenFour 7-slot binding, locked-window buys,
///         single atomic batch execution (buyByBudget), P/T/Q reconciliation, N<3 cancel, and dust accounting.
contract ZeroXFourSpikePool is ReentrancyGuard, IZeroXFourLaunchPool {
    using SafeERC20 for IERC20;

    uint16 public constant MIN_PARTICIPANTS = 3;
    uint256 public constant WAD = 1e18;
    uint256 public constant BPS = 10_000;
    uint256 public constant BN254_FR =
        21888242871839275222246405745257275088548364400416034343698204186575808495617;
    bytes8 public constant TRADE_TAG_ID = bytes8(keccak256("module.trade.0xfour.v1"));
    bytes8 public constant CUSTOM_DATA_TAG_ID = bytes8(keccak256("module.data.0xfour.v1"));
    bytes32 private constant ERC1967_BEACON_SLOT =
        0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50;
    uint256 private constant NATIVE_REFUND_GAS_LIMIT = 30_000;

    enum Status {
        Unbound,
        Active,
        Settled,
        Cancelled
    }

    struct LaunchState {
        Status status;
        address validator;
        address tokenModule;
        address vault;
        address curveModule;
        address tradeModule;
        address migrateModule;
        address customData;
        uint256 launchId;
        uint256 initialSaleAmount;
        uint256 denomination;
        uint8 tier;
        uint256 capWei;
        uint16 maxParticipants;
        uint64 startTime;
        uint64 endTime;
        uint64 deadline;
        uint256 maxPriceWeiPerToken;
        uint16 maxFeeBps;
        uint16 participantCount;
        uint256 totalDeposited;
        uint256 netSpent;
        uint256 curveQuote;
        uint256 tokensAcquired;
        uint256 tokenPerTicket;
        uint256 refundPerTicket;
        uint256 dustToken;
        uint256 dustBnb;
        bool dustTokenPaid;
        bool dustBnbPaid;
        uint256 settledBlock;
    }

    error ZeroAddress();
    error UntrustedToken(string reason);
    error NotOpen();
    error LaunchFull();
    error WrongDenomination(uint256 sent, uint256 expected);
    error AlreadyJoined();
    error NotEnded();
    error AlreadyFinalized();
    error DeadlinePassed();
    error DeadlineNotReached();
    error NotSettled();
    error NotTerminal();
    error NotParticipant();
    error AlreadyRefunded();
    error NoRefundDue();
    error SettlementReconciliationFailed(string reason);
    error FeeCapExceeded(uint256 fee, uint256 maxFee);
    error MinOutNotMet(uint256 received, uint256 minOut);
    error UnexpectedNativeReceive();
    error NoDust();

    event Bound(address indexed token, uint256 indexed launchId, address customData, address vault);
    event Joined(address indexed token, uint256 indexed launchId, address indexed participant, uint16 index, uint256 amount);
    event Settled(
        address indexed token,
        uint256 indexed launchId,
        uint16 participantCount,
        uint256 totalDeposited,
        uint256 netSpent,
        uint256 curveQuote,
        uint256 tokensAcquired,
        uint256 tokenPerTicket,
        uint256 refundPerTicket,
        uint256 dustBnb,
        uint256 dustToken
    );
    event Cancelled(address indexed token, uint256 indexed launchId, string reason, uint16 participantCount, uint256 totalDeposited);
    event Refunded(address indexed token, uint256 indexed launchId, address indexed participant, uint256 amount, address asset);
    event DustPaid(address indexed token, uint256 indexed launchId, address asset, uint256 amount);

    IOpenFourRegistry public immutable registry;
    IOpenFourCore public immutable core;
    address public immutable wrappedNative;
    uint256 public immutable trustedPresetId;
    address public immutable treasury;

    mapping(address => LaunchState) public launches;
    mapping(address => mapping(address => bool)) public hasJoined;
    mapping(address => mapping(address => bool)) public hasRefunded;
    mapping(address => bool) private _settling;
    address private _activeSettlingToken;

    constructor(
        address registry_,
        address core_,
        uint256 trustedPresetId_,
        address treasury_
    ) {
        if (registry_ == address(0) || core_ == address(0) || treasury_ == address(0)) revert ZeroAddress();
        registry = IOpenFourRegistry(registry_);
        core = IOpenFourCore(core_);
        wrappedNative = core.wrappedNative();
        if (wrappedNative == address(0)) revert ZeroAddress();
        trustedPresetId = trustedPresetId_;
        treasury = treasury_;
    }

    receive() external payable {
        // Only accept native change returned by Core during an active settlement call.
        if (_activeSettlingToken == address(0) || msg.sender != address(core)) {
            revert UnexpectedNativeReceive();
        }
    }

    function isSettling(address token) external view override returns (bool) {
        return _settling[token];
    }

    function isSettled(address token) external view override returns (bool) {
        return launches[token].status == Status.Settled;
    }

    function getLaunch(address token) external view returns (LaunchState memory) {
        return launches[token];
    }

    /// @notice Permissionlessly validates all 7 OpenFour slots, trusted Preset metadata/validator,
    ///         Vault bindings & untouched inventory, and immutable CustomData rules.
    function bind(address token) public {
        LaunchState storage st = launches[token];
        if (st.status != Status.Unbound) return;

        (
            ,
            ,
            uint256 presetId,
            address rtToken,
            ,
            ,
            uint256 maxSupply,
            uint256 saleAmount,
            ,
            address quoteAsset,
            address vault,
            address curveModule,
            address tradeModule,
            address migrateModule,
            address tokenModule,
            address customData,
            ,
            bool exists,
            bool paused,
            bool antiSniperEnabled
        ) = core.tokens(token);

        if (!exists || rtToken != token) revert UntrustedToken("not in core");
        if (paused) revert UntrustedToken("token paused");
        if (presetId != trustedPresetId) revert UntrustedToken("wrong preset");
        if (antiSniperEnabled) revert UntrustedToken("antiSniper enabled");
        if (quoteAsset != wrappedNative) revert UntrustedToken("quote != WBNB");
        if (
            vault == address(0) || curveModule == address(0) || tradeModule == address(0)
                || migrateModule == address(0) || tokenModule == address(0) || customData == address(0)
        ) {
            revert UntrustedToken("missing slot");
        }
        if (maxSupply <= saleAmount || saleAmount == 0) revert UntrustedToken("bad supply");

        // Verify Preset metadata, active flag, validator identity/binding, and 7-slot Registry records & versions.
        OpenFourTypes.Preset memory preset = registry.getPreset(trustedPresetId);
        if (!preset.active || preset.validator == address(0) || preset.validator.code.length == 0) {
            revert UntrustedToken("preset inactive or unvalidated");
        }
        if (
            IZeroXFourPresetValidatorView(preset.validator).trustedPool() != address(this)
                || IZeroXFourPresetValidatorView(preset.validator).wrappedNative() != wrappedNative
        ) {
            revert UntrustedToken("untrusted preset validator");
        }
        IOpenFourRegistry.TokenImplRecord memory tokRec = registry.getTokenImpl(preset.tokenImplId);
        if (tokRec.implementation == address(0)) revert UntrustedToken("missing tokenImpl");

        // Cross-check token getters against Core runtime config.
        IOpenFourToken tok = IOpenFourToken(token);
        if (
            tok.vault() != vault || tok.curveModule() != curveModule || tok.tradeModule() != tradeModule
                || tok.migrateModule() != migrateModule || tok.tokenModule() != tokenModule
                || tok.customData() != customData
        ) {
            revert UntrustedToken("token slot mismatch");
        }

        // Verify all 7 slot descriptors & frozen versions match their registered Registry records.
        _requireTokenMatchesImpl(token, tokRec, "token impl mismatch");
        _requireModuleMatchesRegistry(tokenModule, preset.tokenModuleId, "tokenModule mismatch");
        _requireModuleMatchesRegistry(vault, preset.vaultModuleId, "vaultModule mismatch");
        _requireModuleMatchesRegistry(curveModule, preset.curveModuleId, "curveModule mismatch");
        _requireModuleMatchesRegistry(tradeModule, preset.tradeModuleId, "tradeModule mismatch");
        _requireModuleMatchesRegistry(migrateModule, preset.migrateModuleId, "migrateModule mismatch");
        _requireModuleMatchesRegistry(customData, preset.customDataId, "customDataModule mismatch");

        (bytes8 tradeTag,,) = IOpenFourToken(tradeModule).descriptor();
        (bytes8 customTag,,) = IOpenFourToken(customData).descriptor();
        if (tradeTag != TRADE_TAG_ID || customTag != CUSTOM_DATA_TAG_ID) {
            revert UntrustedToken("untrusted module tag");
        }

        // Cross-check Vault bindings, Trading phase (reject Created), and untouched sale inventory.
        IOpenFourVault v = IOpenFourVault(vault);
        if (v.tokenAddress() != token || v.fourCore() != address(core) || v.quoteAsset() != wrappedNative) {
            revert UntrustedToken("vault binding mismatch");
        }
        if (v.phase() != OpenFourTypes.Phase.Trading) revert UntrustedToken("vault not Trading");
        if (v.totalRaised() != 0 || v.remainingForSale() != saleAmount) revert UntrustedToken("vault inventory touched");

        // Cross-check immutable CustomData launch rules.
        IZeroXFourCustomData cd = IZeroXFourCustomData(customData);
        if (cd.token() != token || cd.core() != address(core) || cd.pool() != address(this)) {
            revert UntrustedToken("customData mismatch");
        }
        if (cd.batchExecuted()) revert UntrustedToken("batch already executed");

        // Read token.requestId() as launchId and enforce < BN254_FR.
        (bool okReq, bytes memory reqData) = token.staticcall(abi.encodeWithSignature("requestId()"));
        if (!okReq || reqData.length < 32) revert UntrustedToken("missing requestId");
        uint256 launchId = abi.decode(reqData, (uint256));
        if (launchId >= BN254_FR) revert UntrustedToken("launchId >= Fr");

        st.status = Status.Active;
        st.validator = preset.validator;
        st.tokenModule = tokenModule;
        st.vault = vault;
        st.curveModule = curveModule;
        st.tradeModule = tradeModule;
        st.migrateModule = migrateModule;
        st.customData = customData;
        st.launchId = launchId;
        st.initialSaleAmount = saleAmount;
        st.denomination = cd.denomination();
        st.tier = cd.tier();
        st.capWei = cd.capWei();
        st.maxParticipants = cd.maxParticipants();
        st.startTime = cd.startTime();
        st.endTime = cd.endTime();
        st.deadline = cd.deadline();
        st.maxPriceWeiPerToken = cd.maxPriceWeiPerToken();
        st.maxFeeBps = cd.maxFeeBps();

        emit Bound(token, launchId, customData, vault);
    }

    function _requireTokenMatchesImpl(
        address instance,
        IOpenFourRegistry.TokenImplRecord memory tokRec,
        string memory errMsg
    ) internal view {
        (bytes8 instTag,, string memory instVer) = IOpenFourToken(instance).descriptor();
        (bytes8 implTag,,) = IOpenFourToken(tokRec.implementation).descriptor();
        if (
            instTag == bytes8(0) || instTag != implTag
                || keccak256(bytes(instVer)) != keccak256(bytes(tokRec.version))
        ) {
            revert UntrustedToken(errMsg);
        }
    }

    function _requireModuleMatchesRegistry(address instance, bytes32 moduleKey, string memory errMsg) internal view {
        IOpenFourRegistry.ModuleRecord memory rec = registry.getModule(moduleKey);
        address impl = registry.getModuleImplementation(moduleKey);
        if (!rec.active || impl == address(0)) revert UntrustedToken(errMsg);
        (bytes8 instTag,, string memory instVer) = IOpenFourToken(instance).descriptor();
        (bytes8 implTag,,) = IOpenFourToken(impl).descriptor();
        if (
            instTag == bytes8(0) || instTag != implTag
                || keccak256(bytes(instVer)) != keccak256(bytes(rec.metadata.version))
        ) {
            revert UntrustedToken(errMsg);
        }
    }

    /// @dev Re-verifies live trading preconditions against the FULL bound 7-slot + validator snapshot
    ///      before accepting deposits (`join`) or executing a qualified batch purchase (`finalize` with N >= 3).
    ///      Never called on cancel or refund paths.
    function _requireLiveTradingPreconditions(address token, LaunchState storage st) internal view {
        (
            ,
            ,
            uint256 presetId,
            address rtToken,
            ,
            ,
            ,
            ,
            ,
            address quoteAsset,
            address vault,
            address curveModule,
            address tradeModule,
            address migrateModule,
            address tokenModule,
            address customData,
            ,
            bool exists,
            bool paused,
            bool antiSniperEnabled
        ) = core.tokens(token);

        if (!exists || rtToken != token || paused) revert UntrustedToken("token unavailable or paused");
        if (presetId != trustedPresetId || antiSniperEnabled || quoteAsset != wrappedNative) {
            revert UntrustedToken("core config drifted");
        }
        if (
            tokenModule != st.tokenModule || vault != st.vault || curveModule != st.curveModule
                || tradeModule != st.tradeModule || migrateModule != st.migrateModule || customData != st.customData
        ) {
            revert UntrustedToken("slot drifted");
        }
        OpenFourTypes.Preset memory preset = registry.getPreset(trustedPresetId);
        if (!preset.active) revert UntrustedToken("preset inactive");
        if (preset.validator != st.validator) revert UntrustedToken("validator drifted");

        IOpenFourVault v = IOpenFourVault(st.vault);
        if (v.phase() != OpenFourTypes.Phase.Trading) revert UntrustedToken("vault not Trading");
        if (v.totalRaised() != 0 || v.remainingForSale() != st.initialSaleAmount) {
            revert UntrustedToken("vault inventory drifted");
        }
        if (IZeroXFourCustomData(st.customData).batchExecuted()) revert UntrustedToken("batch already executed");
    }

    function join(address token) external payable nonReentrant {
        bind(token);
        LaunchState storage st = launches[token];
        if (st.status != Status.Active) revert NotOpen();
        _requireLiveTradingPreconditions(token, st);
        if (block.timestamp < st.startTime || block.timestamp >= st.endTime) revert NotOpen();
        if (st.participantCount >= st.maxParticipants) revert LaunchFull();
        if (msg.value != st.denomination) revert WrongDenomination(msg.value, st.denomination);
        if (hasJoined[token][msg.sender]) revert AlreadyJoined();

        uint16 idx = st.participantCount;
        hasJoined[token][msg.sender] = true;
        st.participantCount = idx + 1;
        st.totalDeposited += msg.value;

        emit Joined(token, st.launchId, msg.sender, idx, msg.value);
    }

    function finalize(address token) external nonReentrant returns (uint256 netSpent, uint256 tokensAcquired) {
        bind(token);
        LaunchState storage st = launches[token];
        if (st.status != Status.Active) revert AlreadyFinalized();
        if (block.timestamp < st.endTime) revert NotEnded();

        uint16 n = st.participantCount;
        if (n < MIN_PARTICIPANTS) {
            // Permissionless cancellation for N < 3: never depends on Registry/paused state.
            st.status = Status.Cancelled;
            st.refundPerTicket = n == 0 ? 0 : st.denomination;
            emit Cancelled(token, st.launchId, "insufficient_participants", n, st.totalDeposited);
            return (0, 0);
        }

        if (block.timestamp >= st.deadline) revert DeadlinePassed();
        _requireLiveTradingPreconditions(token, st);

        uint256 dTotal = st.totalDeposited;
        uint256 uBudget = dTotal < st.capWei ? dTotal : st.capWei;
        uint256 minOut = _ceilDiv(uBudget * WAD, st.maxPriceWeiPerToken);
        if (minOut < uint256(n)) {
            minOut = uint256(n);
        }

        uint256 nativeBefore = address(this).balance;
        uint256 tokenBefore = IERC20(token).balanceOf(address(this));

        _settling[token] = true;
        _activeSettlingToken = token;
        core.buyByBudget{value: uBudget}(token, uBudget, minOut, 0, "");
        _activeSettlingToken = address(0);
        _settling[token] = false;

        uint256 nativeAfter = address(this).balance;
        uint256 tokenAfter = IERC20(token).balanceOf(address(this));

        if (nativeAfter > nativeBefore) revert SettlementReconciliationFailed("native increased");
        uint256 pSpent = nativeBefore - nativeAfter;
        uint256 tAcquired = tokenAfter - tokenBefore;

        IZeroXFourCustomData cd = IZeroXFourCustomData(st.customData);
        if (!cd.batchExecuted()) revert SettlementReconciliationFailed("hook not executed");
        uint256 qCurve = cd.batchCurveQuote();
        if (pSpent == 0 || pSpent > uBudget) revert SettlementReconciliationFailed("bad net spent");
        if (qCurve == 0 || qCurve > pSpent) revert SettlementReconciliationFailed("bad curve quote");
        if (pSpent != cd.batchTraderQuote()) revert SettlementReconciliationFailed("traderQuote mismatch");
        if (tAcquired != cd.batchExecutedAmount()) revert SettlementReconciliationFailed("token delta mismatch");
        if (tAcquired < minOut) revert MinOutNotMet(tAcquired, minOut);
        if ((pSpent - qCurve) * BPS > qCurve * uint256(st.maxFeeBps)) {
            revert FeeCapExceeded(pSpent - qCurve, (qCurve * uint256(st.maxFeeBps)) / BPS);
        }

        uint256 qPerTicket = tAcquired / uint256(n);
        uint256 dustToken = tAcquired - (qPerTicket * uint256(n));
        uint256 totalRefundPool = dTotal - pSpent;
        uint256 rPerTicket = totalRefundPool / uint256(n);
        uint256 dustBnb = totalRefundPool - (rPerTicket * uint256(n));

        st.status = Status.Settled;
        st.netSpent = pSpent;
        st.curveQuote = qCurve;
        st.tokensAcquired = tAcquired;
        st.tokenPerTicket = qPerTicket;
        st.refundPerTicket = rPerTicket;
        st.dustToken = dustToken;
        st.dustBnb = dustBnb;
        st.settledBlock = block.number;

        emit Settled(
            token,
            st.launchId,
            n,
            dTotal,
            pSpent,
            qCurve,
            tAcquired,
            qPerTicket,
            rPerTicket,
            dustBnb,
            dustToken
        );
        return (pSpent, tAcquired);
    }

    /// @notice Permissionless expiry cancellation once `block.timestamp >= deadline`.
    ///         Never depends on Registry active status or Core pause status once bound.
    function cancelExpired(address token) external nonReentrant {
        LaunchState storage st = launches[token];
        if (st.status == Status.Unbound) {
            bind(token);
        }
        if (st.status != Status.Active) revert AlreadyFinalized();
        if (block.timestamp < st.deadline) revert DeadlineNotReached();

        uint16 n = st.participantCount;
        st.status = Status.Cancelled;
        st.refundPerTicket = n == 0 ? 0 : st.denomination;
        emit Cancelled(token, st.launchId, "deadline_expired", n, st.totalDeposited);
    }

    function refundFor(address token, address participant) external nonReentrant {
        LaunchState storage st = launches[token];
        if (st.status != Status.Settled && st.status != Status.Cancelled) revert NotTerminal();
        if (!hasJoined[token][participant]) revert NotParticipant();
        if (hasRefunded[token][participant]) revert AlreadyRefunded();
        uint256 amount = st.refundPerTicket;
        if (amount == 0) revert NoRefundDue();

        hasRefunded[token][participant] = true;

        // Bounded-gas native transfer with zero return-data copy to prevent return-bombing.
        bool ok;
        assembly ("memory-safe") {
            ok := call(NATIVE_REFUND_GAS_LIMIT, participant, amount, 0, 0, 0, 0)
        }
        if (ok) {
            emit Refunded(token, st.launchId, participant, amount, address(0));
            return;
        }

        // Fallback: wrap to trusted WBNB and safeTransfer to participant.
        IWrappedNative(wrappedNative).deposit{value: amount}();
        IERC20(wrappedNative).safeTransfer(participant, amount);
        emit Refunded(token, st.launchId, participant, amount, wrappedNative);
    }

    function collectDust(address token) external nonReentrant {
        LaunchState storage st = launches[token];
        if (st.status != Status.Settled) revert NotSettled();

        bool paidAny = false;
        if (st.dustToken > 0 && !st.dustTokenPaid) {
            st.dustTokenPaid = true;
            IERC20(token).safeTransfer(treasury, st.dustToken);
            emit DustPaid(token, st.launchId, token, st.dustToken);
            paidAny = true;
        }
        if (st.dustBnb > 0 && !st.dustBnbPaid) {
            st.dustBnbPaid = true;
            IWrappedNative(wrappedNative).deposit{value: st.dustBnb}();
            IERC20(wrappedNative).safeTransfer(treasury, st.dustBnb);
            emit DustPaid(token, st.launchId, wrappedNative, st.dustBnb);
            paidAny = true;
        }
        if (!paidAny) revert NoDust();
    }

    function _ceilDiv(uint256 a, uint256 b) private pure returns (uint256) {
        return a == 0 ? 0 : ((a - 1) / b) + 1;
    }
}
