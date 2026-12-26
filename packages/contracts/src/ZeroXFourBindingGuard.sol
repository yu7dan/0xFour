// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IOpenFourCore} from "./openfour/interfaces/IOpenFourCore.sol";
import {IOpenFourRegistry} from "./openfour/interfaces/IOpenFourRegistry.sol";
import {IOpenFourToken} from "./openfour/interfaces/IOpenFourToken.sol";
import {IOpenFourVault} from "./openfour/interfaces/IOpenFourVault.sol";
import {OpenFourTypes, ModuleEncodeSchema} from "./openfour/libraries/OpenFourTypes.sol";
import {IZeroXFourCustomData} from "./interfaces/IZeroXFourCustomData.sol";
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

interface IZeroXFourBindingGuard {
    struct BoundLaunch {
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
    }

    struct LiveSnapshot {
        address validator;
        address tokenModule;
        address vault;
        address curveModule;
        address tradeModule;
        address migrateModule;
        address customData;
        bytes32 presetSnapshotHash;
        uint256 initialSaleAmount;
    }

    function registry() external view returns (IOpenFourRegistry);
    function core() external view returns (IOpenFourCore);
    function trustedPresetId() external view returns (uint256);
    function wrappedNative() external view returns (address);
    function poseidon2() external view returns (IPoseidon2);

    function validateBind(address pool, address token) external view returns (BoundLaunch memory);
    function verifyLive(address token, LiveSnapshot calldata snap) external view;
}

/// @title ZeroXFourBindingGuard
/// @notice Immutable, stateless OpenFour 7-slot + validator + schema + Trade/Vault/CustomData binding and
///         post-bind Registry drift verifier shared by `ZeroXFourLaunchPool` (keeps Pool runtime < 24,576 B EIP-170).
contract ZeroXFourBindingGuard is IZeroXFourBindingGuard {
    uint256 public constant BN254_FR = ZeroXFourDomainHash.BN254_FR;
    bytes8 public constant TRADE_TAG_ID = bytes8(keccak256("module.trade.0xfour.v1"));
    bytes8 public constant CUSTOM_DATA_TAG_ID = bytes8(keccak256("module.data.0xfour.v1"));

    error ZeroAddress();
    error UntrustedToken(string reason);

    IOpenFourRegistry public immutable override registry;
    IOpenFourCore public immutable override core;
    uint256 public immutable override trustedPresetId;
    address public immutable override wrappedNative;
    IPoseidon2 public immutable override poseidon2;

    constructor(address registry_, address core_, uint256 trustedPresetId_, address poseidon2_) {
        if (registry_ == address(0) || core_ == address(0) || poseidon2_ == address(0)) revert ZeroAddress();
        address wbnb = IOpenFourCore(core_).wrappedNative();
        if (wbnb == address(0)) revert ZeroAddress();
        registry = IOpenFourRegistry(registry_);
        core = IOpenFourCore(core_);
        trustedPresetId = trustedPresetId_;
        wrappedNative = wbnb;
        poseidon2 = IPoseidon2(poseidon2_);
    }

    function validateBind(address pool, address token) external view override returns (BoundLaunch memory out) {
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
            IZeroXFourPresetValidatorView(preset.validator).trustedPool() != pool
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
        address[6] memory modAddrs = [tokenModule, vault, curveModule, tradeModule, migrateModule, customData];
        bytes32[6] memory modKeys = [
            preset.tokenModuleId,
            preset.vaultModuleId,
            preset.curveModuleId,
            preset.tradeModuleId,
            preset.migrateModuleId,
            preset.customDataId
        ];
        string[6] memory schemaKinds = ["token", "vault", "curve", "trade", "migrate", "customData"];
        for (uint256 i = 0; i < 6; i++) {
            bool reqSchema = (i == 3 || i == 5);
            _requireModuleMatchesRegistry(
                modAddrs[i],
                modKeys[i],
                IOpenFourRegistry.ModuleKind(i),
                schemaKinds[i],
                reqSchema,
                "module mismatch"
            );
        }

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
        if (cd.token() != token || cd.core() != address(core) || cd.pool() != pool) {
            revert UntrustedToken("customData mismatch");
        }
        if (cd.batchExecuted()) revert UntrustedToken("batch already executed");

        (bool okReq, bytes memory reqData) = token.staticcall(abi.encodeWithSignature("requestId()"));
        if (!okReq || reqData.length < 32) revert UntrustedToken("missing requestId");
        uint256 launchId = abi.decode(reqData, (uint256));
        if (launchId >= BN254_FR) revert UntrustedToken("launchId >= Fr");

        out.validator = preset.validator;
        out.tokenModule = tokenModule;
        out.vault = vault;
        out.curveModule = curveModule;
        out.tradeModule = tradeModule;
        out.migrateModule = migrateModule;
        out.customData = customData;
        out.presetSnapshotHash = _computePresetSnapshotHash(preset);
        out.launchId = launchId;
        out.domainLaunch = ZeroXFourDomainHash.domainLaunch(poseidon2, block.chainid, pool, token, launchId);
        out.initialSaleAmount = saleAmount;
        out.denomination = cd.denomination();
        out.tier = cd.tier();
        out.capWei = cd.capWei();
        out.maxParticipants = cd.maxParticipants();
        out.startTime = cd.startTime();
        out.endTime = cd.endTime();
        out.deadline = cd.deadline();
        out.maxPriceWeiPerToken = cd.maxPriceWeiPerToken();
        out.maxFeeBps = cd.maxFeeBps();
    }

    function verifyLive(address token, LiveSnapshot calldata snap) external view override {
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
            tokenModule != snap.tokenModule || vault != snap.vault || curveModule != snap.curveModule
                || tradeModule != snap.tradeModule || migrateModule != snap.migrateModule || customData != snap.customData
        ) {
            revert UntrustedToken("slot drifted");
        }
        OpenFourTypes.Preset memory preset = registry.getPreset(trustedPresetId);
        if (!preset.active) revert UntrustedToken("preset inactive");
        if (preset.validator != snap.validator) revert UntrustedToken("validator drifted");
        if (_computePresetSnapshotHash(preset) != snap.presetSnapshotHash) {
            revert UntrustedToken("registry preset drifted");
        }

        IOpenFourVault v = IOpenFourVault(snap.vault);
        if (v.phase() != OpenFourTypes.Phase.Trading) revert UntrustedToken("vault not Trading");
        if (v.totalRaised() != 0 || v.remainingForSale() != snap.initialSaleAmount) {
            revert UntrustedToken("vault inventory drifted");
        }
        if (IZeroXFourCustomData(snap.customData).batchExecuted()) revert UntrustedToken("batch already executed");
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
        bytes32[6] memory modKeys = [
            preset.tokenModuleId,
            preset.vaultModuleId,
            preset.curveModuleId,
            preset.tradeModuleId,
            preset.migrateModuleId,
            preset.customDataId
        ];
        bytes32[6] memory words;
        for (uint256 i = 0; i < 6; i++) {
            words[i] = _moduleSnapshotWord(modKeys[i], IOpenFourRegistry.ModuleKind(i));
        }
        return keccak256(
            abi.encode(
                preset.validator,
                preset.tokenImplId,
                tokRec.implementation,
                keccak256(bytes(tokRec.version)),
                words[0],
                words[1],
                words[2],
                words[3],
                words[4],
                words[5]
            )
        );
    }
}
