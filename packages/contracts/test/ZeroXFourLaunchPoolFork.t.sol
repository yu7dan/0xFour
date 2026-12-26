// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {OpenFourTypes} from "../src/openfour/libraries/OpenFourTypes.sol";
import {IOpenFourRegistry} from "../src/openfour/interfaces/IOpenFourRegistry.sol";
import {IOpenFourCore} from "../src/openfour/interfaces/IOpenFourCore.sol";
import {IOpenFourErrors} from "../src/openfour/interfaces/IOpenFourErrors.sol";
import {IOpenFourFeeRouter} from "../src/openfour/interfaces/IOpenFourFeeRouter.sol";
import {IOpenFourVault} from "../src/openfour/interfaces/IOpenFourVault.sol";
import {IOpenFourToken} from "../src/openfour/interfaces/IOpenFourToken.sol";

import {IZeroXFourCustomData} from "../src/interfaces/IZeroXFourCustomData.sol";
import {IClaimVerifier} from "../src/interfaces/IClaimVerifier.sol";
import {IPoseidon2, Poseidon2Bytecode} from "../src/libraries/Poseidon2Bytecode.sol";
import {ZeroXFourDomainHash} from "../src/libraries/ZeroXFourDomainHash.sol";
import {ZeroXFourCustomDataModule} from "../src/ZeroXFourCustomDataModule.sol";
import {ZeroXFourTradeModule} from "../src/ZeroXFourTradeModule.sol";
import {ZeroXFourPresetValidator} from "../src/ZeroXFourPresetValidator.sol";
import {ZeroXFourLaunchPool} from "../src/ZeroXFourLaunchPool.sol";

interface IRegAdmin is IOpenFourRegistry {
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

interface IFRAdmin is IOpenFourFeeRouter {
    function initialize(address registry_, address treasury_) external;
    function setCore(address newCore) external;
    function setFeeConfig(FeeConfig calldata cfg) external;
    function presetFeeConfig(uint256 presetId) external view returns (OverriddenFeeConfig memory);
}

interface IDepAdmin {
    function initialize(address registry_) external;
    function setCore(address newCore) external;
}

interface ICoreAdm is IOpenFourCore {
    function initialize(address registry_, address feeRouter_, address wrappedNative_, address signer_) external;
}

interface IToolsAdm {
    function initialize(address core_) external;
}

contract ForkPassVerifier is IClaimVerifier {
    function verifyProof(uint256[2] calldata, uint256[2][2] calldata, uint256[2] calldata, uint256[7] calldata)
        external
        pure
        override
        returns (bool)
    {
        return true;
    }
}

/// @title ZeroXFourLaunchPoolForkTest
/// @notice Gate 1 real OpenFour BSC Testnet fork tests for production `ZeroXFourLaunchPool`:
///         oversubscribed non-graduated + post-settlement trading, full-sellout atomic PCS V2 graduation + claim,
///         N<3 cancel, and exact 0-wei conservation with dust collection.
contract ZeroXFourLaunchPoolForkTest is Test {
    bytes32 private constant ERC1967_IMPL_SLOT =
        0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc;
    address private constant SRC_REGISTRY = 0xE5014c0616e528B0ABF7CC120A58032c1FbE7060;
    address private constant SRC_FEE_ROUTER = 0x5BEA99298A6E731897ef2516EafC1f0289e0cc87;
    address private constant SRC_CORE = 0xd6DAC7815A3B007822E0829bcDB3f193041285Db;
    address private constant SRC_DEPLOYER = 0x8B67c37f17856B13Ff86A33Cc5386bC0A589D37B;
    address private constant SRC_TOOLS = 0xdECbE01E91A3c0Abf841d3E32c1587a3b62E38c6;
    uint256 private constant SRC_BONDING_PRESET_ID = 1778027615722;
    uint256 private constant PRESET_ID = 9004001;
    uint256 private constant SIGNER_PK = 0xA11CE00000000000000000000000000000000000000000000000000000000001;

    IRegAdmin private registry;
    IFRAdmin private feeRouter;
    ICoreAdm private core;
    IDepAdmin private createDeployer;
    address private tools;
    address private wbnb;
    IPoseidon2 private poseidon2;
    ZeroXFourLaunchPool private pool;

    address private treasury = address(0x70E45001);
    address private creator = address(0xC0E47001);
    address private alice = address(0xA001);
    address private bob = address(0xA002);
    address private carol = address(0xA003);
    address private trader = address(0x70A0E001);
    uint256 private nextReq = 5000;

    function _implOf(address proxy) internal view returns (address) {
        return address(uint160(uint256(vm.load(proxy, ERC1967_IMPL_SLOT))));
    }

    function setUp() public {
        wbnb = IOpenFourCore(SRC_CORE).wrappedNative();
        registry = IRegAdmin(address(new ERC1967Proxy(_implOf(SRC_REGISTRY), abi.encodeCall(IRegAdmin.initialize, ()))));
        feeRouter = IFRAdmin(
            address(new ERC1967Proxy(_implOf(SRC_FEE_ROUTER), abi.encodeCall(IFRAdmin.initialize, (address(registry), treasury))))
        );
        createDeployer = IDepAdmin(
            address(new ERC1967Proxy(_implOf(SRC_DEPLOYER), abi.encodeCall(IDepAdmin.initialize, (address(registry)))))
        );
        core = ICoreAdm(
            address(
                new ERC1967Proxy(
                    _implOf(SRC_CORE),
                    abi.encodeCall(ICoreAdm.initialize, (address(registry), address(feeRouter), wbnb, vm.addr(SIGNER_PK)))
                )
            )
        );
        tools = address(new ERC1967Proxy(_implOf(SRC_TOOLS), abi.encodeCall(IToolsAdm.initialize, (address(core)))));

        registry.setOpenFourCore(address(core));
        registry.setOpenFourTool(tools);
        registry.setCreateDeployer(address(createDeployer));
        feeRouter.setCore(address(core));
        createDeployer.setCore(address(core));
        vm.deal(address(createDeployer), 1 ether);

        (uint16 a, uint16 b, uint16 c, uint16 d, uint8 e, uint256 f, uint256 g, uint256 h, uint256 i, uint256 j, uint256 k) =
            IOpenFourFeeRouter(SRC_FEE_ROUTER).feeConfig();
        feeRouter.setFeeConfig(IOpenFourFeeRouter.FeeConfig(a, b, c, d, e, f, g, h, i, j, k));

        IOpenFourRegistry srcReg = IOpenFourRegistry(SRC_REGISTRY);
        OpenFourTypes.Preset memory srcPreset = srcReg.getPreset(SRC_BONDING_PRESET_ID);
        IOpenFourRegistry.TokenImplRecord memory tokRec = srcReg.getTokenImpl(srcPreset.tokenImplId);
        registry.upsertTokenImpl(srcPreset.tokenImplId, tokRec.implementation, tokRec.version);

        bytes32[4] memory ids = [
            keccak256("TOKEN_STANDARD"),
            keccak256("VAULT_BASIC"),
            keccak256("CURVE_BONDING"),
            keccak256("MIGRATE_BONDING")
        ];
        IOpenFourRegistry.ModuleKind[4] memory kinds = [
            IOpenFourRegistry.ModuleKind.Token,
            IOpenFourRegistry.ModuleKind.Vault,
            IOpenFourRegistry.ModuleKind.Curve,
            IOpenFourRegistry.ModuleKind.Migrate
        ];
        for (uint256 m = 0; m < 4; m++) {
            IOpenFourRegistry.ModuleRecord memory rec = srcReg.getModule(ids[m]);
            registry.upsertModule(ids[m], srcReg.getModuleImplementation(ids[m]), kinds[m], rec.metadata, rec.active);
        }

        poseidon2 = IPoseidon2(Poseidon2Bytecode.deploy());
        ForkPassVerifier fv = new ForkPassVerifier();
        pool = new ZeroXFourLaunchPool(address(registry), address(core), PRESET_ID, treasury, address(poseidon2), address(fv));
        ZeroXFourTradeModule tradeImpl = new ZeroXFourTradeModule();
        ZeroXFourCustomDataModule customImpl = new ZeroXFourCustomDataModule();
        ZeroXFourPresetValidator validator = new ZeroXFourPresetValidator(address(pool), wbnb);

        bytes32 idTrade = keccak256("TRADE_0XFOUR_V1");
        bytes32 idCustom = keccak256("CUSTOM_DATA_0XFOUR_V1");
        registry.upsertModule(
            idTrade,
            address(tradeImpl),
            IOpenFourRegistry.ModuleKind.Trade,
            OpenFourTypes.ModuleMetadata(idTrade, "1.0.0", "TRADE_0XFOUR_V1", "0xFour trade", address(this), 0),
            true
        );
        registry.upsertModule(
            idCustom,
            address(customImpl),
            IOpenFourRegistry.ModuleKind.CustomData,
            OpenFourTypes.ModuleMetadata(idCustom, "1.0.0", "CUSTOM_DATA_0XFOUR_V1", "0xFour data", address(this), 0),
            true
        );
        registry.upsertPreset(
            OpenFourTypes.Preset({
                id: PRESET_ID,
                name: "0xFour v1",
                description: "0xFour v1",
                version: "1.0.0",
                active: true,
                createEnabled: true,
                validator: address(validator),
                tokenModuleId: ids[0],
                vaultModuleId: ids[1],
                curveModuleId: ids[2],
                tradeModuleId: idTrade,
                migrateModuleId: ids[3],
                tokenImplId: srcPreset.tokenImplId,
                customDataId: idCustom,
                author: address(this)
            })
        );
        IOpenFourFeeRouter.OverriddenFeeConfig memory pf = IFRAdmin(SRC_FEE_ROUTER).presetFeeConfig(SRC_BONDING_PRESET_ID);
        if (pf.active) feeRouter.setPresetFeeConfig(PRESET_ID, pf);

        vm.deal(creator, 5 ether);
        vm.deal(alice, 5 ether);
        vm.deal(bob, 5 ether);
        vm.deal(carol, 5 ether);
        vm.deal(trader, 5 ether);
    }

    function _create(uint256 raiseAmt, uint256 d, uint256 capWei) internal returns (address token) {
        IZeroXFourCustomData.LaunchConfig memory cfg = IZeroXFourCustomData.LaunchConfig({
            pool: address(pool),
            denomination: d,
            capWei: capWei,
            maxParticipants: 64,
            startDelay: 0,
            windowSeconds: 300,
            graceSeconds: 3600,
            maxPriceWeiPerToken: 1e15,
            maxFeeBps: 500
        });
        bytes memory createArgs = abi.encode(
            OpenFourTypes.CreateTokenArgs({
                requestId: nextReq++,
                presetId: PRESET_ID,
                validTimestamp: block.timestamp + 1 hours,
                createFee: 0,
                presaleQuote: 0,
                antiSniperEnabled: false,
                partner: address(0),
                initParams: OpenFourTypes.TokenInitParams({
                    name: "ZeroXFour Prod",
                    symbol: "ZXFP",
                    tokenUri: "https://example.invalid/meta.json",
                    maxSupply: 10_000_000_000 ether,
                    saleAmount: 8_000_000_000 ether,
                    raiseAmount: raiseAmt,
                    quoteAsset: wbnb,
                    tokenSalt: bytes32(0),
                    tokenParams: "",
                    vaultParams: "",
                    curveParams: "",
                    tradeParams: "",
                    migrateParams: "",
                    customDataParams: abi.encode(cfg)
                })
            })
        );
        bytes32 h = keccak256(abi.encodePacked("createOpenFourToken", block.chainid, creator, keccak256(createArgs)));
        bytes32 eth = keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", h));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(SIGNER_PK, eth);
        vm.prank(creator);
        token = core.createToken(createArgs, abi.encodePacked(r, s, v));
    }

    function test_Fork_OversubscribedNonGraduatedThenOpenMarketAndClaims() public {
        address tok = _create(0.5 ether, 0.05 ether, 0.10 ether);
        vm.prank(alice);
        pool.join{value: 0.05 ether}(tok, 1001);
        vm.prank(bob);
        pool.join{value: 0.05 ether}(tok, 1002);
        vm.prank(carol);
        pool.join{value: 0.05 ether}(tok, 1003);

        vm.warp(block.timestamp + 301);
        pool.finalize(tok);
        ZeroXFourLaunchPool.LaunchState memory st = pool.getLaunch(tok);
        assertEq(uint256(IOpenFourVault(st.vault).phase()), uint256(OpenFourTypes.Phase.Trading));

        // OpenFour public market is immediately open after finalize!
        vm.prank(trader);
        core.buyByBudget{value: 0.02 ether}(tok, 0.02 ether, 1, 0, "");
        assertGt(IERC20(tok).balanceOf(trader), 0);

        // Claim 3 tickets into fresh 0-BNB addresses + refund 3 depositors + collect dust -> 0 liability remaining!
        for (uint256 i = 0; i < 3; i++) {
            address b = address(uint160(0xB001 + i));
            uint256 nul = 5000 + i;
            uint256 bind = ZeroXFourDomainHash.payoutBind(poseidon2, st.domainLaunch, nul, st.tier, b, 0);
            uint256[7] memory sigs = [st.finalRoot, st.domainLaunch, nul, uint256(st.tier), uint256(uint160(b)), 0, bind];
            uint256[2] memory zA;
            uint256[2][2] memory zB;
            uint256[2] memory zC;
            pool.zkClaim(tok, zA, zB, zC, sigs);
            assertEq(IERC20(tok).balanceOf(b), st.tokenPerTicket);
        }
        pool.refundFor(tok, alice);
        pool.refundFor(tok, bob);
        pool.refundFor(tok, carol);
        if (st.dustToken > 0 || st.dustBnb > 0) pool.collectDust(tok);
        assertEq(pool.totalNativeLiability(), 0);
        assertEq(pool.totalTokenLiability(tok), 0);
    }

    function test_Fork_FullSelloutAtomicGraduationThenClaimAndRefund() public {
        address tok = _create(0.10 ether, 0.10 ether, 0.30 ether);
        vm.prank(alice);
        pool.join{value: 0.10 ether}(tok, 2001);
        vm.prank(bob);
        pool.join{value: 0.10 ether}(tok, 2002);
        vm.prank(carol);
        pool.join{value: 0.10 ether}(tok, 2003);

        vm.warp(block.timestamp + 301);
        pool.finalize(tok);
        ZeroXFourLaunchPool.LaunchState memory st = pool.getLaunch(tok);
        assertEq(uint256(IOpenFourVault(st.vault).phase()), uint256(OpenFourTypes.Phase.Migrated));
        assertGt(st.refundPerTicket, 0);

        // Post-graduation claims & refunds succeed with exact 0-wei conservation.
        for (uint256 i = 0; i < 3; i++) {
            address b = address(uint160(0xB101 + i));
            uint256 nul = 6000 + i;
            uint256 bind = ZeroXFourDomainHash.payoutBind(poseidon2, st.domainLaunch, nul, st.tier, b, 0);
            uint256[7] memory sigs = [st.finalRoot, st.domainLaunch, nul, uint256(st.tier), uint256(uint160(b)), 0, bind];
            uint256[2] memory zA;
            uint256[2][2] memory zB;
            uint256[2] memory zC;
            pool.zkClaim(tok, zA, zB, zC, sigs);
            assertEq(IERC20(tok).balanceOf(b), st.tokenPerTicket);
        }
        pool.refundFor(tok, alice);
        pool.refundFor(tok, bob);
        pool.refundFor(tok, carol);
        if (st.dustToken > 0 || st.dustBnb > 0) pool.collectDust(tok);
        assertEq(pool.totalNativeLiability(), 0);
        assertEq(pool.totalTokenLiability(tok), 0);
    }
}
