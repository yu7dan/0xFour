// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, console2} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {OpenFourTypes, ModuleEncodeSchema} from "../src/openfour/libraries/OpenFourTypes.sol";
import {IOpenFourRegistry} from "../src/openfour/interfaces/IOpenFourRegistry.sol";
import {IOpenFourCore} from "../src/openfour/interfaces/IOpenFourCore.sol";
import {IOpenFourErrors} from "../src/openfour/interfaces/IOpenFourErrors.sol";
import {IOpenFourTools, TradeEstimate} from "../src/openfour/interfaces/IOpenFourTools.sol";
import {IOpenFourFeeRouter} from "../src/openfour/interfaces/IOpenFourFeeRouter.sol";
import {IOpenFourVault} from "../src/openfour/interfaces/IOpenFourVault.sol";
import {IOpenFourToken} from "../src/openfour/interfaces/IOpenFourToken.sol";

import {IZeroXFourCustomData} from "../src/interfaces/IZeroXFourCustomData.sol";
import {ZeroXFourCustomDataModule} from "../src/ZeroXFourCustomDataModule.sol";
import {ZeroXFourTradeModule} from "../src/ZeroXFourTradeModule.sol";
import {ZeroXFourPresetValidator} from "../src/ZeroXFourPresetValidator.sol";
import {ZeroXFourSpikePool} from "../src/ZeroXFourSpikePool.sol";

interface IRegistryAdmin is IOpenFourRegistry {
    function initialize() external;
    function setOpenFourCore(address core) external;
    function setOpenFourTool(address tool) external;
    function setCreateDeployer(address deployer) external;
    function upsertTokenImpl(bytes32 tokenImplId, address implementation, string calldata version) external;
    function upsertModule(
        bytes32 moduleKey,
        address implementation,
        ModuleKind kind,
        OpenFourTypes.ModuleMetadata calldata metadata,
        bool active
    ) external;
    function upsertPreset(OpenFourTypes.Preset calldata preset) external;
}

interface IFeeRouterAdmin is IOpenFourFeeRouter {
    function initialize(address registry_, address treasury_) external;
    function setCore(address newCore) external;
    function setFeeConfig(FeeConfig calldata cfg) external;
    function presetFeeConfig(uint256 presetId) external view returns (OverriddenFeeConfig memory);
}

interface IDeployerAdmin {
    function initialize(address registry_) external;
    function setCore(address newCore) external;
}

interface ICoreAdmin is IOpenFourCore {
    function initialize(address registry_, address feeRouter_, address wrappedNative_, address signer_) external;
}

interface IToolsAdmin is IOpenFourTools {
    function initialize(address core_) external;
}

interface IPancakeV2Factory {
    function getPair(address tokenA, address tokenB) external view returns (address pair);
}

interface IPancakeV2Pair {
    function token0() external view returns (address);
    function token1() external view returns (address);
    function getReserves() external view returns (uint112 reserve0, uint112 reserve1, uint32 blockTimestampLast);
}

/// @title OpenFourSpikeForkTest
/// @notice Gate 0.5 Phase-0 blocking experiments (OF-1, OF-2, OF-3, OF-4) against real official OpenFour
///         implementations forked from BSC Testnet.
contract OpenFourSpikeForkTest is Test {
    bytes32 private constant ERC1967_IMPL_SLOT =
        0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc;

    // Official OpenFour BSC Testnet source proxies (read-only; we deploy fresh isolated proxies).
    address private constant SRC_REGISTRY = 0xE5014c0616e528B0ABF7CC120A58032c1FbE7060;
    address private constant SRC_FEE_ROUTER = 0x5BEA99298A6E731897ef2516EafC1f0289e0cc87;
    address private constant SRC_CORE = 0xd6DAC7815A3B007822E0829bcDB3f193041285Db;
    address private constant SRC_DEPLOYER = 0x8B67c37f17856B13Ff86A33Cc5386bC0A589D37B;
    address private constant SRC_TOOLS = 0xdECbE01E91A3c0Abf841d3E32c1587a3b62E38c6;
    uint256 private constant SRC_BONDING_PRESET_ID = 1778027615722;

    // Official PancakeSwap V2 Testnet Factory.
    address private constant PCS_V2_TESTNET_FACTORY = 0x6725F303b657a9451d8BA641348b6761A6CC7a17;

    bytes32 private constant MOD_TOKEN_STANDARD = keccak256("TOKEN_STANDARD");
    bytes32 private constant MOD_VAULT_BASIC = keccak256("VAULT_BASIC");
    bytes32 private constant MOD_CURVE_BONDING = keccak256("CURVE_BONDING");
    bytes32 private constant MOD_MIGRATE_BONDING = keccak256("MIGRATE_BONDING");
    bytes32 private constant MOD_TRADE_0XFOUR = keccak256("TRADE_0XFOUR_V1");
    bytes32 private constant MOD_CUSTOM_0XFOUR = keccak256("CUSTOM_DATA_0XFOUR_V1");

    uint256 private constant PRESET_ID = 9004001;

    uint256 private constant SIGNER_PK = 0xA11CE00000000000000000000000000000000000000000000000000000000001;
    address private signerAddr;
    address private treasury = address(0x70E45001);
    address private creator = address(0xC0E47001);
    address private alice = address(0xA001);
    address private bob = address(0xA002);
    address private carol = address(0xA003);
    address private sniper = address(0x5A19E001);

    IRegistryAdmin private registry;
    IFeeRouterAdmin private feeRouter;
    ICoreAdmin private core;
    IDeployerAdmin private createDeployer;
    IToolsAdmin private tools;
    address private wbnb;

    ZeroXFourSpikePool private pool;
    ZeroXFourTradeModule private tradeImpl;
    ZeroXFourCustomDataModule private customDataImpl;
    ZeroXFourPresetValidator private validator;

    uint256 private nextReqId = 1000;

    function _implOf(address proxy) internal view returns (address) {
        return address(uint160(uint256(vm.load(proxy, ERC1967_IMPL_SLOT))));
    }

    function setUp() public {
        signerAddr = vm.addr(SIGNER_PK);
        wbnb = IOpenFourCore(SRC_CORE).wrappedNative();

        // Deploy fresh isolated OpenFour proxy set pointing at live BSC Testnet official implementations.
        registry = IRegistryAdmin(
            address(new ERC1967Proxy(_implOf(SRC_REGISTRY), abi.encodeCall(IRegistryAdmin.initialize, ())))
        );
        feeRouter = IFeeRouterAdmin(
            address(
                new ERC1967Proxy(
                    _implOf(SRC_FEE_ROUTER),
                    abi.encodeCall(IFeeRouterAdmin.initialize, (address(registry), treasury))
                )
            )
        );
        createDeployer = IDeployerAdmin(
            address(
                new ERC1967Proxy(
                    _implOf(SRC_DEPLOYER),
                    abi.encodeCall(IDeployerAdmin.initialize, (address(registry)))
                )
            )
        );
        core = ICoreAdmin(
            address(
                new ERC1967Proxy(
                    _implOf(SRC_CORE),
                    abi.encodeCall(ICoreAdmin.initialize, (address(registry), address(feeRouter), wbnb, signerAddr))
                )
            )
        );
        tools = IToolsAdmin(
            address(new ERC1967Proxy(_implOf(SRC_TOOLS), abi.encodeCall(IToolsAdmin.initialize, (address(core)))))
        );

        registry.setOpenFourCore(address(core));
        registry.setOpenFourTool(address(tools));
        registry.setCreateDeployer(address(createDeployer));
        feeRouter.setCore(address(core));
        createDeployer.setCore(address(core));
        vm.deal(address(createDeployer), 1 ether);

        // Copy live FeeConfig from official BSC Testnet FeeRouter.
        (
            uint16 protocolFeeBps,
            uint16 developerFeePoolBps,
            uint16 maxProtocolDevFeeBps,
            uint16 maxTaxBps,
            uint8 maxTaxTiers,
            uint256 partnerProtocolShareBps,
            uint256 p2,
            uint256 p3,
            uint256 p4,
            uint256 p5,
            uint256 p6
        ) = IOpenFourFeeRouter(SRC_FEE_ROUTER).feeConfig();
        feeRouter.setFeeConfig(
            IOpenFourFeeRouter.FeeConfig({
                protocolFeeBps: protocolFeeBps,
                developerFeePoolBps: developerFeePoolBps,
                maxProtocolDevFeeBps: maxProtocolDevFeeBps,
                maxTaxBps: maxTaxBps,
                maxTaxTiers: maxTaxTiers,
                partnerProtocolShareBps: partnerProtocolShareBps,
                placeholder2: p2,
                placeholder3: p3,
                placeholder4: p4,
                placeholder5: p5,
                placeholder6: p6
            })
        );

        // Copy 5/7 official slots (OpenFourToken + 4 official modules) from official BSC Testnet Registry.
        IOpenFourRegistry srcReg = IOpenFourRegistry(SRC_REGISTRY);
        OpenFourTypes.Preset memory srcPreset = srcReg.getPreset(SRC_BONDING_PRESET_ID);
        IOpenFourRegistry.TokenImplRecord memory tokRec = srcReg.getTokenImpl(srcPreset.tokenImplId);
        registry.upsertTokenImpl(srcPreset.tokenImplId, tokRec.implementation, tokRec.version);

        _copyOfficialModule(srcReg, MOD_TOKEN_STANDARD, IOpenFourRegistry.ModuleKind.Token);
        _copyOfficialModule(srcReg, MOD_VAULT_BASIC, IOpenFourRegistry.ModuleKind.Vault);
        _copyOfficialModule(srcReg, MOD_CURVE_BONDING, IOpenFourRegistry.ModuleKind.Curve);
        _copyOfficialModule(srcReg, MOD_MIGRATE_BONDING, IOpenFourRegistry.ModuleKind.Migrate);

        // Deploy our 2 custom modules + PresetValidator + SpikePool.
        pool = new ZeroXFourSpikePool(address(registry), address(core), PRESET_ID, treasury);
        tradeImpl = new ZeroXFourTradeModule();
        customDataImpl = new ZeroXFourCustomDataModule();
        validator = new ZeroXFourPresetValidator(address(pool), wbnb);

        registry.upsertModule(
            MOD_TRADE_0XFOUR,
            address(tradeImpl),
            IOpenFourRegistry.ModuleKind.Trade,
            OpenFourTypes.ModuleMetadata({
                moduleId: MOD_TRADE_0XFOUR,
                version: "1.0.0",
                name: "TRADE_0XFOUR_V1",
                description: "0xFour default-locked fair launch trade gate",
                author: address(this),
                feeShareBps: 0
            }),
            true
        );
        registry.upsertModule(
            MOD_CUSTOM_0XFOUR,
            address(customDataImpl),
            IOpenFourRegistry.ModuleKind.CustomData,
            OpenFourTypes.ModuleMetadata({
                moduleId: MOD_CUSTOM_0XFOUR,
                version: "1.0.0",
                name: "CUSTOM_DATA_0XFOUR_V1",
                description: "0xFour immutable launch rules & settlement hook",
                author: address(this),
                feeShareBps: 0
            }),
            true
        );

        registry.upsertPreset(
            OpenFourTypes.Preset({
                id: PRESET_ID,
                name: "0xFour Private Fair Launch v1",
                description: "Single-window uniform-price launch with zero-knowledge private claim",
                version: "1.0.0",
                active: true,
                createEnabled: true,
                validator: address(validator),
                tokenModuleId: MOD_TOKEN_STANDARD,
                vaultModuleId: MOD_VAULT_BASIC,
                curveModuleId: MOD_CURVE_BONDING,
                tradeModuleId: MOD_TRADE_0XFOUR,
                migrateModuleId: MOD_MIGRATE_BONDING,
                tokenImplId: srcPreset.tokenImplId,
                customDataId: MOD_CUSTOM_0XFOUR,
                author: address(this)
            })
        );

        // Copy bondingV1 preset fee override if active.
        IOpenFourFeeRouter.OverriddenFeeConfig memory srcPF =
            IFeeRouterAdmin(SRC_FEE_ROUTER).presetFeeConfig(SRC_BONDING_PRESET_ID);
        if (srcPF.active) {
            feeRouter.setPresetFeeConfig(PRESET_ID, srcPF);
        }

        vm.deal(creator, 10 ether);
        vm.deal(alice, 10 ether);
        vm.deal(bob, 10 ether);
        vm.deal(carol, 10 ether);
        vm.deal(sniper, 10 ether);
    }

    function _copyOfficialModule(
        IOpenFourRegistry srcReg,
        bytes32 moduleId,
        IOpenFourRegistry.ModuleKind kind
    ) internal {
        IOpenFourRegistry.ModuleRecord memory rec = srcReg.getModule(moduleId);
        address impl = srcReg.getModuleImplementation(moduleId);
        registry.upsertModule(moduleId, impl, kind, rec.metadata, rec.active);
    }

    function _signCreate(address caller, bytes memory createArgs) internal view returns (bytes memory) {
        bytes32 payloadHash = keccak256(
            abi.encodePacked("createOpenFourToken", block.chainid, caller, keccak256(createArgs))
        );
        bytes32 ethSigned = keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", payloadHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(SIGNER_PK, ethSigned);
        return abi.encodePacked(r, s, v);
    }

    function _buildCreateArgs(
        string memory name,
        string memory symbol,
        uint256 maxSupply,
        uint256 saleAmount,
        uint256 raiseAmount,
        uint256 presaleQuote,
        IZeroXFourCustomData.LaunchConfig memory cfg
    ) internal returns (bytes memory createArgs) {
        uint256 reqId = nextReqId++;
        OpenFourTypes.CreateTokenArgs memory args = OpenFourTypes.CreateTokenArgs({
            requestId: reqId,
            presetId: PRESET_ID,
            validTimestamp: block.timestamp + 1 hours,
            createFee: 0,
            presaleQuote: presaleQuote,
            antiSniperEnabled: false,
            partner: address(0),
            initParams: OpenFourTypes.TokenInitParams({
                name: name,
                symbol: symbol,
                tokenUri: "https://example.invalid/meta.json",
                maxSupply: maxSupply,
                saleAmount: saleAmount,
                raiseAmount: raiseAmount,
                quoteAsset: wbnb,
                tokenSalt: bytes32(0),
                tokenParams: "",
                vaultParams: "",
                curveParams: "",
                tradeParams: "",
                migrateParams: "",
                customDataParams: abi.encode(cfg)
            })
        });
        createArgs = abi.encode(args);
    }

    function _createDefaultLaunch(
        uint256 raiseAmount,
        uint256 denomination,
        uint256 capWei,
        uint256 maxPriceWeiPerToken
    ) internal returns (address token) {
        IZeroXFourCustomData.LaunchConfig memory cfg = IZeroXFourCustomData.LaunchConfig({
            pool: address(pool),
            denomination: denomination,
            capWei: capWei,
            maxParticipants: 64,
            startDelay: 0,
            windowSeconds: 300,
            graceSeconds: 3600,
            maxPriceWeiPerToken: maxPriceWeiPerToken,
            maxFeeBps: 500
        });
        bytes memory createArgs = _buildCreateArgs(
            "ZeroXFour Spike",
            "ZXFS",
            10_000_000_000 ether,
            8_000_000_000 ether,
            raiseAmount,
            0,
            cfg
        );
        bytes memory sig = _signCreate(creator, createArgs);
        vm.prank(creator);
        token = core.createToken(createArgs, sig);
    }

    /// @notice OF-1: 6 locked-window Tools.estimate* observations + full finalize simulation vs real execution (0 wei diff).
    function test_OF1_LockedWindowEstimatesAndFinalizeSimulation() public {
        // Verify 6-slot schema aggregation via official OpenFourTools.
        (
            ModuleEncodeSchema memory sTok,
            ModuleEncodeSchema memory sVault,
            ModuleEncodeSchema memory sCurve,
            ModuleEncodeSchema memory sTrade,
            ModuleEncodeSchema memory sMig,
            ModuleEncodeSchema memory sCustom
        ) = tools.getPresetEncodeSchemas(PRESET_ID);
        assertEq(sTrade.params.length, 0);
        assertEq(sCustom.params.length, 9);
        console2.log("OF-1 schema kinds:", sTok.kind, sVault.kind, sCurve.kind);
        console2.log("OF-1 customData params count:", sCustom.params.length, "migrate kind:", sMig.kind);

        address token = _createDefaultLaunch(0.5 ether, 0.05 ether, 0.10 ether, 1e15);

        // Observe all 6 Tools.estimate* calls during locked window (external trader & pool).
        _observeEstimate("external.estimateBuy", token, sniper, true, false, 1_000_000 ether);
        _observeEstimate("external.estimateBuyByBudget", token, sniper, true, true, 0.05 ether);
        _observeEstimate("external.estimateSell", token, sniper, false, false, 1_000_000 ether);
        _observeEstimate("pool.estimateBuy", token, address(pool), true, false, 1_000_000 ether);
        _observeEstimate("pool.estimateBuyByBudget", token, address(pool), true, true, 0.05 ether);
        _observeEstimate("pool.estimateSell", token, address(pool), false, false, 1_000_000 ether);

        // Direct sniper buys must fail via OpenFourCore trade gate (ZeroXFourTradeModule returns allowed=false + LaunchLocked).
        vm.prank(sniper);
        vm.expectRevert(IOpenFourErrors.CoreErrBudgetNotExecutable.selector);
        core.buyByBudget{value: 0.05 ether}(token, 0.05 ether, 1, 0, "");

        vm.prank(sniper);
        vm.expectRevert(IOpenFourErrors.CoreErrTradeRejected.selector);
        core.buy{value: 0.05 ether}(token, 1_000_000 ether, 0.05 ether, 0, "");

        // 3 participants join -> D = 0.15 ether > C = 0.10 ether.
        vm.prank(alice);
        pool.join{value: 0.05 ether}(token);
        vm.prank(bob);
        pool.join{value: 0.05 ether}(token);
        vm.prank(carol);
        pool.join{value: 0.05 ether}(token);

        vm.warp(block.timestamp + 301);

        // Snapshot pre-state -> simulate full finalize -> revert snapshot -> run real finalize.
        uint256 snap = vm.snapshotState();
        pool.finalize(token);
        ZeroXFourSpikePool.LaunchState memory sim = pool.getLaunch(token);
        vm.revertToState(snap);

        pool.finalize(token);
        ZeroXFourSpikePool.LaunchState memory real = pool.getLaunch(token);

        assertEq(sim.netSpent, real.netSpent, "OF-1: simulated P != real P");
        assertEq(sim.tokensAcquired, real.tokensAcquired, "OF-1: simulated T != real T");
        assertGt(real.netSpent, 0);
        assertGt(real.tokensAcquired, 0);
        assertGt(real.refundPerTicket, 0);
        console2.log("OF-1 realP:", real.netSpent, "realQ:", real.curveQuote);
        console2.log("OF-1 realT:", real.tokensAcquired, "qPerTicket:", real.tokenPerTicket);
    }

    function _observeEstimate(
        string memory label,
        address token,
        address trader,
        bool isBuy,
        bool byBudget,
        uint256 amt
    ) internal {
        bytes memory data;
        if (isBuy && byBudget) {
            data = abi.encodeCall(IOpenFourTools.estimateBuyByBudget, (token, trader, amt, 0, ""));
        } else if (isBuy) {
            data = abi.encodeCall(IOpenFourTools.estimateBuy, (token, trader, amt, 0, ""));
        } else {
            data = abi.encodeCall(IOpenFourTools.estimateSell, (token, trader, amt, 0, ""));
        }
        (bool ok, bytes memory ret) = address(tools).call(data);
        if (ok) {
            TradeEstimate memory est = abi.decode(ret, (TradeEstimate));
            console2.log(label);
            console2.log("  OK userPays:", est.userPays, "tokenAmount:", est.tokenAmount);
        } else {
            bytes4 sel = ret.length >= 4 ? bytes4(ret) : bytes4(0);
            console2.log(label, "REVERT selector:");
            console2.logBytes4(sel);
        }
    }

    /// @notice OF-2: Valid signed createToken with presaleQuote > 0 must revert due to TradeModule LaunchLocked().
    function test_OF2_SameTxCreationPresaleRejectedByTradeLock() public {
        IZeroXFourCustomData.LaunchConfig memory cfg = IZeroXFourCustomData.LaunchConfig({
            pool: address(pool),
            denomination: 0.05 ether,
            capWei: 0.10 ether,
            maxParticipants: 64,
            startDelay: 0,
            windowSeconds: 300,
            graceSeconds: 3600,
            maxPriceWeiPerToken: 1e15,
            maxFeeBps: 500
        });

        // Control: presaleQuote = 0 succeeds.
        bytes memory okArgs = _buildCreateArgs(
            "OF2 Control",
            "OF2C",
            10_000_000_000 ether,
            8_000_000_000 ether,
            0.5 ether,
            0,
            cfg
        );
        bytes memory okSig = _signCreate(creator, okArgs);
        vm.prank(creator);
        address okToken = core.createToken(okArgs, okSig);
        assertTrue(okToken != address(0));

        // Negative: identical params except presaleQuote = 0.05 ether with VALID signature must revert via LaunchLocked().
        bytes memory presaleArgs = _buildCreateArgs(
            "OF2 Presale",
            "OF2P",
            10_000_000_000 ether,
            8_000_000_000 ether,
            0.5 ether,
            0.05 ether,
            cfg
        );
        bytes memory presaleSig = _signCreate(creator, presaleArgs);
        uint256 creatorBalBefore = creator.balance;

        vm.prank(creator);
        vm.expectRevert(IOpenFourErrors.CoreErrTradeRejected.selector);
        core.createToken{value: 0.05 ether}(presaleArgs, presaleSig);

        assertEq(creator.balance, creatorBalBefore, "OF-2: creator funds retained after revert");
    }

    /// @notice OF-3: Over-capacity budget boundary (K-1, K, K+1, 110% K) verifying single trade, native change U-P, and hook equality.
    function test_OF3_CapacityBoundaryChangeAndPartialFill() public {
        // Use raiseAmount = 0.10 ether; 3 tickets x 0.10 ether = 0.30 ether covers full sellout + fees.
        uint256 raiseAmount = 0.10 ether;

        // First probe exact full-sellout all-in cost K using a generous budget (0.30 ether) on a snapshot.
        address token = _createDefaultLaunch(raiseAmount, 0.10 ether, 0.30 ether, 1e15);
        vm.prank(alice);
        pool.join{value: 0.10 ether}(token);
        vm.prank(bob);
        pool.join{value: 0.10 ether}(token);
        vm.prank(carol);
        pool.join{value: 0.10 ether}(token);
        vm.warp(block.timestamp + 301);

        uint256 baseSnap = vm.snapshotState();
        pool.finalize(token);
        ZeroXFourSpikePool.LaunchState memory full = pool.getLaunch(token);
        uint256 fullCostK = full.netSpent;
        uint256 fullCurveQ = full.curveQuote;
        uint256 fullTokensT = full.tokensAcquired;
        vm.revertToState(baseSnap);

        console2.log("OF-3 discovered full-sellout cost K:", fullCostK);
        console2.log("OF-3 full curveQuote Q:", fullCurveQ, "fullTokens T:", fullTokensT);
        assertGt(fullCostK, raiseAmount);
        assertLt(fullCostK, 0.30 ether, "OF-3: 0.30 ether budget must exceed K so P < U is observed");

        // Now test 4 independent budgets (K-1, K, K+1, 110% K) on fresh identical-config launches!
        uint256[4] memory budgets = [fullCostK - 1, fullCostK, fullCostK + 1, (fullCostK * 110) / 100];
        string[4] memory labels = ["K-1", "K", "K+1", "110%K"];

        bool observedOverCapacityPartialChange = false;
        for (uint256 i = 0; i < 4; i++) {
            uint256 u = budgets[i];
            address tokI = _createDefaultLaunch(raiseAmount, 0.10 ether, u, 1e15);
            vm.prank(alice);
            pool.join{value: 0.10 ether}(tokI);
            vm.prank(bob);
            pool.join{value: 0.10 ether}(tokI);
            vm.prank(carol);
            pool.join{value: 0.10 ether}(tokI);
            vm.warp(block.timestamp + 301);

            uint256 poolBalBefore = address(pool).balance;
            pool.finalize(tokI);
            uint256 poolBalAfter = address(pool).balance;

            ZeroXFourSpikePool.LaunchState memory stI = pool.getLaunch(tokI);
            address vaultAddr = stI.vault;
            uint256 pSpent = stI.netSpent;
            uint256 qCurve = stI.curveQuote;
            uint256 tAcq = stI.tokensAcquired;
            OpenFourTypes.Phase ph = IOpenFourVault(vaultAddr).phase();
            uint256 rem = IOpenFourVault(vaultAddr).remainingForSale();

            assertLe(pSpent, u, "OF-3: P > U");
            assertEq(poolBalBefore - poolBalAfter, pSpent, "OF-3: native delta != P");
            if (pSpent < u) {
                observedOverCapacityPartialChange = true;
            }
            console2.log(labels[i]);
            console2.log("  U:", u, "P:", pSpent);
            console2.log("  change (U-P):", u - pSpent, "Q:", qCurve);
            console2.log("  T:", tAcq);
            console2.log("  phase:", uint256(ph), "remainingForSale:", rem);
        }

        assertTrue(observedOverCapacityPartialChange, "OF-3: expected at least one case with P < U");
    }

    /// @notice OF-3 negative: impossible maxPriceWeiPerToken (unreachable minOut) reverts atomically with zero partial state.
    function test_OF3_MinOutRevertsAtomically() public {
        // Set impossibly low maxPriceWeiPerToken = 1 wei so minOut = 1e35 >> 8e27 total supply.
        address token = _createDefaultLaunch(0.5 ether, 0.05 ether, 0.10 ether, 1);
        vm.prank(alice);
        pool.join{value: 0.05 ether}(token);
        vm.prank(bob);
        pool.join{value: 0.05 ether}(token);
        vm.prank(carol);
        pool.join{value: 0.05 ether}(token);
        vm.warp(block.timestamp + 301);

        uint256 poolBalBefore = address(pool).balance;
        vm.expectRevert();
        pool.finalize(token);
        assertEq(address(pool).balance, poolBalBefore);
        ZeroXFourSpikePool.LaunchState memory st = pool.getLaunch(token);
        assertEq(uint256(st.status), uint256(ZeroXFourSpikePool.Status.Active));
        assertFalse(IZeroXFourCustomData(st.customData).batchExecuted());
    }

    /// @notice OF-4: Full-sellout atomic finalize triggers native BondingPcsV2 graduation with valid V2 pair & reserves.
    function test_OF4_FullSelloutAtomicNativeGraduationPcsV2() public {
        address token = _createDefaultLaunch(0.10 ether, 0.10 ether, 0.30 ether, 1e15);
        vm.prank(alice);
        pool.join{value: 0.10 ether}(token);
        vm.prank(bob);
        pool.join{value: 0.10 ether}(token);
        vm.prank(carol);
        pool.join{value: 0.10 ether}(token);

        vm.warp(block.timestamp + 301);

        vm.recordLogs();
        pool.finalize(token);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        bytes32 tradeExecSig = keccak256(
            "TradeExecuted(address,address,uint256,bool,address,address,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256)"
        );
        bytes32 migrateExecSig = keccak256(
            "MigrateExecuted(uint256,address,address,address,address,bytes8,uint256,uint256,bytes32,uint8,bytes)"
        );

        uint256 tradeExecCount = 0;
        uint256 migrateExecCount = 0;
        bytes8 migrateTagId;
        uint8 migratedDataVersion;
        bytes memory encodedMigratedData;

        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter == address(core) && logs[i].topics[0] == tradeExecSig) {
                tradeExecCount++;
                assertEq(address(uint160(uint256(logs[i].topics[1]))), token);
                assertEq(address(uint160(uint256(logs[i].topics[2]))), address(pool));
            }
            if (logs[i].emitter == address(core) && logs[i].topics[0] == migrateExecSig) {
                migrateExecCount++;
                (
                    ,
                    ,
                    migrateTagId,
                    ,
                    ,
                    ,
                    migratedDataVersion,
                    encodedMigratedData
                ) = abi.decode(
                    logs[i].data,
                    (address, address, bytes8, uint256, uint256, bytes32, uint8, bytes)
                );
            }
        }

        assertEq(tradeExecCount, 1, "OF-4: expected exactly 1 TradeExecuted");
        assertEq(migrateExecCount, 1, "OF-4: expected atomic MigrateExecuted in same finalize tx");

        ZeroXFourSpikePool.LaunchState memory fin = pool.getLaunch(token);
        address customDataAddr = fin.customData;
        address vaultAddr = fin.vault;
        assertEq(uint256(IOpenFourVault(vaultAddr).phase()), uint256(OpenFourTypes.Phase.Migrated), "OF-4: not Migrated");
        assertTrue(IZeroXFourCustomData(customDataAddr).migrated(), "OF-4: customData.onMigrate not recorded");

        address pairFromFactory = IPancakeV2Factory(PCS_V2_TESTNET_FACTORY).getPair(token, wbnb);
        assertTrue(pairFromFactory != address(0), "OF-4: PCS V2 pair missing");
        assertEq(migratedDataVersion, 1, "OF-4: unexpected migratedDataVersion");
        assertEq(encodedMigratedData.length, 32, "OF-4: unexpected encodedMigratedData length");
        address pairFromEvent = abi.decode(encodedMigratedData, (address));
        assertEq(pairFromEvent, pairFromFactory, "OF-4: event pair != factory pair");
        (uint112 r0, uint112 r1,) = IPancakeV2Pair(pairFromFactory).getReserves();
        assertGt(r0, 0, "OF-4: reserve0 == 0");
        assertGt(r1, 0, "OF-4: reserve1 == 0");

        console2.log("OF-4 migrateTagId:");
        console2.logBytes8(migrateTagId);
        console2.log("OF-4 migrateDataVersion:", migratedDataVersion);
        console2.log("OF-4 PCS V2 pair:", pairFromFactory);
        console2.log("OF-4 reserves:", uint256(r0), uint256(r1));
    }
}
