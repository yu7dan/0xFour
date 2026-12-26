// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {console2} from "forge-std/console2.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

import {OpenFourTypes} from "../src/openfour/libraries/OpenFourTypes.sol";
import {IOpenFourRegistry} from "../src/openfour/interfaces/IOpenFourRegistry.sol";
import {IOpenFourCore} from "../src/openfour/interfaces/IOpenFourCore.sol";
import {IOpenFourErrors} from "../src/openfour/interfaces/IOpenFourErrors.sol";
import {IOpenFourFeeRouter} from "../src/openfour/interfaces/IOpenFourFeeRouter.sol";
import {IOpenFourVault} from "../src/openfour/interfaces/IOpenFourVault.sol";

import {IZeroXFourCustomData} from "../src/interfaces/IZeroXFourCustomData.sol";
import {IPoseidon2, Poseidon2Bytecode} from "../src/libraries/Poseidon2Bytecode.sol";
import {ZeroXFourDomainHash} from "../src/libraries/ZeroXFourDomainHash.sol";
import {ClaimVerifier} from "../src/verifiers/ClaimVerifier.sol";
import {ZeroXFourCustomDataModule} from "../src/ZeroXFourCustomDataModule.sol";
import {ZeroXFourTradeModule} from "../src/ZeroXFourTradeModule.sol";
import {ZeroXFourPresetValidator} from "../src/ZeroXFourPresetValidator.sol";
import {ZeroXFourBindingGuard} from "../src/ZeroXFourBindingGuard.sol";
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
    function createPair(address tokenA, address tokenB) external returns (address pair);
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
///         - Dual-launch real Groth16 E2E: Launch 1 oversubscribed non-graduated + pre-settlement buy/sell lock +
///           open trading + competing-B race; Launch 2 full-sellout atomic PCS V2 graduation + cross-domain rejection
///         - PRO-01..06 Fork failure matrix with exact error assertions and isolated fresh LaunchConfig per test
///         - PRO-08 real Fork FULL 4,096 sequential `join()` tree + independent root verification + `< block.gaslimit / 2`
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
    ZeroXFourBindingGuard private bindingGuard;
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

    function _salt(string memory label) internal view returns (bytes32) {
        if (vm.envOr("USE_FORK_SNAPSHOT", false)) {
            return keccak256(abi.encodePacked("PRO08.", label));
        }
        return keccak256(abi.encodePacked("0xFour.Fork.", label));
    }

    function setUp() public {
        if (vm.envOr("USE_FORK_SNAPSHOT", false)) {
            vm.loadAllocs("../../evidence/gate1/.fork-150650540-state.json");
            string memory addrs = vm.readFile("../../evidence/gate1/.fork-150650540-addrs.json");
            registry = IRegAdmin(vm.parseJsonAddress(addrs, ".registry"));
            feeRouter = IFRAdmin(vm.parseJsonAddress(addrs, ".feeRouter"));
            createDeployer = IDepAdmin(vm.parseJsonAddress(addrs, ".createDeployer"));
            core = ICoreAdm(vm.parseJsonAddress(addrs, ".core"));
            tools = vm.parseJsonAddress(addrs, ".tools");
            wbnb = vm.parseJsonAddress(addrs, ".wbnb");
            poseidon2 = IPoseidon2(vm.parseJsonAddress(addrs, ".poseidon2"));
            verifier = ClaimVerifier(vm.parseJsonAddress(addrs, ".verifier"));
            bindingGuard = ZeroXFourBindingGuard(vm.parseJsonAddress(addrs, ".bindingGuard"));
            pool = ZeroXFourLaunchPool(payable(vm.parseJsonAddress(addrs, ".pool")));
            tradeImpl = ZeroXFourTradeModule(vm.parseJsonAddress(addrs, ".tradeImpl"));
            customImpl = ZeroXFourCustomDataModule(vm.parseJsonAddress(addrs, ".customImpl"));
            validator = ZeroXFourPresetValidator(vm.parseJsonAddress(addrs, ".validator"));
            vm.deal(creator, 10 ether);
            return;
        }
        wbnb = IOpenFourCore(SRC_CORE).wrappedNative();
        registry = IRegAdmin(
            address(new ERC1967Proxy{salt: _salt("Reg")}(_implOf(SRC_REGISTRY), abi.encodeCall(IRegAdmin.initialize, ())))
        );
        feeRouter = IFRAdmin(
            address(
                new ERC1967Proxy{salt: _salt("FR")}(
                    _implOf(SRC_FEE_ROUTER), abi.encodeCall(IFRAdmin.initialize, (address(registry), treasury))
                )
            )
        );
        createDeployer = IDepAdmin(
            address(
                new ERC1967Proxy{salt: _salt("Dep")}(
                    _implOf(SRC_DEPLOYER), abi.encodeCall(IDepAdmin.initialize, (address(registry)))
                )
            )
        );
        core = ICoreAdm(
            address(
                new ERC1967Proxy{salt: _salt("Core")}(
                    _implOf(SRC_CORE),
                    abi.encodeCall(ICoreAdm.initialize, (address(registry), address(feeRouter), wbnb, vm.addr(SIGNER_PK)))
                )
            )
        );
        tools = address(
            new ERC1967Proxy{salt: _salt("Tools")}(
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
        verifier = new ClaimVerifier{salt: _salt("Verifier")}();
        bindingGuard = new ZeroXFourBindingGuard{salt: _salt("Guard")}(
            address(registry), address(core), PRESET_ID, address(poseidon2)
        );
        pool = new ZeroXFourLaunchPool{salt: _salt("Pool")}(
            address(registry),
            address(core),
            PRESET_ID,
            treasury,
            address(poseidon2),
            address(verifier),
            address(bindingGuard)
        );
        tradeImpl = new ZeroXFourTradeModule{salt: _salt("Trade")}();
        customImpl = new ZeroXFourCustomDataModule{salt: _salt("Custom")}();
        validator = new ZeroXFourPresetValidator{salt: _salt("Validator")}(address(pool), wbnb);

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

    function _freshValidCfg() internal view returns (IZeroXFourCustomData.LaunchConfig memory) {
        return IZeroXFourCustomData.LaunchConfig({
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

    /// @dev Independently computes the Depth-12 Poseidon2 Merkle root for `count` sequential leaves `i = 0..count-1`
    ///      (depositor = `address(uint160(0x300000 + i))`, commitment = `i + 1`) from scratch without touching Pool state.
    function _computeIndependentMerkleRoot(uint256 dL, uint8 tier, uint256 count) internal view returns (uint256) {
        uint256[12] memory zeros;
        uint256 z = 0;
        for (uint256 lv = 0; lv < 12; lv++) {
            zeros[lv] = z;
            z = ZeroXFourDomainHash.ticketNode(poseidon2, lv, z, z);
        }
        uint256[12] memory frontier;
        uint256 root = z;
        for (uint256 idx = 0; idx < count; idx++) {
            address dep = address(uint160(0x300000 + idx));
            uint256 cur = ZeroXFourDomainHash.ticketLeaf(poseidon2, dL, dep, tier, idx + 1);
            uint256 pos = idx;
            for (uint256 lv = 0; lv < 12; lv++) {
                if ((pos & 1) == 0) {
                    frontier[lv] = cur;
                    cur = ZeroXFourDomainHash.ticketNode(poseidon2, lv, cur, zeros[lv]);
                } else {
                    cur = ZeroXFourDomainHash.ticketNode(poseidon2, lv, frontier[lv], cur);
                }
                pos >>= 1;
            }
            root = cur;
        }
        return root;
    }

    /// @notice Gate 1 Real Groth16 Dual-Launch Fork E2E (oversubscribed + graduated, real ClaimVerifier, 0 mock verifiers).
    function test_Fork_DualLaunchRealGroth16_OversubscribedAndGraduated() public {
        string memory json = vm.readFile("../circuits/vectors/claim-v1-vectors.json");

        address tok1 = _createWith(LAUNCH1_REQ_ID, LAUNCH1_SALT, 0.5 ether, 0.05 ether, 0.10 ether, 64);
        address tok2 = _createWith(LAUNCH2_REQ_ID, LAUNCH2_SALT, 0.10 ether, 0.10 ether, 0.30 ether, 64);

        console2.log("FORK_POOL:", address(pool));
        console2.log("FORK_TOK1:", tok1);
        console2.log("FORK_TOK2:", tok2);

        assertEq(address(pool), vm.parseJsonAddress(json, ".forkFixtures.launch1.pool"), "fork pool address drift");
        assertEq(tok1, vm.parseJsonAddress(json, ".forkFixtures.launch1.token"), "fork tok1 address drift");
        assertEq(tok2, vm.parseJsonAddress(json, ".forkFixtures.launch2.token"), "fork tok2 address drift");

        // PRO-04: Pre-settlement direct buy, buyByBudget, AND sell MUST revert with exact Trade lock errors!
        vm.prank(trader);
        vm.expectRevert(IOpenFourErrors.CoreErrBudgetNotExecutable.selector);
        core.buyByBudget{value: 0.02 ether}(tok1, 0.02 ether, 1, 0, "");
        vm.prank(trader);
        vm.expectRevert(IOpenFourErrors.CoreErrTradeRejected.selector);
        core.buy{value: 0.05 ether}(tok1, 1000 ether, 0.05 ether, 0, "");
        vm.prank(trader);
        vm.expectRevert(IOpenFourErrors.CoreErrTradeRejected.selector);
        core.sell(tok1, 1000 ether, 0, 0, "");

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

        // Post-end pre-finalize direct buy still locked with exact selector!
        vm.prank(trader);
        vm.expectRevert(IOpenFourErrors.CoreErrBudgetNotExecutable.selector);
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

        uint256 snapRace = vm.snapshotState();
        address b0Alt = address(uint160(pub0Alt[4]));
        assertEq(b0Alt.balance, 0);
        pool.zkClaim(tok1, pA0Alt, pB0Alt, pC0Alt, pub0Alt);
        assertEq(IERC20(tok1).balanceOf(b0Alt), st1.tokenPerTicket);
        vm.expectRevert(ZeroXFourLaunchPool.AlreadySpent.selector);
        pool.zkClaim(tok1, pA0, pB0, pC0, pub0);
        vm.revertToState(snapRace);

        address b0 = address(uint160(pub0[4]));
        assertEq(b0.balance, 0);
        pool.zkClaim(tok1, pA0, pB0, pC0, pub0);
        assertEq(IERC20(tok1).balanceOf(b0), st1.tokenPerTicket);
        vm.expectRevert(ZeroXFourLaunchPool.AlreadySpent.selector);
        pool.zkClaim(tok1, pA0Alt, pB0Alt, pC0Alt, pub0Alt);
        assertEq(IERC20(tok1).balanceOf(b0Alt), 0);

        for (uint256 i = 1; i < 3; i++) {
            (uint256[2] memory pA, uint256[2][2] memory pB, uint256[2] memory pC, uint256[7] memory pub) =
                _parseProof(json, string.concat(".forkFixtures.launch1.claims[", vm.toString(i), "].solidityCalldata"));
            address b = address(uint160(pub[4]));
            assertEq(b.balance, 0);
            pool.zkClaim(tok1, pA, pB, pC, pub);
            assertEq(IERC20(tok1).balanceOf(b), st1.tokenPerTicket);
        }

        // PRO-05 Real Fork Late-Stage Migration Rollback + Retry:
        // Inject failure at `PCS_V2_FACTORY.createPair` (reached ONLY after full sellout & bonding curve execution!)
        // and verify call hit, ZERO partial writes on Pool/Vault/CustomData/balances/liabilities/PCS pair, then retry succeeds!
        {
            ZeroXFourLaunchPool.LaunchState memory pre2 = pool.getLaunch(tok2);
            uint256 poolBalBefore = address(pool).balance;
            uint256 natLiabBefore = pool.totalNativeLiability();
            uint256 tok2BalBefore = IERC20(tok2).balanceOf(address(pool));
            uint256 vaultRemBefore = IOpenFourVault(pre2.vault).remainingForSale();

            vm.mockCallRevert(
                PCS_V2_FACTORY,
                abi.encodeWithSelector(IPcsV2Factory.createPair.selector),
                "PRO-05: late PCS V2 createPair revert"
            );
            vm.expectCall(PCS_V2_FACTORY, abi.encodeWithSelector(IPcsV2Factory.createPair.selector));
            vm.expectRevert(bytes("PRO-05: late PCS V2 createPair revert"));
            pool.finalize(tok2);
            vm.clearMockedCalls();

            // Assert ZERO partial writes across Pool, Vault, CustomData hook, liabilities, balances, and PCS V2 Factory!
            ZeroXFourLaunchPool.LaunchState memory afterFail = pool.getLaunch(tok2);
            assertEq(uint256(afterFail.status), uint256(ZeroXFourLaunchPool.Status.Active), "PRO-05: status mutated");
            assertFalse(pool.isSettling(tok2), "PRO-05: _settling stuck true");
            assertEq(afterFail.netSpent, 0, "PRO-05: partial netSpent");
            assertEq(afterFail.tokensAcquired, 0, "PRO-05: partial tokensAcquired");
            assertEq(afterFail.dueRefunds, 0, "PRO-05: partial dueRefunds");
            assertEq(afterFail.unclaimedTokens, 0, "PRO-05: partial unclaimedTokens");
            assertEq(pool.totalNativeLiability(), natLiabBefore, "PRO-05: native liability drifted");
            assertEq(pool.totalTokenLiability(tok2), 0, "PRO-05: token liability drifted");
            assertEq(address(pool).balance, poolBalBefore, "PRO-05: pool BNB balance drifted");
            assertEq(IERC20(tok2).balanceOf(address(pool)), tok2BalBefore, "PRO-05: pool token balance drifted");
            assertEq(uint256(IOpenFourVault(pre2.vault).phase()), uint256(OpenFourTypes.Phase.Trading), "PRO-05: vault phase drifted");
            assertEq(IOpenFourVault(pre2.vault).totalRaised(), 0, "PRO-05: vault raised drifted");
            assertEq(IOpenFourVault(pre2.vault).remainingForSale(), vaultRemBefore, "PRO-05: vault inventory drifted");
            assertFalse(IZeroXFourCustomData(pre2.customData).batchExecuted(), "PRO-05: afterHook not rolled back");
            assertFalse(IZeroXFourCustomData(pre2.customData).migrated(), "PRO-05: onMigrate not rolled back");
            assertEq(IPcsV2Factory(PCS_V2_FACTORY).getPair(tok2, wbnb), address(0), "PRO-05: partial pair created");
        }

        // Clear fault -> retry finalize Launch 2 (full-sellout atomic native PCS V2 graduation succeeds!)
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

        for (uint256 i = 0; i < 3; i++) {
            pool.refundFor(tok1, deps[i]);
            pool.refundFor(tok2, deps[i]);
        }
        if (st1.dustToken > 0 || st1.dustBnb > 0) pool.collectDust(tok1);
        if (st2.dustToken > 0 || st2.dustBnb > 0) pool.collectDust(tok2);
        assertEq(pool.totalNativeLiability(), 0);
        assertEq(pool.totalTokenLiability(tok1), 0);
        assertEq(pool.totalTokenLiability(tok2), 0);

        // When invoked by `scripts/run-fork-tests.ts`, export the authentic block-150650540 OpenFour state
        // (touching all read-only real BSC Testnet OpenFour implementation bytecodes so `vm.dumpState` includes them)
        // so PRO-08 can execute all 4,096 real sequential `pool.join()` transactions locally without 4,096 WAN lookups.
        if (vm.envOr("DUMP_FORK_STATE", false)) {
            IOpenFourRegistry srcReg = IOpenFourRegistry(SRC_REGISTRY);
            OpenFourTypes.Preset memory sp = srcReg.getPreset(SRC_BONDING_PRESET_ID);
            address[12] memory roImpls = [
                _implOf(SRC_REGISTRY),
                _implOf(SRC_FEE_ROUTER),
                _implOf(SRC_DEPLOYER),
                _implOf(SRC_CORE),
                _implOf(SRC_TOOLS),
                srcReg.getTokenImpl(sp.tokenImplId).implementation,
                srcReg.getModuleImplementation(keccak256("TOKEN_STANDARD")),
                srcReg.getModuleImplementation(keccak256("VAULT_BASIC")),
                srcReg.getModuleImplementation(keccak256("CURVE_BONDING")),
                srcReg.getModuleImplementation(keccak256("MIGRATE_BONDING")),
                wbnb,
                PCS_V2_FACTORY
            ];
            for (uint256 i = 0; i < roImpls.length; i++) {
                vm.etch(roImpls[i], roImpls[i].code);
            }
            vm.dumpState("../../evidence/gate1/.fork-150650540-state.json");
            string memory addrsJson = string.concat(
                "{",
                '"registry":"', vm.toString(address(registry)), '",',
                '"feeRouter":"', vm.toString(address(feeRouter)), '",',
                '"createDeployer":"', vm.toString(address(createDeployer)), '",',
                '"core":"', vm.toString(address(core)), '",',
                '"tools":"', vm.toString(tools), '",',
                '"wbnb":"', vm.toString(wbnb), '",',
                '"poseidon2":"', vm.toString(address(poseidon2)), '",',
                '"verifier":"', vm.toString(address(verifier)), '",',
                '"bindingGuard":"', vm.toString(address(bindingGuard)), '",',
                '"pool":"', vm.toString(address(pool)), '",',
                '"tradeImpl":"', vm.toString(address(tradeImpl)), '",',
                '"customImpl":"', vm.toString(address(customImpl)), '",',
                '"validator":"', vm.toString(address(validator)), '"',
                "}"
            );
            vm.writeFile("../../evidence/gate1/.fork-150650540-addrs.json", addrsJson);
        }
    }

    /// @notice PRO-01, PRO-02, PRO-04, PRO-06 Fork failure matrix with isolated fresh configs and exact revert selectors!
    function test_Fork_PRO01_PRO02_PRO04_PRO06_FailureMatrixAndRegistryDrift() public {
        // 1) Invalid signer signature rejected
        bytes memory argsBadSig = _buildCreateArgs(
            6001, keccak256("s1"), 0.5 ether, _freshValidCfg(), block.timestamp + 1 hours, 0, false, address(0), wbnb
        );
        bytes memory badSig = _signCreate(argsBadSig, creator, BAD_SIGNER_PK);
        vm.prank(creator);
        vm.expectRevert(bytes("SignatureVerifier: invalid signature"));
        core.createToken(argsBadSig, badSig);

        // 2) Expired validTimestamp rejected with exact CoreErrRequestExpired
        bytes memory argsExpired = _buildCreateArgs(
            6002, keccak256("s2"), 0.5 ether, _freshValidCfg(), block.timestamp - 1, 0, false, address(0), wbnb
        );
        bytes memory sigExpired = _signCreate(argsExpired, creator, SIGNER_PK);
        vm.prank(creator);
        vm.expectRevert(IOpenFourErrors.CoreErrRequestExpired.selector);
        core.createToken(argsExpired, sigExpired);

        // 3) Wrong caller (sig for creator, submitted by alice) rejected
        bytes memory argsWrongCaller = _buildCreateArgs(
            6003, keccak256("s3"), 0.5 ether, _freshValidCfg(), block.timestamp + 1 hours, 0, false, address(0), wbnb
        );
        bytes memory sigForCreator = _signCreate(argsWrongCaller, creator, SIGNER_PK);
        vm.prank(alice);
        vm.expectRevert(bytes("SignatureVerifier: invalid signature"));
        core.createToken(argsWrongCaller, sigForCreator);

        // 4) OF-2: Positive presaleQuote rejected by exact Trade lock selector!
        bytes memory argsPresale = _buildCreateArgs(
            6004, keccak256("s4"), 0.5 ether, _freshValidCfg(), block.timestamp + 1 hours, 0.01 ether, false, address(0), wbnb
        );
        bytes memory sigPresale = _signCreate(argsPresale, creator, SIGNER_PK);
        vm.prank(creator);
        vm.expectRevert(IOpenFourErrors.CoreErrTradeRejected.selector);
        core.createToken{value: 0.01 ether}(argsPresale, sigPresale);

        // 5) Wrong quoteAsset rejected by exact validator error
        bytes memory argsBadQuote = _buildCreateArgs(
            6005, keccak256("s5"), 0.5 ether, _freshValidCfg(), block.timestamp + 1 hours, 0, false, address(0), address(0x1234)
        );
        bytes memory sigBadQuote = _signCreate(argsBadQuote, creator, SIGNER_PK);
        vm.prank(creator);
        vm.expectRevert(abi.encodeWithSelector(ZeroXFourPresetValidator.UnsupportedQuoteAsset.selector, address(0x1234)));
        core.createToken(argsBadQuote, sigBadQuote);

        // 6) Isolated single-field schedule upper bounds (> 7 days) & cap upper bound -> exact validator errors!
        IZeroXFourCustomData.LaunchConfig memory overDelay = _freshValidCfg();
        overDelay.startDelay = 7 days + 1;
        bytes memory argsDelay = _buildCreateArgs(
            6006, keccak256("s6"), 0.5 ether, overDelay, block.timestamp + 1 hours, 0, false, address(0), wbnb
        );
        bytes memory sigDelay = _signCreate(argsDelay, creator, SIGNER_PK);
        vm.prank(creator);
        vm.expectRevert(abi.encodeWithSelector(ZeroXFourPresetValidator.InvalidSchedule.selector, uint64(300), uint64(3600)));
        core.createToken(argsDelay, sigDelay);

        IZeroXFourCustomData.LaunchConfig memory overWin = _freshValidCfg();
        overWin.windowSeconds = 7 days + 1;
        bytes memory argsWin = _buildCreateArgs(
            6007, keccak256("s7"), 0.5 ether, overWin, block.timestamp + 1 hours, 0, false, address(0), wbnb
        );
        bytes memory sigWin = _signCreate(argsWin, creator, SIGNER_PK);
        vm.prank(creator);
        vm.expectRevert(
            abi.encodeWithSelector(ZeroXFourPresetValidator.InvalidSchedule.selector, uint64(7 days + 1), uint64(3600))
        );
        core.createToken(argsWin, sigWin);

        IZeroXFourCustomData.LaunchConfig memory overGrace = _freshValidCfg();
        overGrace.graceSeconds = 7 days + 1;
        bytes memory argsGrace = _buildCreateArgs(
            6008, keccak256("s8"), 0.5 ether, overGrace, block.timestamp + 1 hours, 0, false, address(0), wbnb
        );
        bytes memory sigGrace = _signCreate(argsGrace, creator, SIGNER_PK);
        vm.prank(creator);
        vm.expectRevert(
            abi.encodeWithSelector(ZeroXFourPresetValidator.InvalidSchedule.selector, uint64(300), uint64(7 days + 1))
        );
        core.createToken(argsGrace, sigGrace);

        IZeroXFourCustomData.LaunchConfig memory overCap = _freshValidCfg();
        overCap.capWei = uint256(64) * 0.05 ether + 1;
        bytes memory argsCap = _buildCreateArgs(
            6009, keccak256("s9"), 0.5 ether, overCap, block.timestamp + 1 hours, 0, false, address(0), wbnb
        );
        bytes memory sigCap = _signCreate(argsCap, creator, SIGNER_PK);
        vm.prank(creator);
        vm.expectRevert(
            abi.encodeWithSelector(
                ZeroXFourPresetValidator.InvalidCap.selector,
                uint256(64) * 0.05 ether + 1,
                0.05 ether,
                uint256(64) * 0.05 ether
            )
        );
        core.createToken(argsCap, sigCap);

        // 7) Valid launch created -> duplicate requestId rejected with exact CoreErrRequestAlreadyUsed!
        address tokCancel = _createWith(6010, keccak256("cancel"), 0.5 ether, 0.05 ether, 0.10 ether, 64);
        bytes memory dupArgs = _buildCreateArgs(
            6010, keccak256("dup"), 0.5 ether, _freshValidCfg(), block.timestamp + 1 hours, 0, false, address(0), wbnb
        );
        bytes memory dupSig = _signCreate(dupArgs, creator, SIGNER_PK);
        vm.prank(creator);
        vm.expectRevert(IOpenFourErrors.CoreErrRequestAlreadyUsed.selector);
        core.createToken(dupArgs, dupSig);

        // Create second launch to test PRO-02 createEnabled=false & post-bind Registry drift!
        address tokDrift = _createWith(6011, keccak256("drift"), 0.5 ether, 0.05 ether, 0.10 ether, 64);

        // Turn createEnabled=false: new createToken MUST revert CoreErrPresetCreateDisabled, while tokDrift still binds & joins!
        OpenFourTypes.Preset memory disabledCreate = presetCfg;
        disabledCreate.createEnabled = false;
        registry.upsertPreset(disabledCreate);

        bytes memory blockedNew = _buildCreateArgs(
            6012, keccak256("new"), 0.5 ether, _freshValidCfg(), block.timestamp + 1 hours, 0, false, address(0), wbnb
        );
        bytes memory blockedSig = _signCreate(blockedNew, creator, SIGNER_PK);
        vm.prank(creator);
        vm.expectRevert(IOpenFourErrors.CoreErrPresetCreateDisabled.selector);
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

        // Post-bind Registry preset slot drift blocks join & finalize (at N>=3), while cancelExpired + refundFor STILL SUCCEED!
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
        vm.expectRevert(abi.encodeWithSelector(ZeroXFourBindingGuard.UntrustedToken.selector, "registry preset drifted"));
        pool.join{value: 0.05 ether}(tokDrift, 222);

        vm.warp(stDrift.endTime);
        vm.expectRevert(abi.encodeWithSelector(ZeroXFourBindingGuard.UntrustedToken.selector, "registry preset drifted"));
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
        vm.prank(trader);
        vm.expectRevert(IOpenFourErrors.CoreErrBudgetNotExecutable.selector);
        core.buyByBudget{value: 0.01 ether}(tokCancel, 0.01 ether, 1, 0, "");
        uint256 a2 = alice.balance;
        uint256 b2 = bob.balance;
        pool.refundFor(tokCancel, alice);
        pool.refundFor(tokCancel, bob);
        assertEq(alice.balance - a2, 0.05 ether);
        assertEq(bob.balance - b2, 0.05 ether);
    }

    /// @notice PRO-08 Real OpenFour Fork FULL 4,096 sequential `join()` tree (ZERO `vm.store`!), independent
    ///         4,096-leaf Merkle root verification, 4,097th `LaunchFull`, real OpenFour `Core.buyByBudget`
    ///         `finalize` gas `< block.gaslimit / 2`, and O(1) `refundFor`!
    function test_Fork_PRO08_Full4096LeavesAndRealFinalizeGasUnder50Pct() public {
        address tok = _createWith(7001, keccak256("full4096"), 0.5 ether, 0.01 ether, 0.20 ether, 4096);
        uint256 lastJoinGas = 0;

        for (uint256 i = 0; i < 4096; i++) {
            address u = address(uint160(0x300000 + i));
            vm.deal(u, 0.01 ether);
            vm.prank(u);
            if (i == 4095) {
                uint256 g0 = gasleft();
                pool.join{value: 0.01 ether}(tok, i + 1);
                lastJoinGas = g0 - gasleft();
            } else {
                pool.join{value: 0.01 ether}(tok, i + 1);
            }
        }

        ZeroXFourLaunchPool.LaunchState memory pre = pool.getLaunch(tok);
        assertEq(pre.participantCount, 4096);
        assertEq(pre.totalDeposited, 40.96 ether);

        // Independently recompute the exact 4,096-leaf Poseidon2 Merkle root from scratch & assert bit-for-bit equality!
        uint256 expectedRoot = _computeIndependentMerkleRoot(pre.domainLaunch, pre.tier, 4096);
        assertEq(pre.currentRoot, expectedRoot, "PRO-08: real 4096-leaf fork root != independent root");

        // 4,097th MUST revert LaunchFull!
        vm.prank(creator);
        vm.expectRevert(ZeroXFourLaunchPool.LaunchFull.selector);
        pool.join{value: 0.01 ether}(tok, 4097);

        vm.warp(block.timestamp + 301);
        uint256 gasBefore = gasleft();
        pool.finalize(tok);
        uint256 finalizeGas = gasBefore - gasleft();
        uint256 blockGasLimit = vm.envOr("FORK_BLOCK_GAS_LIMIT", block.gaslimit);
        assertGt(blockGasLimit, 0, "block.gaslimit must be > 0");
        console2.log("PRO-08 REAL FORK block.gaslimit:", blockGasLimit);
        console2.log("PRO-08 REAL FORK last join gas (index 4095):", lastJoinGas);
        console2.log("PRO-08 REAL FORK finalize gas at N=4096:", finalizeGas);
        assertLt(finalizeGas, blockGasLimit / 2, "PRO-08: real fork finalize gas >= 50% of fixed block.gaslimit");
        assertLt(finalizeGas, 15_000_000, "PRO-08: real fork finalize gas >= 50% of 30M baseline");

        ZeroXFourLaunchPool.LaunchState memory st = pool.getLaunch(tok);
        assertEq(st.finalRoot, expectedRoot, "PRO-08: settled finalRoot != independent 4096-leaf root");
        assertEq(st.totalDeposited, st.netSpent + st.paidRefunds + st.dueRefunds + st.dustBnb, "PRO-08: D conservation");
        assertEq(st.tokensAcquired, st.claimedTokens + st.unclaimedTokens + st.dustToken, "PRO-08: T conservation");

        address lastDepositor = address(uint160(0x300000 + 4095));
        uint256 refBefore = gasleft();
        pool.refundFor(tok, lastDepositor);
        uint256 refundGas = refBefore - gasleft();
        console2.log("PRO-08 REAL FORK single refundFor gas at N=4096:", refundGas);
        assertLt(refundGas, 200_000, "PRO-08: refundFor not O(1)");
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

        // Double failure: native BNB rejected AND real WBNB transfer reverts -> exact revert payload, atomic rollback!
        vm.mockCallRevert(wbnb, abi.encodeWithSelector(IERC20.transfer.selector, address(bad), r), "mock wbnb fail");
        vm.expectRevert(bytes("mock wbnb fail"));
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
