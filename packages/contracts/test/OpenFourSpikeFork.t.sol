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
import {IOpenFourTradeModule} from "../src/openfour/interfaces/IOpenFourTradeModule.sol";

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
/// @notice Gate 0.5 Phase-0 blocking experiments (OF-1, OF-2, OF-3, OF-4) + post-bind regressions
///         against real official OpenFour implementations forked from BSC Testnet (block 150650540).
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
    bytes8 private constant EXPECTED_MIGRATE_TAG_ID = 0x37d2350f0b6e04f0;

    bytes32 private constant MOD_TOKEN_STANDARD = keccak256("TOKEN_STANDARD");
    bytes32 private constant MOD_VAULT_BASIC = keccak256("VAULT_BASIC");
    bytes32 private constant MOD_CURVE_BONDING = keccak256("CURVE_BONDING");
    bytes32 private constant MOD_MIGRATE_BONDING = keccak256("MIGRATE_BONDING");
    bytes32 private constant MOD_TRADE_0XFOUR = keccak256("TRADE_0XFOUR_V1");
    bytes32 private constant MOD_CUSTOM_0XFOUR = keccak256("CUSTOM_DATA_0XFOUR_V1");

    bytes32 private constant SIG_TRADE_EXECUTED = keccak256(
        "TradeExecuted(address,address,uint256,bool,address,address,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256)"
    );
    bytes32 private constant SIG_PHASE_TRANSITION = keccak256("PhaseTransition(address,uint8,uint8,address)");
    bytes32 private constant SIG_MIGRATE_EXECUTED = keccak256(
        "MigrateExecuted(uint256,address,address,address,address,bytes8,uint256,uint256,bytes32,uint8,bytes)"
    );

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
    bytes32 private srcTokenImplId;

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
        srcTokenImplId = srcPreset.tokenImplId;
        IOpenFourRegistry.TokenImplRecord memory tokRec = srcReg.getTokenImpl(srcTokenImplId);
        registry.upsertTokenImpl(srcTokenImplId, tokRec.implementation, tokRec.version);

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

        _upsertPreset(true, true);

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

    function _upsertPreset(bool active, bool createEnabled) internal {
        registry.upsertPreset(
            OpenFourTypes.Preset({
                id: PRESET_ID,
                name: "0xFour Private Fair Launch v1",
                description: "Single-window uniform-price launch with zero-knowledge private claim",
                version: "1.0.0",
                active: active,
                createEnabled: createEnabled,
                validator: address(validator),
                tokenModuleId: MOD_TOKEN_STANDARD,
                vaultModuleId: MOD_VAULT_BASIC,
                curveModuleId: MOD_CURVE_BONDING,
                tradeModuleId: MOD_TRADE_0XFOUR,
                migrateModuleId: MOD_MIGRATE_BONDING,
                tokenImplId: srcTokenImplId,
                customDataId: MOD_CUSTOM_0XFOUR,
                author: address(this)
            })
        );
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
        uint256 reqId,
        string memory name,
        string memory symbol,
        uint256 maxSupply,
        uint256 saleAmount,
        uint256 raiseAmount,
        uint256 presaleQuote,
        IZeroXFourCustomData.LaunchConfig memory cfg
    ) internal view returns (bytes memory createArgs) {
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
            nextReqId++,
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

    /// @notice OF-1: 6-slot schema verification + 6 locked-window Tools.estimate* observations
    ///         + sniper rejects + finalize simulation vs real execution (0 wei diff).
    function test_OF1_LockedWindowEstimatesAndFinalizeSimulation() public {
        // Verify exact upstream 6-slot schema normalization behavior:
        // Only slots 0 (token) and 1 (vault) return empty kind/version/params on official BSC Testnet OpenFourTools;
        // slots 2..5 return explicit kinds ("curve", "trade", "migrate", "customData").
        (
            ModuleEncodeSchema memory sTok,
            ModuleEncodeSchema memory sVault,
            ModuleEncodeSchema memory sCurve,
            ModuleEncodeSchema memory sTrade,
            ModuleEncodeSchema memory sMig,
            ModuleEncodeSchema memory sCustom
        ) = tools.getPresetEncodeSchemas(PRESET_ID);

        assertEq(bytes(sTok.kind).length, 0, "OF-1: expected empty kind on official slot 0 (token)");
        assertEq(sTok.version, 0, "OF-1: expected version 0 on official slot 0 (token)");
        assertEq(sTok.params.length, 0, "OF-1: expected 0 params on official slot 0 (token)");

        assertEq(bytes(sVault.kind).length, 0, "OF-1: expected empty kind on official slot 1 (vault)");
        assertEq(sVault.version, 0, "OF-1: expected version 0 on official slot 1 (vault)");
        assertEq(sVault.params.length, 0, "OF-1: expected 0 params on official slot 1 (vault)");

        assertEq(sCurve.kind, "curve", "OF-1: slot 2 kind != curve");
        assertEq(sCurve.params.length, 0);
        assertEq(sTrade.kind, "trade", "OF-1: slot 3 kind != trade");
        assertEq(sTrade.version, 1);
        assertEq(sTrade.params.length, 0);
        assertEq(sMig.kind, "migrate", "OF-1: slot 4 kind != migrate");
        assertEq(sMig.params.length, 0);
        assertEq(sCustom.kind, "customData", "OF-1: slot 5 kind != customData");
        assertEq(sCustom.version, 1);
        assertEq(sCustom.params.length, 9);

        address token = _createDefaultLaunch(0.5 ether, 0.05 ether, 0.10 ether, 1e15);

        // 6 locked-window Tools.estimate* observations (external trader & pool) faithfully recording return vs revert.
        string memory obs1 = _observeLockedEstimate("external.estimateBuy", token, sniper, true, false, 1_000_000 ether);
        string memory obs2 = _observeLockedEstimate("external.estimateBuyByBudget", token, sniper, true, true, 0.05 ether);
        string memory obs3 = _observeLockedEstimate("external.estimateSell", token, sniper, false, false, 1_000_000 ether);
        string memory obs4 = _observeLockedEstimate("pool.estimateBuy", token, address(pool), true, false, 1_000_000 ether);
        string memory obs5 = _observeLockedEstimate("pool.estimateBuyByBudget", token, address(pool), true, true, 0.05 ether);
        string memory obs6 = _observeLockedEstimate("pool.estimateSell", token, address(pool), false, false, 1_000_000 ether);

        // Verify TradeModule returns LaunchLocked directly AND Core rejects both buy & buyByBudget.
        OpenFourTypes.TradeResult memory directEval = IOpenFourTradeModule(IOpenFourToken(token).tradeModule())
            .evaluate(
                OpenFourTypes.TradeContext({
                    token: token,
                    trader: sniper,
                    amount: 1_000_000 ether,
                    isBuy: true,
                    timestamp: block.timestamp,
                    blockNumber: block.number,
                    remainingForSale: 8_000_000_000 ether,
                    totalRaised: 0,
                    curveQuote: 0.05 ether,
                    proof: ""
                })
            );
        assertFalse(directEval.allowed);
        assertEq(directEval.revertData, abi.encodeWithSelector(ZeroXFourTradeModule.LaunchLocked.selector));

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

        // Snapshot pre-state -> simulate full finalize (reading returned P,T) -> revert -> run real finalize.
        uint256 snap = vm.snapshotState();
        (uint256 simP, uint256 simT) = pool.finalize(token);
        vm.revertToState(snap);

        (uint256 realP, uint256 realT) = pool.finalize(token);
        ZeroXFourSpikePool.LaunchState memory real = pool.getLaunch(token);

        assertEq(simP, realP, "OF-1: simulated P != real P");
        assertEq(simT, realT, "OF-1: simulated T != real T");
        assertEq(real.netSpent, realP);
        assertEq(real.tokensAcquired, realT);
        assertGt(realP, 0);
        assertGt(realT, 0);
        assertGt(real.refundPerTicket, 0);

        // Export structured local Fork evidence (gitignored).
        vm.createDir("../../evidence/gate05-fork/OF-1", true);
        vm.writeFile(
            "../../evidence/gate05-fork/OF-1/estimates.json",
            string.concat(
                "{\n  \"forkBlock\": ",
                vm.toString(block.number),
                ",\n  \"slot0EmptyNormalized\": true,\n  \"slot1EmptyNormalized\": true,\n  \"observations\": [\n",
                "    ", obs1, ",\n",
                "    ", obs2, ",\n",
                "    ", obs3, ",\n",
                "    ", obs4, ",\n",
                "    ", obs5, ",\n",
                "    ", obs6, "\n  ]\n}\n"
            )
        );
        vm.writeFile(
            "../../evidence/gate05-fork/OF-1/simulation.json",
            string.concat(
                "{\"simP\":\"", vm.toString(simP), "\",\"realP\":\"", vm.toString(realP),
                "\",\"diffP\":\"0\",\"simT\":\"", vm.toString(simT), "\",\"realT\":\"", vm.toString(realT),
                "\",\"diffT\":\"0\",\"curveQuote\":\"", vm.toString(real.curveQuote), "\"}\n"
            )
        );
        vm.writeFile(
            "../../evidence/gate05-fork/OF-1/receipt.json",
            string.concat(
                "{\"environment\":\"fork\",\"forkBlock\":", vm.toString(block.number),
                ",\"token\":\"", vm.toString(token),
                "\",\"directBuyReverted\":\"CoreErrTradeRejected\",\"directBuyByBudgetReverted\":\"CoreErrBudgetNotExecutable\",\"innerTradeRevertData\":\"0x32da8005\"}\n"
            )
        );
        vm.writeFile(
            "../../evidence/gate05-fork/OF-1/result.json",
            "{\"id\":\"OF-1\",\"environment\":\"fork\",\"status\":\"PASS\",\"liveTestnetStatus\":\"NOT RUN\"}\n"
        );
    }

    function _observeLockedEstimate(
        string memory label,
        address token,
        address trader,
        bool isBuy,
        bool byBudget,
        uint256 amt
    ) internal returns (string memory jsonRow) {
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
            assertEq(est.userPays, 0, "OF-1: locked estimate returned non-zero userPays");
            assertEq(est.tokenAmount, 0, "OF-1: locked estimate returned non-zero tokenAmount");
            return string.concat(
                "{\"label\":\"", label, "\",\"outcome\":\"returned_zero\",\"userPays\":\"0\",\"tokenAmount\":\"0\"}"
            );
        }
        bytes4 sel = ret.length >= 4 ? bytes4(ret) : bytes4(0);
        return string.concat(
            "{\"label\":\"", label, "\",\"outcome\":\"reverted\",\"selector\":\"", vm.toString(sel), "\"}"
        );
    }

    /// @notice OF-2: Identical validly signed createToken requests differing ONLY in requestId & presaleQuote.
    ///         Control (presaleQuote = 0) succeeds; positive presaleQuote reverts due to TradeModule LaunchLocked().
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

        uint256 snap = vm.snapshotState();

        // Control: presaleQuote = 0 succeeds.
        bytes memory okArgs = _buildCreateArgs(
            2001,
            "OF2 Identical",
            "OF2I",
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

        // Verify TradeModule directly returns allowed=false + LaunchLocked() for creator presale context.
        OpenFourTypes.TradeResult memory innerEval = IOpenFourTradeModule(IOpenFourToken(okToken).tradeModule())
            .evaluate(
                OpenFourTypes.TradeContext({
                    token: okToken,
                    trader: creator,
                    amount: 1_000_000 ether,
                    isBuy: true,
                    timestamp: block.timestamp,
                    blockNumber: block.number,
                    remainingForSale: 8_000_000_000 ether,
                    totalRaised: 0,
                    curveQuote: 0.05 ether,
                    proof: ""
                })
            );
        assertFalse(innerEval.allowed);
        assertEq(innerEval.revertData, abi.encodeWithSelector(ZeroXFourTradeModule.LaunchLocked.selector));

        // Negative: identical name/symbol/params changing ONLY requestId & presaleQuote!
        // Capture exact low-level revert bytes from Core.createToken so the actual negative call revert is recorded.
        vm.revertToState(snap);

        bytes memory presaleArgs = _buildCreateArgs(
            2002,
            "OF2 Identical",
            "OF2I",
            10_000_000_000 ether,
            8_000_000_000 ether,
            0.5 ether,
            0.05 ether,
            cfg
        );
        bytes memory presaleSig = _signCreate(creator, presaleArgs);
        uint256 creatorBalBefore = creator.balance;

        vm.prank(creator);
        (bool negOk, bytes memory negRet) = address(core).call{value: 0.05 ether}(
            abi.encodeCall(IOpenFourCore.createToken, (presaleArgs, presaleSig))
        );
        assertFalse(negOk, "OF-2: presale createToken unexpectedly succeeded");
        assertEq(bytes4(negRet), IOpenFourErrors.CoreErrTradeRejected.selector, "OF-2: unexpected revert selector");
        assertEq(creator.balance, creatorBalBefore, "OF-2: creator funds retained after revert");

        vm.createDir("../../evidence/gate05-fork/OF-2", true);
        vm.writeFile(
            "../../evidence/gate05-fork/OF-2/positive.json",
            string.concat("{\"requestId\":2001,\"presaleQuote\":\"0\",\"token\":\"", vm.toString(okToken), "\"}\n")
        );
        vm.writeFile(
            "../../evidence/gate05-fork/OF-2/rejection-trace.json",
            string.concat(
                "{\"negativeCreateCall\":{\"requestId\":2002,\"presaleQuote\":\"50000000000000000\",\"reverted\":true,\"outerRevertData\":\"",
                vm.toString(negRet),
                "\",\"outerError\":\"CoreErrTradeRejected\",\"survivingToken\":false,\"retainedCreatorFunds\":\"0\"},",
                "\"controlTradeModuleDirectCheck\":{\"allowed\":false,\"revertData\":\"",
                vm.toString(innerEval.revertData),
                "\",\"error\":\"LaunchLocked\"}}\n"
            )
        );
        vm.writeFile(
            "../../evidence/gate05-fork/OF-2/result.json",
            "{\"id\":\"OF-2\",\"environment\":\"fork\",\"status\":\"PASS\",\"liveTestnetStatus\":\"NOT RUN\"}\n"
        );
    }

    /// @notice OF-3: 4 independent budget tiers (K-1, K, K+1, ceil(110K/100)) reset from common snapshot,
    ///         asserting single TradeExecuted, exact native change U-P, hook equality, and P < U on full-sellout over-capacity.
    function test_OF3_CapacityBoundaryChangeAndPartialFill() public {
        uint256 raiseAmount = 0.10 ether;
        uint256 commonSnap = vm.snapshotState();

        // Probe exact full-sellout all-in cost K on a temporary run, then revert to commonSnap.
        address probeTok = _createDefaultLaunch(raiseAmount, 0.10 ether, 0.30 ether, 1e15);
        vm.prank(alice);
        pool.join{value: 0.10 ether}(probeTok);
        vm.prank(bob);
        pool.join{value: 0.10 ether}(probeTok);
        vm.prank(carol);
        pool.join{value: 0.10 ether}(probeTok);
        vm.warp(block.timestamp + 301);
        (uint256 fullCostK,) = pool.finalize(probeTok);
        vm.revertToState(commonSnap);

        uint256 ceil110K = (fullCostK * 110 + 99) / 100;
        assertEq(ceil110K, 111099999999999996, "OF-3: ceil(110K/100) mismatch");

        uint256[4] memory budgets = [fullCostK - 1, fullCostK, fullCostK + 1, ceil110K];
        uint256[4] memory measuredChanges;
        string[4] memory labels = ["K-1", "K", "K+1", "ceil(110%K)"];
        string memory jsonRows = "";

        for (uint256 i = 0; i < 4; i++) {
            // Reset to exact identical pre-state before every single budget tier!
            vm.revertToState(commonSnap);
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
            vm.recordLogs();
            (uint256 pSpent, uint256 tAcq) = pool.finalize(tokI);
            Vm.Log[] memory logs = vm.getRecordedLogs();
            uint256 poolBalAfter = address(pool).balance;

            uint256 tradeExecCount = 0;
            for (uint256 j = 0; j < logs.length; j++) {
                if (logs[j].emitter == address(core) && logs[j].topics[0] == SIG_TRADE_EXECUTED) {
                    tradeExecCount++;
                    assertEq(address(uint160(uint256(logs[j].topics[1]))), tokI);
                    assertEq(address(uint160(uint256(logs[j].topics[2]))), address(pool));
                }
            }
            assertEq(tradeExecCount, 1, "OF-3: expected exactly 1 TradeExecuted");

            ZeroXFourSpikePool.LaunchState memory stI = pool.getLaunch(tokI);
            IZeroXFourCustomData cdI = IZeroXFourCustomData(stI.customData);
            OpenFourTypes.Phase ph = IOpenFourVault(stI.vault).phase();
            uint256 rem = IOpenFourVault(stI.vault).remainingForSale();

            assertLe(pSpent, u, "OF-3: P > U");
            assertEq(poolBalBefore - poolBalAfter, pSpent, "OF-3: native delta != P");
            assertEq(pSpent, cdI.batchTraderQuote(), "OF-3: P != hook.traderQuote");
            assertEq(tAcq, cdI.batchExecutedAmount(), "OF-3: T != hook.executedAmount");
            assertEq(stI.curveQuote, cdI.batchCurveQuote(), "OF-3: Q != hook.curveQuote");
            assertLe((pSpent - stI.curveQuote) * 10_000, stI.curveQuote * uint256(stI.maxFeeBps), "OF-3: fee cap");
            measuredChanges[i] = u - pSpent;

            if (i == 0) {
                assertEq(uint256(ph), uint256(OpenFourTypes.Phase.Trading), "OF-3 K-1: expected Trading");
                assertGt(rem, 0, "OF-3 K-1: expected remainingForSale > 0");
            } else {
                assertEq(uint256(ph), uint256(OpenFourTypes.Phase.Migrated), "OF-3 full: expected Migrated");
                assertEq(rem, 0, "OF-3 full: expected remainingForSale == 0");
                if (i >= 2) {
                    // Explicitly assert P < U on over-capacity full-sellout tiers (K+1 and ceil(110%K)).
                    assertLt(pSpent, u, "OF-3 over-capacity: expected P < U with native change");
                }
            }

            if (i > 0) jsonRows = string.concat(jsonRows, ",\n");
            jsonRows = string.concat(
                jsonRows,
                "    {\"tier\":\"", labels[i], "\",\"U\":\"", vm.toString(u),
                "\",\"P\":\"", vm.toString(pSpent), "\",\"change\":\"", vm.toString(measuredChanges[i]),
                "\",\"Q\":\"", vm.toString(stI.curveQuote), "\",\"T\":\"", vm.toString(tAcq),
                "\",\"phase\":", vm.toString(uint256(ph)), ",\"remaining\":\"", vm.toString(rem), "\"}"
            );
        }

        // Also execute the unreachable minOut negative check BEFORE emitting OF-3 PASS!
        vm.revertToState(commonSnap);
        address minOutTok = _createDefaultLaunch(0.5 ether, 0.05 ether, 0.10 ether, 1);
        vm.prank(alice);
        pool.join{value: 0.05 ether}(minOutTok);
        vm.prank(bob);
        pool.join{value: 0.05 ether}(minOutTok);
        vm.prank(carol);
        pool.join{value: 0.05 ether}(minOutTok);
        vm.warp(block.timestamp + 301);

        uint256 minOutBalBefore = address(pool).balance;
        vm.expectRevert(IOpenFourErrors.CoreErrSlippage.selector);
        pool.finalize(minOutTok);
        assertEq(address(pool).balance, minOutBalBefore);
        ZeroXFourSpikePool.LaunchState memory minOutSt = pool.getLaunch(minOutTok);
        assertEq(uint256(minOutSt.status), uint256(ZeroXFourSpikePool.Status.Active));
        assertFalse(IZeroXFourCustomData(minOutSt.customData).batchExecuted());

        vm.createDir("../../evidence/gate05-fork/OF-3", true);
        vm.writeFile(
            "../../evidence/gate05-fork/OF-3/capacity.json",
            string.concat(
                "{\n  \"fullCostK\": \"", vm.toString(fullCostK),
                "\",\n  \"minOutRevertVerified\": \"CoreErrSlippage\",\n  \"tiers\": [\n",
                jsonRows, "\n  ]\n}\n"
            )
        );
        vm.writeFile(
            "../../evidence/gate05-fork/OF-3/changes.json",
            string.concat(
                "{\"K-1_change\":\"", vm.toString(measuredChanges[0]),
                "\",\"K_change\":\"", vm.toString(measuredChanges[1]),
                "\",\"K+1_change\":\"", vm.toString(measuredChanges[2]),
                "\",\"ceil110K_change\":\"", vm.toString(measuredChanges[3]),
                "\",\"selectedPath\":\"Core.buyByBudget\"}\n"
            )
        );
        vm.writeFile(
            "../../evidence/gate05-fork/OF-3/result.json",
            "{\"id\":\"OF-3\",\"environment\":\"fork\",\"status\":\"PASS\",\"liveTestnetStatus\":\"NOT RUN\"}\n"
        );
    }

    /// @notice OF-3 negative: unreachable minOut reverts atomically with exact CoreErrSlippage().
    function test_OF3_MinOutRevertsAtomically() public {
        address token = _createDefaultLaunch(0.5 ether, 0.05 ether, 0.10 ether, 1);
        vm.prank(alice);
        pool.join{value: 0.05 ether}(token);
        vm.prank(bob);
        pool.join{value: 0.05 ether}(token);
        vm.prank(carol);
        pool.join{value: 0.05 ether}(token);
        vm.warp(block.timestamp + 301);

        uint256 poolBalBefore = address(pool).balance;
        vm.expectRevert(IOpenFourErrors.CoreErrSlippage.selector);
        pool.finalize(token);
        assertEq(address(pool).balance, poolBalBefore);
        ZeroXFourSpikePool.LaunchState memory st = pool.getLaunch(token);
        assertEq(uint256(st.status), uint256(ZeroXFourSpikePool.Status.Active));
        assertFalse(IZeroXFourCustomData(st.customData).batchExecuted());
    }

    /// @notice OF-4: Full-sellout atomic finalize triggers native BondingPcsV2 graduation with exact
    ///         PhaseTransition 1->5->2->3, MigrateExecuted fields, tag=0x37d2350f0b6e04f0, and sorted V2 pair reserves.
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

        ZeroXFourSpikePool.LaunchState memory fin = pool.getLaunch(token);
        address rtMigrateModule = IOpenFourToken(token).migrateModule();

        uint256 tradeExecCount = 0;
        uint256 migrateExecCount = 0;
        uint256 phaseIdx = 0;
        uint8[3] memory expFrom = [uint8(1), uint8(5), uint8(2)];
        uint8[3] memory expTo = [uint8(5), uint8(2), uint8(3)];

        address migVault;
        address migModule;
        bytes8 migrateTagId;
        uint8 migratedDataVersion;
        bytes memory encodedMigratedData;

        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter != address(core)) continue;

            if (logs[i].topics[0] == SIG_TRADE_EXECUTED) {
                tradeExecCount++;
                assertEq(address(uint160(uint256(logs[i].topics[1]))), token);
                assertEq(address(uint160(uint256(logs[i].topics[2]))), address(pool));
            } else if (logs[i].topics[0] == SIG_PHASE_TRANSITION) {
                assertEq(address(uint160(uint256(logs[i].topics[1]))), token);
                (uint8 fromPh, uint8 toPh,) = abi.decode(logs[i].data, (uint8, uint8, address));
                assertLt(phaseIdx, 3, "OF-4: unexpected extra PhaseTransition");
                assertEq(fromPh, expFrom[phaseIdx], "OF-4: PhaseTransition.from mismatch");
                assertEq(toPh, expTo[phaseIdx], "OF-4: PhaseTransition.to mismatch");
                phaseIdx++;
            } else if (logs[i].topics[0] == SIG_MIGRATE_EXECUTED) {
                migrateExecCount++;
                assertEq(uint256(logs[i].topics[1]), PRESET_ID, "OF-4: MigrateExecuted.presetId mismatch");
                assertEq(address(uint160(uint256(logs[i].topics[3]))), token, "OF-4: MigrateExecuted.token mismatch");
                (
                    migVault,
                    migModule,
                    migrateTagId,
                    ,
                    ,
                    ,
                    migratedDataVersion,
                    encodedMigratedData
                ) = abi.decode(logs[i].data, (address, address, bytes8, uint256, uint256, bytes32, uint8, bytes));
            }
        }

        assertEq(tradeExecCount, 1, "OF-4: expected exactly 1 TradeExecuted");
        assertEq(phaseIdx, 3, "OF-4: expected exact 1->5->2->3 PhaseTransition sequence");
        assertEq(migrateExecCount, 1, "OF-4: expected atomic MigrateExecuted in same finalize tx");
        assertEq(migVault, fin.vault, "OF-4: MigrateExecuted.vault mismatch");
        assertEq(migModule, rtMigrateModule, "OF-4: MigrateExecuted.migrateModule mismatch");
        assertEq(migrateTagId, EXPECTED_MIGRATE_TAG_ID, "OF-4: migrateTagId mismatch");
        assertEq(migratedDataVersion, 1, "OF-4: unexpected migratedDataVersion");
        assertEq(encodedMigratedData.length, 32, "OF-4: unexpected encodedMigratedData length");

        assertEq(uint256(IOpenFourVault(fin.vault).phase()), uint256(OpenFourTypes.Phase.Migrated), "OF-4: not Migrated");
        assertTrue(IZeroXFourCustomData(fin.customData).migrated(), "OF-4: customData.onMigrate not recorded");

        address pairFromFactory = IPancakeV2Factory(PCS_V2_TESTNET_FACTORY).getPair(token, wbnb);
        address pairFromEvent = abi.decode(encodedMigratedData, (address));
        assertTrue(pairFromFactory != address(0), "OF-4: PCS V2 pair missing");
        assertEq(pairFromEvent, pairFromFactory, "OF-4: event pair != factory pair");

        // Verify sorted token0/token1 order and positive reserves on BOTH token and WBNB sides.
        address expectedT0 = token < wbnb ? token : wbnb;
        address expectedT1 = token < wbnb ? wbnb : token;
        assertEq(IPancakeV2Pair(pairFromFactory).token0(), expectedT0, "OF-4: pair.token0 mismatch");
        assertEq(IPancakeV2Pair(pairFromFactory).token1(), expectedT1, "OF-4: pair.token1 mismatch");

        (uint112 r0, uint112 r1,) = IPancakeV2Pair(pairFromFactory).getReserves();
        uint256 tokenReserve = token < wbnb ? uint256(r0) : uint256(r1);
        uint256 wbnbReserve = token < wbnb ? uint256(r1) : uint256(r0);
        assertGt(tokenReserve, 0, "OF-4: tokenReserve == 0");
        assertGt(wbnbReserve, 0, "OF-4: wbnbReserve == 0");

        vm.createDir("../../evidence/gate05-fork/OF-4", true);
        vm.writeFile(
            "../../evidence/gate05-fork/OF-4/graduation.json",
            string.concat(
                "{\"presetId\":", vm.toString(PRESET_ID), ",\"token\":\"", vm.toString(token),
                "\",\"vault\":\"", vm.toString(fin.vault), "\",\"migrateModule\":\"", vm.toString(migModule),
                "\",\"migrateTagId\":\"0x37d2350f0b6e04f0\",\"migratedDataVersion\":1,\"phaseSequence\":\"1->5->2->3\",\"manualMigrateCalls\":0}\n"
            )
        );
        vm.writeFile(
            "../../evidence/gate05-fork/OF-4/pair.json",
            string.concat(
                "{\"pair\":\"", vm.toString(pairFromFactory), "\",\"token0\":\"", vm.toString(expectedT0),
                "\",\"token1\":\"", vm.toString(expectedT1), "\",\"tokenReserve\":\"", vm.toString(tokenReserve),
                "\",\"wbnbReserve\":\"", vm.toString(wbnbReserve), "\"}\n"
            )
        );
        vm.writeFile(
            "../../evidence/gate05-fork/OF-4/trace.md",
            "# OF-4 Fork Graduation Trace\n\n- Single atomic `finalize(token)` emitted 1 `TradeExecuted`, 3 `PhaseTransition` (`1->5->2->3`), and 1 `MigrateExecuted` (`tag=0x37d2350f0b6e04f0`, `v=1`).\n- Decoded pair matched official PancakeSwap V2 Testnet Factory `getPair(token, WBNB)` with sorted `token0/token1` and positive reserves on both sides.\n"
        );
        vm.writeFile(
            "../../evidence/gate05-fork/OF-4/result.json",
            "{\"id\":\"OF-4\",\"environment\":\"fork\",\"status\":\"PASS\",\"liveTestnetStatus\":\"NOT RUN\"}\n"
        );
    }

    /// @notice Regression: Deactivating preset after bind blocks further join & qualified finalize,
    ///         while permissionless cancelExpired + refundFor remain 100% available without Registry dependency.
    function test_Regression_PostBindDeactivationBlocksJoinAndFinalizeButAllowsExit() public {
        address token = _createDefaultLaunch(0.5 ether, 0.05 ether, 0.15 ether, 1e15);

        // Alice & Bob join while active.
        vm.prank(alice);
        pool.join{value: 0.05 ether}(token);
        vm.prank(bob);
        pool.join{value: 0.05 ether}(token);

        // Governance deactivates preset after bind.
        _upsertPreset(false, false);

        // New join by Carol must be rejected.
        vm.prank(carol);
        vm.expectRevert(abi.encodeWithSelector(ZeroXFourSpikePool.UntrustedToken.selector, "preset inactive"));
        pool.join{value: 0.05 ether}(token);

        // Even if N >= 3 had joined prior to deactivation, qualified finalize must reject;
        // here re-activate briefly so Carol joins, then deactivate again before finalize!
        _upsertPreset(true, true);
        vm.prank(carol);
        pool.join{value: 0.05 ether}(token);
        _upsertPreset(false, false);

        vm.warp(block.timestamp + 301);
        vm.expectRevert(abi.encodeWithSelector(ZeroXFourSpikePool.UntrustedToken.selector, "preset inactive"));
        pool.finalize(token);

        // After deadline, permissionless cancelExpired & refundFor STILL succeed with preset inactive!
        vm.warp(block.timestamp + 3601);
        pool.cancelExpired(token);

        uint256 aliceBefore = alice.balance;
        pool.refundFor(token, alice);
        assertEq(alice.balance - aliceBefore, 0.05 ether, "regression: alice full refund failed");
    }

    /// @notice Regression: Vault inventory drift after bind blocks subsequent join & qualified finalize.
    function test_Regression_PostBindVaultInventoryDriftBlocked() public {
        address token = _createDefaultLaunch(0.5 ether, 0.05 ether, 0.15 ether, 1e15);
        vm.prank(alice);
        pool.join{value: 0.05 ether}(token);

        ZeroXFourSpikePool.LaunchState memory st = pool.getLaunch(token);

        // Mock Vault.remainingForSale() returning drifted inventory.
        vm.mockCall(
            st.vault,
            abi.encodeCall(IOpenFourVault.remainingForSale, ()),
            abi.encode(st.initialSaleAmount - 1)
        );
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(ZeroXFourSpikePool.UntrustedToken.selector, "vault inventory drifted"));
        pool.join{value: 0.05 ether}(token);

        // Restore remainingForSale, let Bob & Carol join, then mock totalRaised > 0 before finalize.
        vm.clearMockedCalls();
        vm.prank(bob);
        pool.join{value: 0.05 ether}(token);
        vm.prank(carol);
        pool.join{value: 0.05 ether}(token);

        vm.warp(block.timestamp + 301);
        vm.mockCall(st.vault, abi.encodeCall(IOpenFourVault.totalRaised, ()), abi.encode(uint256(1)));
        vm.expectRevert(abi.encodeWithSelector(ZeroXFourSpikePool.UntrustedToken.selector, "vault inventory drifted"));
        pool.finalize(token);
        vm.clearMockedCalls();
    }
}
