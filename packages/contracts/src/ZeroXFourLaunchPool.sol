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
import {OpenFourTypes, ModuleEncodeSchema} from "./openfour/libraries/OpenFourTypes.sol";
import {IZeroXFourCustomData} from "./interfaces/IZeroXFourCustomData.sol";
import {IZeroXFourLaunchPool} from "./interfaces/IZeroXFourLaunchPool.sol";
import {IClaimVerifier} from "./interfaces/IClaimVerifier.sol";
import {IPoseidon2} from "./libraries/Poseidon2Bytecode.sol";
import {ZeroXFourDomainHash} from "./libraries/ZeroXFourDomainHash.sol";

interface IZeroXFourPresetValidatorView {
    function trustedPool() external view returns (address);
    function wrappedNative() external view returns (address);
}

interface IZeroXFourTradeView {
    function boundToken() external view returns (address);
    function fourCore() external view returns (address);
}

/// @title ZeroXFourLaunchPool
/// @notice Production P0 Launch-Only private fair-launch pool for OpenFour & Four.meme:
///         - Single fixed denomination per launch, 1 ticket per address per launch, Depth-12 Poseidon Merkle tree (<= 4096)
///         - Full 7-slot + validator OpenFour binding and live precondition verification
///         - Single atomic `Core.buyByBudget` settlement with exact P/T/Q hook reconciliation, minOut, fee cap, and dust ledger
///         - N < 3 permissionless cancellation + deadline expiry cancellation + bounded-gas WBNB-fallback per-address refunds
///         - Groth16 `zkClaim` into any fresh 0-BNB recipient (v1 sponsored relayerPacked == 0)
contract ZeroXFourLaunchPool is ReentrancyGuard, IZeroXFourLaunchPool {
    using SafeERC20 for IERC20;

    uint16 public constant MIN_PARTICIPANTS = 3;
    uint16 public constant MAX_TREE_LEAVES = 4096;
    uint256 public constant MERKLE_DEPTH = 12;
    uint256 public constant WAD = 1e18;
    uint256 public constant BPS = 10_000;
    uint256 public constant BN254_FR = ZeroXFourDomainHash.BN254_FR;
    bytes8 public constant TRADE_TAG_ID = bytes8(keccak256("module.trade.0xfour.v1"));
    bytes8 public constant CUSTOM_DATA_TAG_ID = bytes8(keccak256("module.data.0xfour.v1"));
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
        bytes32 presetSnapshotHash;
        uint256 launchId;
        uint256 domainLaunch;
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
        uint256 currentRoot;
        uint256 finalRoot;
        uint256 totalDeposited;
        uint256 netSpent;
        uint256 curveQuote;
        uint256 tokensAcquired;
        uint256 tokenPerTicket;
        uint256 refundPerTicket;
        uint256 claimedTokens;
        uint256 unclaimedTokens;
        uint256 paidRefunds;
        uint256 dueRefunds;
        uint256 dustToken;
        uint256 dustBnb;
        uint256 unpaidDustToken;
        uint256 unpaidDustBnb;
        uint256 settledBlock;
    }

    error ZeroAddress();
    error UntrustedToken(string reason);
    error NotOpen();
    error LaunchFull();
    error WrongDenomination(uint256 sent, uint256 expected);
    error AlreadyJoined();
    error InvalidCommitment();
    error ZeroLeaf();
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
    error NonCanonicalSignal(uint256 index, uint256 value);
    error RootMismatch();
    error DomainMismatch();
    error TierMismatch();
    error InvalidRecipient();
    error InvalidRelayerPacked();
    error InvalidPayoutBind();
    error AlreadySpent();
    error InvalidProof();

    event Bound(address indexed token, uint256 indexed launchId, uint256 domainLaunch, address customData, address vault);
    event Joined(
        address indexed token,
        uint256 indexed launchId,
        address indexed participant,
        uint16 index,
        uint256 commitment,
        uint256 leaf,
        uint256 root,
        uint256 denomination
    );
    event Settled(
        address indexed token,
        uint256 indexed launchId,
        uint256 finalRoot,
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
    event Cancelled(
        address indexed token,
        uint256 indexed launchId,
        string reason,
        uint16 participantCount,
        uint256 totalDeposited
    );
    event Refunded(
        address indexed token,
        uint256 indexed launchId,
        address indexed participant,
        uint256 amount,
        address asset
    );
    event Claimed(
        address indexed token,
        uint256 indexed launchId,
        uint256 indexed nullifier,
        address recipient,
        uint256 amount,
        address submitter
    );
    event DustPaid(address indexed token, uint256 indexed launchId, address asset, uint256 amount);

    IOpenFourRegistry public immutable registry;
    IOpenFourCore public immutable core;
    address public immutable wrappedNative;
    uint256 public immutable trustedPresetId;
    address public immutable treasury;
    IPoseidon2 public immutable poseidon2;
    IClaimVerifier public immutable claimVerifier;

    uint256[13] public merkleZeros;
    uint256 public totalNativeLiability;
    mapping(address => uint256) public totalTokenLiability;

    mapping(address => LaunchState) private _launches;
    mapping(address => uint256[12]) private _filledSubtrees;
    mapping(address => mapping(address => bool)) public hasJoined;
    mapping(address => mapping(address => bool)) public hasRefunded;
    mapping(uint256 => mapping(uint256 => bool)) public spent;
    mapping(address => bool) private _settling;
    address private _activeSettlingToken;

    constructor(
        address registry_,
        address core_,
        uint256 trustedPresetId_,
        address treasury_,
        address poseidon2_,
        address claimVerifier_
    ) {
        if (
            registry_ == address(0) || core_ == address(0) || treasury_ == address(0) || poseidon2_ == address(0)
                || claimVerifier_ == address(0)
        ) revert ZeroAddress();
        registry = IOpenFourRegistry(registry_);
        core = IOpenFourCore(core_);
        wrappedNative = core.wrappedNative();
        if (wrappedNative == address(0)) revert ZeroAddress();
        trustedPresetId = trustedPresetId_;
        treasury = treasury_;
        poseidon2 = IPoseidon2(poseidon2_);
        claimVerifier = IClaimVerifier(claimVerifier_);

        uint256 z = 0;
        merkleZeros[0] = z;
        for (uint256 i = 0; i < MERKLE_DEPTH; i++) {
            z = ZeroXFourDomainHash.ticketNode(poseidon2, i, z, z);
            merkleZeros[i + 1] = z;
        }
    }

    receive() external payable {
        if (_activeSettlingToken == address(0) || msg.sender != address(core)) {
            revert UnexpectedNativeReceive();
        }
    }

    function emptyRoot() external view returns (uint256) {
        return merkleZeros[MERKLE_DEPTH];
    }

    function isSettling(address token) external view override returns (bool) {
        return _settling[token];
    }

    function isSettled(address token) external view override returns (bool) {
        return _launches[token].status == Status.Settled;
    }

    function getLaunch(address token) external view returns (LaunchState memory) {
        return _launches[token];
    }

    /// @notice Permissionlessly validates all 7 OpenFour slots, trusted Preset/validator, Vault binding & untouched
    ///         inventory, and immutable CustomData rules, then initializes the empty Depth-12 Poseidon tree.
    function bind(address token) public {
        LaunchState storage st = _launches[token];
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

        IOpenFourToken tok = IOpenFourToken(token);
        if (
            tok.vault() != vault || tok.curveModule() != curveModule || tok.tradeModule() != tradeModule
                || tok.migrateModule() != migrateModule || tok.tokenModule() != tokenModule
                || tok.customData() != customData
        ) {
            revert UntrustedToken("token slot mismatch");
        }

        _requireTokenMatchesImpl(token, tokRec, "token impl mismatch");
        _requireModuleMatchesRegistry(
            tokenModule, preset.tokenModuleId, IOpenFourRegistry.ModuleKind.Token, "token", false, "tokenModule mismatch"
        );
        _requireModuleMatchesRegistry(
            vault, preset.vaultModuleId, IOpenFourRegistry.ModuleKind.Vault, "vault", false, "vaultModule mismatch"
        );
        _requireModuleMatchesRegistry(
            curveModule, preset.curveModuleId, IOpenFourRegistry.ModuleKind.Curve, "curve", false, "curveModule mismatch"
        );
        _requireModuleMatchesRegistry(
            tradeModule, preset.tradeModuleId, IOpenFourRegistry.ModuleKind.Trade, "trade", true, "tradeModule mismatch"
        );
        _requireModuleMatchesRegistry(
            migrateModule,
            preset.migrateModuleId,
            IOpenFourRegistry.ModuleKind.Migrate,
            "migrate",
            false,
            "migrateModule mismatch"
        );
        _requireModuleMatchesRegistry(
            customData,
            preset.customDataId,
            IOpenFourRegistry.ModuleKind.CustomData,
            "customData",
            true,
            "customDataModule mismatch"
        );

        (bytes8 tradeTag,,) = IOpenFourToken(tradeModule).descriptor();
        (bytes8 customTag,,) = IOpenFourToken(customData).descriptor();
        if (tradeTag != TRADE_TAG_ID || customTag != CUSTOM_DATA_TAG_ID) {
            revert UntrustedToken("untrusted module tag");
        }
        if (
            IZeroXFourTradeView(tradeModule).boundToken() != token
                || IZeroXFourTradeView(tradeModule).fourCore() != address(core)
        ) {
            revert UntrustedToken("trade binding mismatch");
        }

        IOpenFourVault v = IOpenFourVault(vault);
        if (v.tokenAddress() != token || v.fourCore() != address(core) || v.quoteAsset() != wrappedNative) {
            revert UntrustedToken("vault binding mismatch");
        }
        if (v.phase() != OpenFourTypes.Phase.Trading) revert UntrustedToken("vault not Trading");
        if (v.totalRaised() != 0 || v.remainingForSale() != saleAmount) revert UntrustedToken("vault inventory touched");

        IZeroXFourCustomData cd = IZeroXFourCustomData(customData);
        if (cd.token() != token || cd.core() != address(core) || cd.pool() != address(this)) {
            revert UntrustedToken("customData mismatch");
        }
        if (cd.batchExecuted()) revert UntrustedToken("batch already executed");

        (bool okReq, bytes memory reqData) = token.staticcall(abi.encodeWithSignature("requestId()"));
        if (!okReq || reqData.length < 32) revert UntrustedToken("missing requestId");
        uint256 launchId = abi.decode(reqData, (uint256));
        if (launchId >= BN254_FR) revert UntrustedToken("launchId >= Fr");

        uint256 dL = ZeroXFourDomainHash.domainLaunch(poseidon2, block.chainid, address(this), token, launchId);
        bytes32 snapHash = _computePresetSnapshotHash(preset);

        st.status = Status.Active;
        st.validator = preset.validator;
        st.tokenModule = tokenModule;
        st.vault = vault;
        st.curveModule = curveModule;
        st.tradeModule = tradeModule;
        st.migrateModule = migrateModule;
        st.customData = customData;
        st.presetSnapshotHash = snapHash;
        st.launchId = launchId;
        st.domainLaunch = dL;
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
        st.currentRoot = merkleZeros[MERKLE_DEPTH];

        emit Bound(token, launchId, dL, customData, vault);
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

    function _requireModuleMatchesRegistry(
        address instance,
        bytes32 moduleKey,
        IOpenFourRegistry.ModuleKind expectedKind,
        string memory expectedSchemaKind,
        bool requireSchemaKind,
        string memory errMsg
    ) internal view {
        IOpenFourRegistry.ModuleRecord memory rec = registry.getModule(moduleKey);
        address impl = registry.getModuleImplementation(moduleKey);
        if (!rec.active || impl == address(0) || rec.kind != expectedKind) revert UntrustedToken(errMsg);
        (bytes8 instTag,, string memory instVer) = IOpenFourToken(instance).descriptor();
        (bytes8 implTag,,) = IOpenFourToken(impl).descriptor();
        if (
            instTag == bytes8(0) || instTag != implTag
                || keccak256(bytes(instVer)) != keccak256(bytes(rec.metadata.version))
        ) {
            revert UntrustedToken(errMsg);
        }

        (bool okSchema, bytes memory schemaData) = instance.staticcall(abi.encodeWithSignature("moduleEncodeSchema()"));
        if (okSchema && schemaData.length > 0) {
            ModuleEncodeSchema memory schema = abi.decode(schemaData, (ModuleEncodeSchema));
            if (bytes(schema.kind).length > 0) {
                if (keccak256(bytes(schema.kind)) != keccak256(bytes(expectedSchemaKind))) {
                    revert UntrustedToken(errMsg);
                }
            } else if (requireSchemaKind) {
                revert UntrustedToken(errMsg);
            }
        } else if (requireSchemaKind) {
            revert UntrustedToken(errMsg);
        }
    }

    function _moduleSnapshotWord(bytes32 moduleKey, IOpenFourRegistry.ModuleKind expectedKind)
        internal
        view
        returns (bytes32)
    {
        IOpenFourRegistry.ModuleRecord memory rec = registry.getModule(moduleKey);
        address impl = registry.getModuleImplementation(moduleKey);
        if (!rec.active || impl == address(0) || rec.kind != expectedKind) {
            revert UntrustedToken("registry module drifted");
        }
        return keccak256(abi.encode(moduleKey, uint8(rec.kind), impl, keccak256(bytes(rec.metadata.version))));
    }

    function _computePresetSnapshotHash(OpenFourTypes.Preset memory preset) internal view returns (bytes32) {
        IOpenFourRegistry.TokenImplRecord memory tokRec = registry.getTokenImpl(preset.tokenImplId);
        if (tokRec.implementation == address(0)) revert UntrustedToken("missing tokenImpl");
        return keccak256(
            abi.encode(
                preset.validator,
                preset.tokenImplId,
                tokRec.implementation,
                keccak256(bytes(tokRec.version)),
                _moduleSnapshotWord(preset.tokenModuleId, IOpenFourRegistry.ModuleKind.Token),
                _moduleSnapshotWord(preset.vaultModuleId, IOpenFourRegistry.ModuleKind.Vault),
                _moduleSnapshotWord(preset.curveModuleId, IOpenFourRegistry.ModuleKind.Curve),
                _moduleSnapshotWord(preset.tradeModuleId, IOpenFourRegistry.ModuleKind.Trade),
                _moduleSnapshotWord(preset.migrateModuleId, IOpenFourRegistry.ModuleKind.Migrate),
                _moduleSnapshotWord(preset.customDataId, IOpenFourRegistry.ModuleKind.CustomData)
            )
        );
    }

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
        if (_computePresetSnapshotHash(preset) != st.presetSnapshotHash) {
            revert UntrustedToken("registry preset drifted");
        }

        IOpenFourVault v = IOpenFourVault(st.vault);
        if (v.phase() != OpenFourTypes.Phase.Trading) revert UntrustedToken("vault not Trading");
        if (v.totalRaised() != 0 || v.remainingForSale() != st.initialSaleAmount) {
            revert UntrustedToken("vault inventory drifted");
        }
        if (IZeroXFourCustomData(st.customData).batchExecuted()) revert UntrustedToken("batch already executed");
    }

    /// @notice Joins the launch with the fixed denomination `d` and an A-bound commitment `C_t = H(1001, D_L, A, s)`.
    function join(address token, uint256 commitment) external payable nonReentrant {
        bind(token);
        LaunchState storage st = _launches[token];
        if (st.status != Status.Active) revert NotOpen();
        _requireLiveTradingPreconditions(token, st);
        if (block.timestamp < st.startTime || block.timestamp >= st.endTime) revert NotOpen();
        if (st.participantCount >= st.maxParticipants || st.participantCount >= MAX_TREE_LEAVES) revert LaunchFull();
        if (msg.value != st.denomination) revert WrongDenomination(msg.value, st.denomination);
        if (hasJoined[token][msg.sender]) revert AlreadyJoined();
        if (commitment == 0 || commitment >= BN254_FR) revert InvalidCommitment();

        uint256 leaf = ZeroXFourDomainHash.ticketLeaf(poseidon2, st.domainLaunch, msg.sender, st.tier, commitment);
        if (leaf == 0) revert ZeroLeaf();

        uint16 idx = st.participantCount;
        uint256 newRoot = _insertLeaf(token, idx, leaf);

        hasJoined[token][msg.sender] = true;
        st.participantCount = idx + 1;
        st.currentRoot = newRoot;
        st.totalDeposited += msg.value;
        totalNativeLiability += msg.value;

        emit Joined(token, st.launchId, msg.sender, idx, commitment, leaf, newRoot, st.denomination);
    }

    function _insertLeaf(address token, uint16 index, uint256 leaf) internal returns (uint256) {
        uint256 curIndex = uint256(index);
        uint256 curHash = leaf;
        uint256[12] storage subtrees = _filledSubtrees[token];

        for (uint256 i = 0; i < MERKLE_DEPTH; i++) {
            uint256 left;
            uint256 right;
            if ((curIndex & 1) == 0) {
                subtrees[i] = curHash;
                left = curHash;
                right = merkleZeros[i];
            } else {
                left = subtrees[i];
                right = curHash;
            }
            curHash = ZeroXFourDomainHash.ticketNode(poseidon2, i, left, right);
            curIndex >>= 1;
        }
        return curHash;
    }

    /// @notice Permissionlessly finalizes a launch after `endTime`.
    ///         - If N < 3: cancels without touching OpenFour Core; full refunds become available.
    ///         - If N >= 3 and t < deadline: executes 1 atomic `Core.buyByBudget`, reconciles P/T/Q, and seals `finalRoot`.
    function finalize(address token) external nonReentrant returns (uint256 netSpent, uint256 tokensAcquired) {
        bind(token);
        LaunchState storage st = _launches[token];
        if (st.status != Status.Active) revert AlreadyFinalized();
        if (block.timestamp < st.endTime) revert NotEnded();

        uint16 n = st.participantCount;
        if (n < MIN_PARTICIPANTS) {
            st.status = Status.Cancelled;
            st.finalRoot = st.currentRoot;
            st.refundPerTicket = n == 0 ? 0 : st.denomination;
            st.dueRefunds = st.totalDeposited;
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
        st.finalRoot = st.currentRoot;
        st.netSpent = pSpent;
        st.curveQuote = qCurve;
        st.tokensAcquired = tAcquired;
        st.tokenPerTicket = qPerTicket;
        st.refundPerTicket = rPerTicket;
        st.unclaimedTokens = qPerTicket * uint256(n);
        st.dueRefunds = rPerTicket * uint256(n);
        st.dustToken = dustToken;
        st.dustBnb = dustBnb;
        st.unpaidDustToken = dustToken;
        st.unpaidDustBnb = dustBnb;
        st.settledBlock = block.number;

        totalNativeLiability -= pSpent;
        totalTokenLiability[token] += tAcquired;

        emit Settled(
            token,
            st.launchId,
            st.finalRoot,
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

    /// @notice Permissionless Groth16 private claim delivering exact `q` tokens to bound recipient `B`.
    ///         Public signal order: `[finalRoot, D_L, nullifier, tier, recipient, relayerPacked, bind]`.
    function zkClaim(
        address token,
        uint256[2] calldata pA,
        uint256[2][2] calldata pB,
        uint256[2] calldata pC,
        uint256[7] calldata pubSignals
    ) external nonReentrant {
        LaunchState storage st = _launches[token];
        if (st.status != Status.Settled) revert NotSettled();

        for (uint256 i = 0; i < 7; i++) {
            if (pubSignals[i] >= BN254_FR) revert NonCanonicalSignal(i, pubSignals[i]);
        }
        if (pubSignals[0] != st.finalRoot) revert RootMismatch();
        if (pubSignals[1] != st.domainLaunch) revert DomainMismatch();

        uint256 nul = pubSignals[2];
        if (nul == 0 || spent[st.domainLaunch][nul]) revert AlreadySpent();
        if (pubSignals[3] != uint256(st.tier)) revert TierMismatch();

        uint256 recVal = pubSignals[4];
        if (recVal == 0 || recVal >= (uint256(1) << 160)) revert InvalidRecipient();
        address recipient = address(uint160(recVal));
        if (recipient == address(this)) revert InvalidRecipient();

        // v1 sponsored zero-fee mode: relayerPacked MUST be 0 (any submitter may relay without re-proving).
        if (pubSignals[5] != 0) revert InvalidRelayerPacked();

        uint256 expectedBind =
            ZeroXFourDomainHash.payoutBind(poseidon2, st.domainLaunch, nul, st.tier, recipient, 0);
        if (pubSignals[6] != expectedBind) revert InvalidPayoutBind();

        if (!claimVerifier.verifyProof(pA, pB, pC, pubSignals)) revert InvalidProof();

        // Effects before interactions
        uint256 amount = st.tokenPerTicket;
        spent[st.domainLaunch][nul] = true;
        st.claimedTokens += amount;
        st.unclaimedTokens -= amount;
        totalTokenLiability[token] -= amount;

        IERC20(token).safeTransfer(recipient, amount);

        emit Claimed(token, st.launchId, nul, recipient, amount, msg.sender);
    }

    /// @notice Permissionless expiry cancellation once `block.timestamp >= deadline`.
    ///         Never depends on Registry active status or Core pause status once bound.
    function cancelExpired(address token) external nonReentrant {
        LaunchState storage st = _launches[token];
        if (st.status == Status.Unbound) {
            bind(token);
        }
        if (st.status != Status.Active) revert AlreadyFinalized();
        if (block.timestamp < st.deadline) revert DeadlineNotReached();

        uint16 n = st.participantCount;
        st.status = Status.Cancelled;
        st.finalRoot = st.currentRoot;
        st.refundPerTicket = n == 0 ? 0 : st.denomination;
        st.dueRefunds = st.totalDeposited;
        emit Cancelled(token, st.launchId, "deadline_expired", n, st.totalDeposited);
    }

    /// @notice Pull/permissionless per-address refund to original depositor `A` (with WBNB fallback).
    function refundFor(address token, address participant) external nonReentrant {
        LaunchState storage st = _launches[token];
        if (st.status != Status.Settled && st.status != Status.Cancelled) revert NotTerminal();
        if (!hasJoined[token][participant]) revert NotParticipant();
        if (hasRefunded[token][participant]) revert AlreadyRefunded();
        uint256 amount = st.refundPerTicket;
        if (amount == 0) revert NoRefundDue();

        hasRefunded[token][participant] = true;
        st.paidRefunds += amount;
        st.dueRefunds -= amount;
        totalNativeLiability -= amount;

        bool ok;
        assembly ("memory-safe") {
            ok := call(NATIVE_REFUND_GAS_LIMIT, participant, amount, 0, 0, 0, 0)
        }
        if (ok) {
            emit Refunded(token, st.launchId, participant, amount, address(0));
            return;
        }

        IWrappedNative(wrappedNative).deposit{value: amount}();
        IERC20(wrappedNative).safeTransfer(participant, amount);
        emit Refunded(token, st.launchId, participant, amount, wrappedNative);
    }

    /// @notice Transfers integer division dust (`δt < N`, `δb < N`) solely to immutable `treasury` (native via WBNB).
    function collectDust(address token) external nonReentrant {
        LaunchState storage st = _launches[token];
        if (st.status != Status.Settled) revert NotSettled();

        bool paidAny = false;
        if (st.unpaidDustToken > 0) {
            uint256 dt = st.unpaidDustToken;
            st.unpaidDustToken = 0;
            totalTokenLiability[token] -= dt;
            IERC20(token).safeTransfer(treasury, dt);
            emit DustPaid(token, st.launchId, token, dt);
            paidAny = true;
        }
        if (st.unpaidDustBnb > 0) {
            uint256 db = st.unpaidDustBnb;
            st.unpaidDustBnb = 0;
            totalNativeLiability -= db;
            IWrappedNative(wrappedNative).deposit{value: db}();
            IERC20(wrappedNative).safeTransfer(treasury, db);
            emit DustPaid(token, st.launchId, wrappedNative, db);
            paidAny = true;
        }
        if (!paidAny) revert NoDust();
    }

    function _ceilDiv(uint256 a, uint256 b) private pure returns (uint256) {
        return a == 0 ? 0 : ((a - 1) / b) + 1;
    }
}
