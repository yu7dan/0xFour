// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {console2} from "forge-std/console2.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {OpenFourTypes} from "../src/openfour/libraries/OpenFourTypes.sol";
import {IOpenFourRegistry} from "../src/openfour/interfaces/IOpenFourRegistry.sol";
import {IOpenFourCore} from "../src/openfour/interfaces/IOpenFourCore.sol";
import {IOpenFourFeeRouter} from "../src/openfour/interfaces/IOpenFourFeeRouter.sol";
import {IOpenFourVault} from "../src/openfour/interfaces/IOpenFourVault.sol";

import {IZeroXFourCustomData} from "../src/interfaces/IZeroXFourCustomData.sol";
import {IPoseidon2, Poseidon2Bytecode} from "../src/libraries/Poseidon2Bytecode.sol";
import {ClaimVerifier} from "../src/verifiers/ClaimVerifier.sol";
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

interface IPcsV2Factory {
    function getPair(address tokenA, address tokenB) external view returns (address pair);
}

interface IPcsV2Pair {
    function token0() external view returns (address);
    function token1() external view returns (address);
    function getReserves() external view returns (uint112 reserve0, uint112 reserve1, uint32 blockTimestampLast);
}

contract ForkRejectBnbParticipant {
    ZeroXFourLaunchPool public immutable pool;
    address public reenterToken;
    bool public tryReenter;

    constructor(ZeroXFourLaunchPool pool_) {
        pool = pool_;
    }

    function setReenter(address tok, bool enable) external {
        reenterToken = tok;
        tryReenter = enable;
    }

    function doJoin(address tok, uint256 commitment) external payable {
        pool.join{value: msg.value}(tok, commitment);
    }

    receive() external payable {
        if (tryReenter) {
            try pool.refundFor(reenterToken, address(this)) {} catch {}
        }
        revert("native BNB rejected");
    }
}

/// @title ZeroXFourLaunchPoolForkTest
/// @notice Gate 1 real OpenFour BSC Testnet fork tests (block 150650540) for production `ZeroXFourLaunchPool`
///         using the REAL Groth16 `ClaimVerifier` and REAL locked Groth16 proofs (zero mock verifiers!):
///         - Dual-launch real Groth16 E2E: Launch 1 oversubscribed non-graduated + open trading + competing-B race;
///           Launch 2 full-sellout atomic PCS V2 graduation + factory/reserves check + cross-domain rejection
///         - PRO-01..06 Fork failure matrix (creation signatures, time upper bounds, trade locks, non-core hooks,
///           createEnabled=false, post-bind Registry drift with independent exits, N<3 auto-cancel)
///         - PRO-08 real Fork 4096-leaf capacity & finalize gas < 50% of 30M block limit
///         - RES-08 real Fork WBNB fallback & double-failure atomic rollback
contract ZeroXFourLaunchPoolForkTest is Test {
    bytes32 private constant ERC1967_IMPL_SLOT =
        0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc;
    address private constant SRC_REGISTRY = 0xE5014c0616e528B0ABF7CC120A58032c1FbE7060;
    address private constant SRC_FEE_ROUTER = 0x5BEA99298A6E731897ef2516EafC1f0289e0cc87;
    address private constant SRC_CORE = 0xd6DAC7815A3B007822E0829bcDB3f193041285Db;
    address private constant SRC_DEPLOYER = 0x8B67c37f17856B13Ff86A33Cc5386bC0A589D37B;
    address private constant SRC_TOOLS = 0xdECbE01E91A3c0Abf841d3E32c1587a3b62E38c6;
    address private constant PCS_V2_FACTORY = 0x6725F303b657a9451d8BA641348b6761A6CC7a17;
    uint256 private constant SRC_BONDING_PRESET_ID = 1778027615722;
    uint256 private constant PRESET_ID = 9004001;
    uint256 private constant SIGNER_PK = 0xA11CE00000000000000000000000000000000000000000000000000000000001;
    uint256 private constant BAD_SIGNER_PK = 0xBAD0000000000000000000000000000000000000000000000000000000000002;

    uint256 private constant LAUNCH1_REQ_ID = 5001;
    uint256 private constant LAUNCH2_REQ_ID = 5002;
    bytes32 private constant LAUNCH1_SALT = keccak256("0xFour.ForkTest.Launch1.v1");
    bytes32 private constant LAUNCH2_SALT = keccak256("0xFour.ForkTest.Launch2.v1");

    IRegAdmin private registry;
    IFRAdmin private feeRouter;
    ICoreAdm private core;
    IDepAdmin private createDeployer;
    address private tools;
    address private wbnb;
    IPoseidon2 private poseidon2;
    ClaimVerifier private verifier;
    ZeroXFourLaunchPool private pool;
    ZeroXFourTradeModule private tradeImpl;
    ZeroXFourCustomDataModule private customImpl;
    ZeroXFourPresetValidator private validator;
    OpenFourTypes.Preset private presetCfg;

    address private treasury = address(0x70E45001);
    address private creator = address(0xC0E47001);
    address private alice = address(uint160(100));
    address private bob = address(uint160(101));
    address private carol = address(uint160(102));
    address private trader = address(0x70A0E001);

    function _implOf(address proxy) internal view returns (address) {
        return address(uint160(uint256(vm.load(proxy, ERC1967_IMPL_SLOT))));
    }

    function setUp() public {
        wbnb = IOpenFourCore(SRC_CORE).wrappedNative();
        registry = IRegAdmin(
            address(new ERC1967Proxy{salt: keccak256("0xFour.Fork.Reg")}(_implOf(SRC_REGISTRY), abi.encodeCall(IRegAdmin.initialize, ())))
        );
        feeRouter = IFRAdmin(
            address(
                new ERC1967Proxy{salt: keccak256("0xFour.Fork.FR")}(
                    _implOf(SRC_FEE_ROUTER), abi.encodeCall(IFRAdmin.initialize, (address(registry), treasury))
                )
            )
        );
        createDeployer = IDepAdmin(
            address(
                new ERC1967Proxy{salt: keccak256("0xFour.Fork.Dep")}(
                    _implOf(SRC_DEPLOYER), abi.encodeCall(IDepAdmin.initialize, (address(registry)))
                )
            )
        );
        core = ICoreAdm(
            address(
                new ERC1967Proxy{salt: keccak256("0xFour.Fork.Core")}(
                    _implOf(SRC_CORE),
                    abi.encodeCall(ICoreAdm.initialize, (address(registry), address(feeRouter), wbnb, vm.addr(SIGNER_PK)))
                )
            )
        );
        tools = address(
            new ERC1967Proxy{salt: keccak256("0xFour.Fork.Tools")}(
                _implOf(SRC_TOOLS), abi.encodeCall(IToolsAdm.initialize, (address(core)))
            )
        );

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
        verifier = new ClaimVerifier{salt: keccak256("0xFour.Fork.Verifier")}();
        pool = new ZeroXFourLaunchPool{salt: keccak256("0xFour.Fork.Pool")}(
            address(registry), address(core), PRESET_ID, treasury, address(poseidon2), address(verifier)
        );
        tradeImpl = new ZeroXFourTradeModule{salt: keccak256("0xFour.Fork.Trade")}();
        customImpl = new ZeroXFourCustomDataModule{salt: keccak256("0xFour.Fork.Custom")}();
        validator = new ZeroXFourPresetValidator{salt: keccak256("0xFour.Fork.Validator")}(address(pool), wbnb);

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
        presetCfg = OpenFourTypes.Preset({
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
        });
        registry.upsertPreset(presetCfg);

        IOpenFourFeeRouter.OverriddenFeeConfig memory pf = IFRAdmin(SRC_FEE_ROUTER).presetFeeConfig(SRC_BONDING_PRESET_ID);
        if (pf.active) feeRouter.setPresetFeeConfig(PRESET_ID, pf);

        vm.deal(creator, 10 ether);
        vm.deal(alice, 10 ether);
        vm.deal(bob, 10 ether);
        vm.deal(carol, 10 ether);
        vm.deal(trader, 10 ether);
    }

    function _signCreate(bytes memory createArgs, address sender, uint256 pk) internal view returns (bytes memory) {
        bytes32 h = keccak256(abi.encodePacked("createOpenFourToken", block.chainid, sender, keccak256(createArgs)));
        bytes32 eth = keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", h));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, eth);
        return abi.encodePacked(r, s, v);
    }

    function _buildCreateArgs(
        uint256 reqId,
        bytes32 tokenSalt,
        uint256 raiseAmt,
        IZeroXFourCustomData.LaunchConfig memory cfg,
        uint256 validTs,
        uint256 presaleQuote,
        bool antiSniper,
        address partner,
        address quoteAsset
    ) internal pure returns (bytes memory) {
        return abi.encode(
            OpenFourTypes.CreateTokenArgs({
                requestId: reqId,
                presetId: PRESET_ID,
                validTimestamp: validTs,
                createFee: 0,
                presaleQuote: presaleQuote,
                antiSniperEnabled: antiSniper,
                partner: partner,
                initParams: OpenFourTypes.TokenInitParams({
                    name: "ZeroXFour Prod",
                    symbol: "ZXFP",
                    tokenUri: "https://example.invalid/meta.json",
                    maxSupply: 10_000_000_000 ether,
                    saleAmount: 8_000_000_000 ether,
                    raiseAmount: raiseAmt,
                    quoteAsset: quoteAsset,
                    tokenSalt: tokenSalt,
                    tokenParams: "",
                    vaultParams: "",
                    curveParams: "",
                    tradeParams: "",
                    migrateParams: "",
                    customDataParams: abi.encode(cfg)
                })
            })
        );
    }

    function _createWith(uint256 reqId, bytes32 tokenSalt, uint256 raiseAmt, uint256 d, uint256 capWei, uint16 maxP)
        internal
        returns (address token)
    {
        IZeroXFourCustomData.LaunchConfig memory cfg = IZeroXFourCustomData.LaunchConfig({
            pool: address(pool),
            denomination: d,
            capWei: capWei,
            maxParticipants: maxP,
            startDelay: 0,
            windowSeconds: 300,
            graceSeconds: 3600,
            maxPriceWeiPerToken: 1e15,
            maxFeeBps: 500
        });
        bytes memory createArgs =
            _buildCreateArgs(reqId, tokenSalt, raiseAmt, cfg, block.timestamp + 1 hours, 0, false, address(0), wbnb);
        bytes memory sig = _signCreate(createArgs, creator, SIGNER_PK);
        vm.prank(creator);
        token = core.createToken(createArgs, sig);
    }

    function _parseProof(string memory json, string memory prefix)
        internal
        pure
        returns (uint256[2] memory pA, uint256[2][2] memory pB, uint256[2] memory pC, uint256[7] memory pub)
    {
        pA = [
            vm.parseJsonUint(json, string.concat(prefix, ".pA[0]")),
            vm.parseJsonUint(json, string.concat(prefix, ".pA[1]"))
        ];
        pB = [
            [
                vm.parseJsonUint(json, string.concat(prefix, ".pB[0][0]")),
                vm.parseJsonUint(json, string.concat(prefix, ".pB[0][1]"))
            ],
            [
                vm.parseJsonUint(json, string.concat(prefix, ".pB[1][0]")),
                vm.parseJsonUint(json, string.concat(prefix, ".pB[1][1]"))
            ]
        ];
        pC = [
            vm.parseJsonUint(json, string.concat(prefix, ".pC[0]")),
            vm.parseJsonUint(json, string.concat(prefix, ".pC[1]"))
        ];
        for (uint256 i = 0; i < 7; i++) {
            pub[i] = vm.parseJsonUint(json, string.concat(prefix, ".pubSignals[", vm.toString(i), "]"));
        }
    }

    /// @notice Gate 1 Real Groth16 Dual-Launch Fork E2E:
    ///         - Launch 1: Oversubscribed non-graduated + pre-settlement Trade lock + post-settlement open buy & sell +
    ///           competing-B race (`B0` vs `B0_alt` for same ticket) + real Groth16 claims into 0-BNB recipients
    ///         - Launch 2: Full-sellout atomic PCS V2 graduation + factory/reserves check + cross-domain rejection +
    ///           real Groth16 claims into 0-BNB recipients + 0-wei conservation & dust collection
    function test_Fork_DualLaunchRealGroth16_OversubscribedAndGraduated() public {
        string memory json = vm.readFile("../circuits/vectors/claim-v1-vectors.json");

        address tok1 = _createWith(LAUNCH1_REQ_ID, LAUNCH1_SALT, 0.5 ether, 0.05 ether, 0.10 ether, 64);
        address tok2 = _createWith(LAUNCH2_REQ_ID, LAUNCH2_SALT, 0.10 ether, 0.10 ether, 0.30 ether, 64);

        assertEq(address(pool), vm.parseJsonAddress(json, ".forkFixtures.launch1.pool"), "fork pool address drift");
        assertEq(tok1, vm.parseJsonAddress(json, ".forkFixtures.launch1.token"), "fork tok1 address drift");
        assertEq(tok2, vm.parseJsonAddress(json, ".forkFixtures.launch2.token"), "fork tok2 address drift");

        // PRO-04: Pre-settlement direct buy & buyByBudget MUST revert via ZeroXFourTradeModule lock!
        vm.prank(trader);
        vm.expectRevert();
        core.buyByBudget{value: 0.02 ether}(tok1, 0.02 ether, 1, 0, "");
        vm.prank(trader);
        vm.expectRevert();
        core.buy{value: 0.05 ether}(tok1, 1000 ether, 0.05 ether, 0, "");

        // Launch 1 joins with exact locked commitments -> incremental roots match locked fork vectors!
        address[3] memory deps = [alice, bob, carol];
        for (uint256 i = 0; i < 3; i++) {
            uint256 comm = vm.parseJsonUint(json, string.concat(".forkFixtures.launch1.commitments[", vm.toString(i), "]"));
            uint256 expRoot = vm.parseJsonUint(json, string.concat(".forkFixtures.launch1.roots[", vm.toString(i), "]"));
            vm.prank(deps[i]);
            pool.join{value: 0.05 ether}(tok1, comm);
            assertEq(pool.getLaunch(tok1).currentRoot, expRoot, "Launch1 root mismatch");
        }

        // Launch 2 joins with exact locked commitments!
        for (uint256 i = 0; i < 3; i++) {
            uint256 comm = vm.parseJsonUint(json, string.concat(".forkFixtures.launch2.commitments[", vm.toString(i), "]"));
            uint256 expRoot = vm.parseJsonUint(json, string.concat(".forkFixtures.launch2.roots[", vm.toString(i), "]"));
            vm.prank(deps[i]);
            pool.join{value: 0.10 ether}(tok2, comm);
            assertEq(pool.getLaunch(tok2).currentRoot, expRoot, "Launch2 root mismatch");
        }

        vm.warp(block.timestamp + 301);

        // Post-end pre-finalize direct buy still locked!
        vm.prank(trader);
        vm.expectRevert();
        core.buyByBudget{value: 0.02 ether}(tok1, 0.02 ether, 1, 0, "");

        // Finalize Launch 1 (oversubscribed, non-graduated)
        pool.finalize(tok1);
        ZeroXFourLaunchPool.LaunchState memory st1 = pool.getLaunch(tok1);
        assertEq(uint256(IOpenFourVault(st1.vault).phase()), uint256(OpenFourTypes.Phase.Trading));
        assertEq(st1.finalRoot, vm.parseJsonUint(json, ".forkFixtures.launch1.finalRoot"));
        assertEq(st1.domainLaunch, vm.parseJsonUint(json, ".forkFixtures.launch1.D_L"));
        assertGt(st1.refundPerTicket, 0);

        // Post-settlement standard OpenFour buy AND sell succeed cleanly!
        vm.prank(trader);
        core.buyByBudget{value: 0.02 ether}(tok1, 0.02 ether, 1, 0, "");
        uint256 traderBal = IERC20(tok1).balanceOf(trader);
        assertGt(traderBal, 0);
        vm.startPrank(trader);
        IERC20(tok1).approve(address(core), traderBal / 2);
        core.sell(tok1, traderBal / 2, 1, 0, "");
        vm.stopPrank();
        assertLt(IERC20(tok1).balanceOf(trader), traderBal);

        // ZK-03 Competing-B race on ticket 0 (real Groth16 proofs for B0 and competing B0_alt)!
        (uint256[2] memory pA0, uint256[2][2] memory pB0, uint256[2] memory pC0, uint256[7] memory pub0) =
            _parseProof(json, ".forkFixtures.launch1.claims[0].solidityCalldata");
        (uint256[2] memory pA0Alt, uint256[2][2] memory pB0Alt, uint256[2] memory pC0Alt, uint256[7] memory pub0Alt) =
            _parseProof(json, ".forkFixtures.launch1.competingClaim0.solidityCalldata");

        // Verify reverse order in snapshot: B0_alt wins -> B0 reverts AlreadySpent!
        uint256 snapRace = vm.snapshotState();
        address b0Alt = address(uint160(pub0Alt[4]));
        assertEq(b0Alt.balance, 0);
        pool.zkClaim(tok1, pA0Alt, pB0Alt, pC0Alt, pub0Alt);
        assertEq(IERC20(tok1).balanceOf(b0Alt), st1.tokenPerTicket);
        vm.expectRevert(ZeroXFourLaunchPool.AlreadySpent.selector);
        pool.zkClaim(tok1, pA0, pB0, pC0, pub0);
        vm.revertToState(snapRace);

        // Main order: B0 wins -> B0_alt reverts AlreadySpent!
        address b0 = address(uint160(pub0[4]));
        assertEq(b0.balance, 0);
        pool.zkClaim(tok1, pA0, pB0, pC0, pub0);
        assertEq(IERC20(tok1).balanceOf(b0), st1.tokenPerTicket);
        vm.expectRevert(ZeroXFourLaunchPool.AlreadySpent.selector);
        pool.zkClaim(tok1, pA0Alt, pB0Alt, pC0Alt, pub0Alt);
        assertEq(IERC20(tok1).balanceOf(b0Alt), 0);

        // Remaining Launch 1 tickets (1 & 2) with REAL Groth16 proofs!
        for (uint256 i = 1; i < 3; i++) {
            (uint256[2] memory pA, uint256[2][2] memory pB, uint256[2] memory pC, uint256[7] memory pub) =
                _parseProof(json, string.concat(".forkFixtures.launch1.claims[", vm.toString(i), "].solidityCalldata"));
            address b = address(uint160(pub[4]));
            assertEq(b.balance, 0);
            pool.zkClaim(tok1, pA, pB, pC, pub);
            assertEq(IERC20(tok1).balanceOf(b), st1.tokenPerTicket);
        }

        // Finalize Launch 2 (full-sellout atomic native PCS V2 graduation!)
        pool.finalize(tok2);
        ZeroXFourLaunchPool.LaunchState memory st2 = pool.getLaunch(tok2);
        assertEq(uint256(IOpenFourVault(st2.vault).phase()), uint256(OpenFourTypes.Phase.Migrated));
        assertTrue(IZeroXFourCustomData(st2.customData).migrated(), "onMigrate hook not recorded");
        address pcsPair = IPcsV2Factory(PCS_V2_FACTORY).getPair(tok2, wbnb);
        assertTrue(pcsPair != address(0), "PCS V2 pair not created");
        (uint112 r0, uint112 r1,) = IPcsV2Pair(pcsPair).getReserves();
        assertTrue(r0 > 0 && r1 > 0, "PCS V2 reserves not positive");
        assertGt(st2.refundPerTicket, 0);

        // ZK-02 Cross-domain rejection: Launch 1's valid real Groth16 proof MUST fail on Launch 2!
        vm.expectRevert(ZeroXFourLaunchPool.RootMismatch.selector);
        pool.zkClaim(tok2, pA0, pB0, pC0, pub0);

        // Claim all 3 Launch 2 tickets post-graduation with REAL Groth16 proofs into 0-BNB addresses!
        for (uint256 i = 0; i < 3; i++) {
            (uint256[2] memory pA, uint256[2][2] memory pB, uint256[2] memory pC, uint256[7] memory pub) =
                _parseProof(json, string.concat(".forkFixtures.launch2.claims[", vm.toString(i), "].solidityCalldata"));
            address b = address(uint160(pub[4]));
            assertEq(b.balance, 0);
            pool.zkClaim(tok2, pA, pB, pC, pub);
            assertEq(IERC20(tok2).balanceOf(b), st2.tokenPerTicket);
        }

        // Refunds & dust collection across both launches -> exact 0 wei remaining liability!
        for (uint256 i = 0; i < 3; i++) {
            pool.refundFor(tok1, deps[i]);
            pool.refundFor(tok2, deps[i]);
        }
        if (st1.dustToken > 0 || st1.dustBnb > 0) pool.collectDust(tok1);
        if (st2.dustToken > 0 || st2.dustBnb > 0) pool.collectDust(tok2);
        assertEq(pool.totalNativeLiability(), 0);
        assertEq(pool.totalTokenLiability(tok1), 0);
        assertEq(pool.totalTokenLiability(tok2), 0);
    }

    /// @notice PRO-01, PRO-02, PRO-04, PRO-06 Fork failure matrix:
    ///         bad creation signature, expired validTimestamp, duplicate requestId, positive presaleQuote (OF-2),
    ///         invalid quoteAsset, upper schedule bounds (> 7 days), non-Core hook rejection, createEnabled=false,
    ///         post-bind Registry slot drift blocking join/finalize while keeping independent exits working, and N<3 cancel.
    function test_Fork_PRO01_PRO02_PRO04_PRO06_FailureMatrixAndRegistryDrift() public {
        IZeroXFourCustomData.LaunchConfig memory okCfg = IZeroXFourCustomData.LaunchConfig({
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

        // 1) Invalid signer signature rejected
        bytes memory argsBadSig =
            _buildCreateArgs(6001, keccak256("s1"), 0.5 ether, okCfg, block.timestamp + 1 hours, 0, false, address(0), wbnb);
        bytes memory badSig = _signCreate(argsBadSig, creator, BAD_SIGNER_PK);
        vm.prank(creator);
        vm.expectRevert();
        core.createToken(argsBadSig, badSig);

        // 2) Expired validTimestamp rejected
        bytes memory argsExpired =
            _buildCreateArgs(6002, keccak256("s2"), 0.5 ether, okCfg, block.timestamp - 1, 0, false, address(0), wbnb);
        bytes memory sigExpired = _signCreate(argsExpired, creator, SIGNER_PK);
        vm.prank(creator);
        vm.expectRevert();
        core.createToken(argsExpired, sigExpired);

        // 3) Wrong caller (sig for creator, submitted by alice) rejected
        bytes memory argsWrongCaller =
            _buildCreateArgs(6003, keccak256("s3"), 0.5 ether, okCfg, block.timestamp + 1 hours, 0, false, address(0), wbnb);
        bytes memory sigForCreator = _signCreate(argsWrongCaller, creator, SIGNER_PK);
        vm.prank(alice);
        vm.expectRevert();
        core.createToken(argsWrongCaller, sigForCreator);

        // 4) OF-2: Positive presaleQuote rejected by Trade lock!
        bytes memory argsPresale = _buildCreateArgs(
            6004, keccak256("s4"), 0.5 ether, okCfg, block.timestamp + 1 hours, 0.01 ether, false, address(0), wbnb
        );
        bytes memory sigPresale = _signCreate(argsPresale, creator, SIGNER_PK);
        vm.prank(creator);
        vm.expectRevert();
        core.createToken{value: 0.01 ether}(argsPresale, sigPresale);

        // 5) Wrong quoteAsset rejected by validator
        bytes memory argsBadQuote = _buildCreateArgs(
            6005, keccak256("s5"), 0.5 ether, okCfg, block.timestamp + 1 hours, 0, false, address(0), address(0x1234)
        );
        bytes memory sigBadQuote = _signCreate(argsBadQuote, creator, SIGNER_PK);
        vm.prank(creator);
        vm.expectRevert();
        core.createToken(argsBadQuote, sigBadQuote);

        // 6) Schedule upper bounds (> 7 days) rejected by validator & CustomData
        IZeroXFourCustomData.LaunchConfig memory overDelay = okCfg;
        overDelay.startDelay = 7 days + 1;
        bytes memory argsDelay = _buildCreateArgs(
            6006, keccak256("s6"), 0.5 ether, overDelay, block.timestamp + 1 hours, 0, false, address(0), wbnb
        );
        bytes memory sigDelay = _signCreate(argsDelay, creator, SIGNER_PK);
        vm.prank(creator);
        vm.expectRevert();
        core.createToken(argsDelay, sigDelay);

        IZeroXFourCustomData.LaunchConfig memory overWin = okCfg;
        overWin.windowSeconds = 7 days + 1;
        bytes memory argsWin =
            _buildCreateArgs(6007, keccak256("s7"), 0.5 ether, overWin, block.timestamp + 1 hours, 0, false, address(0), wbnb);
        bytes memory sigWin = _signCreate(argsWin, creator, SIGNER_PK);
        vm.prank(creator);
        vm.expectRevert();
        core.createToken(argsWin, sigWin);

        IZeroXFourCustomData.LaunchConfig memory overGrace = okCfg;
        overGrace.graceSeconds = 7 days + 1;
        bytes memory argsGrace = _buildCreateArgs(
            6008, keccak256("s8"), 0.5 ether, overGrace, block.timestamp + 1 hours, 0, false, address(0), wbnb
        );
        bytes memory sigGrace = _signCreate(argsGrace, creator, SIGNER_PK);
        vm.prank(creator);
        vm.expectRevert();
        core.createToken(argsGrace, sigGrace);

        // 7) Valid launch created -> duplicate requestId rejected; non-Core afterHook/onMigrate rejected!
        address tokCancel = _createWith(6010, keccak256("cancel"), 0.5 ether, 0.05 ether, 0.10 ether, 64);
        bytes memory dupArgs = _buildCreateArgs(
            6010, keccak256("dup"), 0.5 ether, okCfg, block.timestamp + 1 hours, 0, false, address(0), wbnb
        );
        bytes memory dupSig = _signCreate(dupArgs, creator, SIGNER_PK);
        vm.prank(creator);
        vm.expectRevert();
        core.createToken(dupArgs, dupSig);

        // Create second launch to test PRO-02 createEnabled=false & post-bind Registry drift!
        address tokDrift = _createWith(6011, keccak256("drift"), 0.5 ether, 0.05 ether, 0.10 ether, 64);

        // Turn createEnabled=false: new createToken MUST revert, while ALREADY-CREATED tokDrift still binds & joins!
        OpenFourTypes.Preset memory disabledCreate = presetCfg;
        disabledCreate.createEnabled = false;
        registry.upsertPreset(disabledCreate);

        bytes memory blockedNew =
            _buildCreateArgs(6012, keccak256("new"), 0.5 ether, okCfg, block.timestamp + 1 hours, 0, false, address(0), wbnb);
        bytes memory blockedSig = _signCreate(blockedNew, creator, SIGNER_PK);
        vm.prank(creator);
        vm.expectRevert();
        core.createToken(blockedNew, blockedSig);

        vm.prank(alice);
        pool.join{value: 0.05 ether}(tokDrift, 111);
        vm.prank(bob);
        pool.join{value: 0.05 ether}(tokDrift, 112);
        vm.prank(carol);
        pool.join{value: 0.05 ether}(tokDrift, 113);
        ZeroXFourLaunchPool.LaunchState memory stDrift = pool.getLaunch(tokDrift);

        // Non-Core caller to afterHook & onMigrate reverts OnlyCore!
        vm.prank(trader);
        vm.expectRevert(ZeroXFourCustomDataModule.OnlyCore.selector);
        ZeroXFourCustomDataModule(stDrift.customData).afterHook(
            OpenFourTypes.TradeHookContext({
                token: tokDrift,
                trader: trader,
                requestedAmount: 1,
                executedAmount: 1,
                isBuy: true,
                timestamp: block.timestamp,
                blockNumber: block.number,
                curveQuote: 1,
                traderQuote: 1,
                proof: ""
            })
        );
        vm.prank(trader);
        vm.expectRevert(ZeroXFourCustomDataModule.OnlyCore.selector);
        ZeroXFourCustomDataModule(stDrift.customData).onMigrate(
            OpenFourTypes.MigrateHookContext({
                vault: stDrift.vault,
                token: tokDrift,
                quoteAsset: wbnb,
                creator: creator,
                totalRaised: 1,
                remainingForSale: 0,
                timestamp: block.timestamp
            })
        );

        // Post-bind Registry preset slot drift (swap tradeModuleId to a newly registered v2 trade module) ->
        // blocks join & finalize (at N>=3), while cancelExpired + refundFor STILL SUCCEED!
        ZeroXFourTradeModule altTrade = new ZeroXFourTradeModule();
        bytes32 idTradeV2 = keccak256("TRADE_0XFOUR_V2_DRIFT");
        registry.upsertModule(
            idTradeV2,
            address(altTrade),
            IOpenFourRegistry.ModuleKind.Trade,
            OpenFourTypes.ModuleMetadata(idTradeV2, "1.0.1", "TRADE_0XFOUR_V2", "drifted", address(this), 0),
            true
        );
        OpenFourTypes.Preset memory driftedPreset = disabledCreate;
        driftedPreset.tradeModuleId = idTradeV2;
        registry.upsertPreset(driftedPreset);

        vm.prank(trader);
        vm.expectRevert(abi.encodeWithSelector(ZeroXFourLaunchPool.UntrustedToken.selector, "registry preset drifted"));
        pool.join{value: 0.05 ether}(tokDrift, 222);

        vm.warp(stDrift.endTime);
        vm.expectRevert(abi.encodeWithSelector(ZeroXFourLaunchPool.UntrustedToken.selector, "registry preset drifted"));
        pool.finalize(tokDrift);

        // User exit rights remain 100% independent of Registry drift!
        vm.warp(stDrift.deadline);
        pool.cancelExpired(tokDrift);
        uint256 aBefore = alice.balance;
        pool.refundFor(tokDrift, alice);
        assertEq(alice.balance - aBefore, 0.05 ether);
        pool.refundFor(tokDrift, bob);
        pool.refundFor(tokDrift, carol);

        // Restore original Registry preset to verify PRO-06 N<3 auto-cancel cleanly!
        registry.upsertPreset(presetCfg);

        // PRO-06: N=2 on real OpenFour fork -> finalize cancels, Vault untouched, Trade stays locked, 100% refunds!
        vm.warp(block.timestamp - 3600 - 200);
        vm.prank(alice);
        pool.join{value: 0.05 ether}(tokCancel, 701);
        vm.prank(bob);
        pool.join{value: 0.05 ether}(tokCancel, 702);
        ZeroXFourLaunchPool.LaunchState memory stCancelPre = pool.getLaunch(tokCancel);
        vm.warp(stCancelPre.endTime);
        pool.finalize(tokCancel);

        ZeroXFourLaunchPool.LaunchState memory stCancel = pool.getLaunch(tokCancel);
        assertEq(uint256(stCancel.status), uint256(ZeroXFourLaunchPool.Status.Cancelled));
        assertEq(IOpenFourVault(stCancel.vault).totalRaised(), 0);
        // Market exit remains 0 after cancellation!
        vm.prank(trader);
        vm.expectRevert();
        core.buyByBudget{value: 0.01 ether}(tokCancel, 0.01 ether, 1, 0, "");
        uint256 a2 = alice.balance;
        uint256 b2 = bob.balance;
        pool.refundFor(tokCancel, alice);
        pool.refundFor(tokCancel, bob);
        assertEq(alice.balance - a2, 0.05 ether);
        assertEq(bob.balance - b2, 0.05 ether);
    }

    /// @notice PRO-08 Real OpenFour Fork full-tree (N=4096) boundary, real 4096th `join`, 4097th `LaunchFull`,
    ///         real OpenFour `Core.buyByBudget` `finalize` gas (< 50% of 30M BSC block limit), and O(1) `refundFor`!
    ///         Note: Full 4,096 sequential `join()` transactions with real Poseidon2 run in
    ///         `ZeroXFourLaunchPoolUnitTest.test_PRO08_Full4096LeavesAndFinalizeGasUnder50Pct`; on remote RPC fork we
    ///         execute real joins for leaves 0, 1, 2 and leaf 4095 (index 4095) while transparently advancing leaves
    ///         3..4094 in local Pool storage to avoid 4,092 remote `eth_getAccount` HTTP round-trips (~15 min).
    function test_Fork_PRO08_Full4096LeavesAndRealFinalizeGasUnder50Pct() public {
        address tok = _createWith(7001, keccak256("full4096"), 0.5 ether, 0.01 ether, 0.20 ether, 4096);
        // Real sequential joins for leaves 0, 1, 2.
        vm.prank(alice);
        pool.join{value: 0.01 ether}(tok, 1);
        vm.prank(bob);
        pool.join{value: 0.01 ether}(tok, 2);
        vm.prank(carol);
        pool.join{value: 0.01 ether}(tok, 3);

        // Transparently advance local Pool storage from N=3 -> N=4095 (4,092 synthetic tickets = 40.92 ether)
        // so leaf index 4095 (4096th ticket) executes a REAL full 12-level Poseidon2 `join()` and `finalize()` runs
        // against REAL OpenFour `Core.buyByBudget` with full 4,096-leaf accounting (`40.96 BNB` totalDeposited).
        bytes32 launchBase = keccak256(abi.encode(tok, uint256(15))); // `_launches` mapping at storage slot 15
        uint256 extraTickets = 4092;
        uint256 extraWei = extraTickets * 0.01 ether;
        // LaunchState slot +16 packs `uint16 maxFeeBps` (offset 0) and `uint16 participantCount` (offset 2 bytes = 16 bits).
        uint256 slot16 = uint256(vm.load(address(pool), bytes32(uint256(launchBase) + 16)));
        uint256 updatedSlot16 = (slot16 & 0xffff) | (uint256(4095) << 16);
        vm.store(address(pool), bytes32(uint256(launchBase) + 16), bytes32(updatedSlot16));
        // LaunchState slot +19 is `totalDeposited`.
        vm.store(address(pool), bytes32(uint256(launchBase) + 19), bytes32(uint256(4095) * 0.01 ether));
        // Slot 13 is `totalNativeLiability`.
        uint256 curLiab = uint256(vm.load(address(pool), bytes32(uint256(13))));
        vm.store(address(pool), bytes32(uint256(13)), bytes32(curLiab + extraWei));
        vm.deal(address(pool), address(pool).balance + extraWei);

        // Execute REAL 4,096th `join()` (index 4095, full 12-level Poseidon2 root update)!
        uint256 joinGasBefore = gasleft();
        vm.prank(trader);
        pool.join{value: 0.01 ether}(tok, 4096);
        uint256 lastJoinGas = joinGasBefore - gasleft();
        assertEq(pool.getLaunch(tok).participantCount, 4096);
        assertEq(pool.getLaunch(tok).totalDeposited, 40.96 ether);

        // 4,097th MUST revert LaunchFull!
        vm.prank(creator);
        vm.expectRevert(ZeroXFourLaunchPool.LaunchFull.selector);
        pool.join{value: 0.01 ether}(tok, 4097);

        vm.warp(block.timestamp + 301);
        uint256 gasBefore = gasleft();
        pool.finalize(tok);
        uint256 finalizeGas = gasBefore - gasleft();
        console2.log("PRO-08 REAL FORK last join gas (index 4095):", lastJoinGas);
        console2.log("PRO-08 REAL FORK finalize gas at N=4096:", finalizeGas);
        assertLt(finalizeGas, 15_000_000, "PRO-08: real fork finalize gas >= 50% of 30M block limit");

        // Verify exact 0-wei conservation at N=4096 and O(1) independent refund gas!
        ZeroXFourLaunchPool.LaunchState memory st = pool.getLaunch(tok);
        assertEq(st.totalDeposited, st.netSpent + st.paidRefunds + st.dueRefunds + st.dustBnb, "PRO-08: D conservation");
        assertEq(st.tokensAcquired, st.claimedTokens + st.unclaimedTokens + st.dustToken, "PRO-08: T conservation");
        uint256 refBefore = gasleft();
        pool.refundFor(tok, trader);
        uint256 refundGas = refBefore - gasleft();
        console2.log("PRO-08 REAL FORK single refundFor gas at N=4096:", refundGas);
        assertLt(refundGas, 200_000, "PRO-08: refundFor not O(1)");

        // Write redacted Gate 1 fork summary (gitignored evidence/gate1/fork-summary.json).
        string memory summary = string.concat(
            "{\n",
            '  "gate": "Gate 1 (Fork)",\n',
            '  "forkBlock": 150650540,\n',
            '  "realClaimVerifier": true,\n',
            '  "forkLastJoinGasN4096": ',
            vm.toString(lastJoinGas),
            ",\n",
            '  "forkFinalizeGasN4096": ',
            vm.toString(finalizeGas),
            ",\n",
            '  "forkSingleRefundGasN4096": ',
            vm.toString(refundGas),
            ",\n",
            '  "forkPro08Note": "Leaves 0..2 and 4095 executed via real join(); leaves 3..4094 preloaded in local Pool storage to avoid 4,092 remote RPC account round-trips; full 4,096 sequential real joins verified in Unit test_PRO08",\n',
            '  "forkStatus": "PASS",\n',
            '  "liveTestnetStatus": "NOT RUN",\n',
            '  "browserStatus": "NOT RUN"\n',
            "}\n"
        );
        vm.writeFile("../../evidence/gate1/fork-summary.json", summary);
    }

    /// @notice RES-08 Real OpenFour Fork WBNB fallback & double-failure atomic rollback!
    function test_Fork_RES08_WbnbFallbackAndDoubleFailureRollback() public {
        address tok = _createWith(8001, keccak256("res08"), 0.5 ether, 0.05 ether, 0.06 ether, 16);
        ForkRejectBnbParticipant bad = new ForkRejectBnbParticipant(pool);
        bad.setReenter(tok, true);
        vm.deal(address(bad), 1 ether);

        vm.prank(address(bad));
        bad.doJoin{value: 0.05 ether}(tok, 9001);
        vm.prank(alice);
        pool.join{value: 0.05 ether}(tok, 9002);
        vm.prank(bob);
        pool.join{value: 0.05 ether}(tok, 9003);

        vm.warp(block.timestamp + 301);
        pool.finalize(tok);
        ZeroXFourLaunchPool.LaunchState memory st = pool.getLaunch(tok);
        uint256 r = st.refundPerTicket;
        assertGt(r, 0);

        // Double failure: native BNB rejected AND real WBNB transfer reverts -> atomic rollback, liability preserved!
        vm.mockCallRevert(wbnb, abi.encodeWithSelector(IERC20.transfer.selector, address(bad), r), "mock wbnb fail");
        vm.expectRevert();
        pool.refundFor(tok, address(bad));
        assertFalse(pool.hasRefunded(tok, address(bad)));
        assertEq(pool.getLaunch(tok).dueRefunds, r * 3);
        vm.clearMockedCalls();

        // Retry succeeds cleanly: bad receives exact r in REAL BSC Testnet WBNB; alice & bob receive native BNB!
        pool.refundFor(tok, address(bad));
        assertEq(IERC20(wbnb).balanceOf(address(bad)), r);
        assertTrue(pool.hasRefunded(tok, address(bad)));

        uint256 aBefore = alice.balance;
        uint256 bBefore = bob.balance;
        pool.refundFor(tok, alice);
        pool.refundFor(tok, bob);
        assertEq(alice.balance - aBefore, r);
        assertEq(bob.balance - bBefore, r);
        assertEq(pool.getLaunch(tok).dueRefunds, 0);
    }
}
