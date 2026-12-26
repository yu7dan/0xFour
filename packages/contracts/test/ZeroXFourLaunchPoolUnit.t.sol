// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, console2} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";

import {OpenFourTypes} from "../src/openfour/libraries/OpenFourTypes.sol";
import {IOpenFourRegistry} from "../src/openfour/interfaces/IOpenFourRegistry.sol";
import {IOpenFourToken} from "../src/openfour/interfaces/IOpenFourToken.sol";
import {IOpenFourVault} from "../src/openfour/interfaces/IOpenFourVault.sol";
import {IWrappedNative} from "../src/openfour/interfaces/IWrappedNative.sol";
import {IZeroXFourCustomData} from "../src/interfaces/IZeroXFourCustomData.sol";
import {IClaimVerifier} from "../src/interfaces/IClaimVerifier.sol";
import {IPoseidon2, Poseidon2Bytecode} from "../src/libraries/Poseidon2Bytecode.sol";
import {ZeroXFourDomainHash} from "../src/libraries/ZeroXFourDomainHash.sol";
import {ClaimVerifier} from "../src/verifiers/ClaimVerifier.sol";
import {ZeroXFourCustomDataModule} from "../src/ZeroXFourCustomDataModule.sol";
import {ZeroXFourTradeModule} from "../src/ZeroXFourTradeModule.sol";
import {ZeroXFourPresetValidator} from "../src/ZeroXFourPresetValidator.sol";
import {ZeroXFourBindingGuard} from "../src/ZeroXFourBindingGuard.sol";
import {ZeroXFourLaunchPool} from "../src/ZeroXFourLaunchPool.sol";

contract MockWBNB is ERC20, IWrappedNative {
    bool public failTransfers;

    constructor() ERC20("Wrapped BNB", "WBNB") {}

    function deposit() external payable override {
        _mint(msg.sender, msg.value);
    }

    function withdraw(uint256 amount) external override {
        _burn(msg.sender, amount);
        (bool ok,) = payable(msg.sender).call{value: amount}("");
        require(ok, "WBNB withdraw failed");
    }

    function setFailTransfers(bool fail_) external {
        failTransfers = fail_;
    }

    function transfer(address to, uint256 value) public override returns (bool) {
        if (failTransfers) revert("WBNB transfer failed");
        return super.transfer(to, value);
    }
}

contract MockDescriptorImpl {
    string private _tag;

    constructor(string memory tag_) {
        _tag = tag_;
    }

    function descriptor() external view returns (bytes8 tagId, string memory tag, string memory version) {
        return (bytes8(keccak256(bytes(_tag))), _tag, "1.0.0");
    }
}

contract MockVault {
    address public tokenAddress;
    address public fourCore;
    address public quoteAsset;
    OpenFourTypes.Phase public phase = OpenFourTypes.Phase.Trading;
    uint256 public totalRaised;
    uint256 public remainingForSale;

    constructor(address token_, address core_, address quote_, uint256 saleAmount_) {
        tokenAddress = token_;
        fourCore = core_;
        quoteAsset = quote_;
        remainingForSale = saleAmount_;
    }

    function descriptor() external pure returns (bytes8 tagId, string memory tag, string memory version) {
        tag = "module.vault.basic";
        return (bytes8(keccak256(bytes(tag))), tag, "1.0.0");
    }

    function setState(OpenFourTypes.Phase ph, uint256 raised, uint256 rem) external {
        phase = ph;
        totalRaised = raised;
        remainingForSale = rem;
    }
}

contract MockToken is ERC20 {
    uint256 public requestId;
    address public vault;
    address public tokenModule;
    address public curveModule;
    address public tradeModule;
    address public migrateModule;
    address public customData;
    mapping(address => bool) public failTransferTo;

    constructor(string memory name_, string memory symbol_, uint256 reqId_) ERC20(name_, symbol_) {
        requestId = reqId_;
    }

    function setFailTransferTo(address to, bool fail_) external {
        failTransferTo[to] = fail_;
    }

    function transfer(address to, uint256 value) public override returns (bool) {
        if (failTransferTo[to]) revert("MockToken transfer failed");
        return super.transfer(to, value);
    }

    function wire(
        address vault_,
        address tokenMod_,
        address curveMod_,
        address tradeMod_,
        address migrateMod_,
        address customData_,
        uint256 supply_
    ) external {
        vault = vault_;
        tokenModule = tokenMod_;
        curveModule = curveMod_;
        tradeModule = tradeMod_;
        migrateModule = migrateMod_;
        customData = customData_;
        _mint(vault_, supply_);
    }

    function mintTo(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function descriptor() external pure returns (bytes8 tagId, string memory tag, string memory version) {
        tag = "token.standard";
        return (bytes8(keccak256(bytes(tag))), tag, "1.0.0");
    }
}

contract MockRegistry {
    mapping(uint256 => OpenFourTypes.Preset) private _presets;
    mapping(bytes32 => IOpenFourRegistry.TokenImplRecord) private _tokenImpls;
    mapping(bytes32 => IOpenFourRegistry.ModuleRecord) private _modules;
    mapping(bytes32 => address) private _moduleImpls;

    function setTokenImpl(bytes32 id, address impl, string calldata ver) external {
        _tokenImpls[id] = IOpenFourRegistry.TokenImplRecord(impl, ver);
    }

    function setModule(bytes32 id, address impl, IOpenFourRegistry.ModuleKind kind, string calldata ver, bool active)
        external
    {
        _moduleImpls[id] = impl;
        _modules[id] = IOpenFourRegistry.ModuleRecord({
            beacon: impl,
            kind: kind,
            metadata: OpenFourTypes.ModuleMetadata(id, ver, "", "", address(this), 0),
            active: active
        });
    }

    function setPreset(OpenFourTypes.Preset calldata p) external {
        _presets[p.id] = p;
    }

    function getPreset(uint256 id) external view returns (OpenFourTypes.Preset memory) {
        return _presets[id];
    }

    function isPresetActive(uint256 id) external view returns (bool) {
        return _presets[id].active;
    }

    function getTokenImpl(bytes32 id) external view returns (IOpenFourRegistry.TokenImplRecord memory) {
        return _tokenImpls[id];
    }

    function getModule(bytes32 id) external view returns (IOpenFourRegistry.ModuleRecord memory) {
        return _modules[id];
    }

    function getModuleImplementation(bytes32 id) external view returns (address) {
        return _moduleImpls[id];
    }
}

contract MockCore {
    address public wrappedNative;
    uint16 public mockFeeBps = 100; // 1%
    uint256 public mockTokensPerEth = 10_000 ether;
    uint256 public mockRefundChangeWei;
    bool public revertNextBuy;
    bool public revertLateMigration;

    struct RT {
        uint256 presetId;
        address token;
        uint256 maxSupply;
        uint256 saleAmount;
        address quoteAsset;
        address vault;
        address curveModule;
        address tradeModule;
        address migrateModule;
        address tokenModule;
        address customData;
        bool exists;
        bool paused;
        bool antiSniper;
    }

    mapping(address => RT) private _rts;

    constructor(address wbnb_) {
        wrappedNative = wbnb_;
    }

    function registerToken(RT calldata rt) external {
        _rts[rt.token] = rt;
    }

    function setPaused(address token, bool paused) external {
        _rts[token].paused = paused;
    }

    function setPricing(uint16 feeBps_, uint256 tokensPerEth_, uint256 changeWei_, bool revertBuy_) external {
        mockFeeBps = feeBps_;
        mockTokensPerEth = tokensPerEth_;
        mockRefundChangeWei = changeWei_;
        revertNextBuy = revertBuy_;
        revertLateMigration = false;
    }

    function setRevertLateMigration(bool enable_) external {
        revertLateMigration = enable_;
    }

    function tokens(address token_)
        external
        view
        returns (
            uint32,
            address,
            uint256,
            address,
            string memory,
            string memory,
            uint256,
            uint256,
            uint256,
            address,
            address,
            address,
            address,
            address,
            address,
            address,
            uint256,
            bool,
            bool,
            bool
        )
    {
        RT storage r = _rts[token_];
        return (
            1,
            address(this),
            r.presetId,
            r.token,
            "Mock",
            "MCK",
            r.maxSupply,
            r.saleAmount,
            0.5 ether,
            r.quoteAsset,
            r.vault,
            r.curveModule,
            r.tradeModule,
            r.migrateModule,
            r.tokenModule,
            r.customData,
            block.number,
            r.exists,
            r.paused,
            r.antiSniper
        );
    }

    function buyByBudget(address token, uint256 maxPayAmount, uint256 minAmountOut, uint256, bytes calldata)
        external
        payable
    {
        if (revertNextBuy) revert("MockCore: forced revert");
        require(msg.value == maxPayAmount, "MockCore: value != budget");
        RT storage r = _rts[token];
        uint256 change = mockRefundChangeWei < maxPayAmount ? mockRefundChangeWei : 0;
        uint256 spent = maxPayAmount - change;
        uint256 curveQuote = (spent * 10_000) / (10_000 + uint256(mockFeeBps));
        uint256 outTokens = (curveQuote * mockTokensPerEth) / 1 ether;
        // Include slight odd offset when outTokens > 3 so non-zero dust is exercised!
        if (outTokens > 10) outTokens += 1;
        require(outTokens >= minAmountOut, "MockCore: slippage");

        MockToken(token).mintTo(msg.sender, outTokens);
        ZeroXFourCustomDataModule(r.customData).afterHook(
            OpenFourTypes.TradeHookContext({
                token: token,
                trader: msg.sender,
                requestedAmount: outTokens,
                executedAmount: outTokens,
                isBuy: true,
                timestamp: block.timestamp,
                blockNumber: block.number,
                curveQuote: curveQuote,
                traderQuote: spent,
                proof: ""
            })
        );
        if (change > 0) {
            (bool ok,) = payable(msg.sender).call{value: change}("");
            require(ok, "MockCore: change failed");
        }
        if (revertLateMigration) {
            // Simulates late migration failure AFTER token mint, afterHook, and change payout!
            revert("MockCore: late migration rollback");
        }
    }
}

contract RejectBnbParticipant {
    ZeroXFourLaunchPool public pool;
    bool public attemptReenter;
    address public reenterToken;

    constructor(ZeroXFourLaunchPool pool_) {
        pool = pool_;
    }

    function doJoin(address token, uint256 commitment) external payable {
        pool.join{value: msg.value}(token, commitment);
    }

    function setReenter(address token, bool on) external {
        reenterToken = token;
        attemptReenter = on;
    }

    receive() external payable {
        if (attemptReenter) {
            // Try re-entering refundFor before reverting.
            try pool.refundFor(reenterToken, address(this)) {} catch {}
        }
        revert("no native BNB accepted");
    }
}

contract MockAlwaysPassVerifier is IClaimVerifier {
    function verifyProof(uint256[2] calldata, uint256[2][2] calldata, uint256[2] calldata, uint256[7] calldata)
        external
        pure
        override
        returns (bool)
    {
        return true;
    }
}

/// @dev Fast deterministic 2-to-1 field hash used ONLY inside `test_PRO07` (20,000+ stateful actions across 1,000 seeds)
///      so conservation fuzzing executes the full 12-level Merkle tree + accounting in seconds; real `Poseidon2Bytecode`
///      and real `ClaimVerifier` are verified in `ZK-01..03`, `PRO-08`, and all Fork tests.
contract MockFastPoseidon2 is IPoseidon2 {
    function poseidon(uint256[2] calldata input) external pure override returns (uint256) {
        return uint256(keccak256(abi.encode(input[0], input[1]))) % ZeroXFourDomainHash.BN254_FR;
    }
}

/// @title ZeroXFourLaunchPoolUnitTest
/// @notice Gate 1 unit, ZK vector/mutation, boundary, 4096-leaf gas, WBNB fallback, and 1000-seed conservation tests.
contract ZeroXFourLaunchPoolUnitTest is Test {
    uint256 private constant PRESET_ID = 9004001;
    address private treasury = address(0x70E45001);

    MockWBNB private wbnb;
    MockRegistry private registry;
    MockCore private core;
    IPoseidon2 private poseidon2;
    ClaimVerifier private verifier;
    ZeroXFourBindingGuard private bindingGuard;
    ZeroXFourLaunchPool private pool;
    ZeroXFourTradeModule private tradeImpl;
    ZeroXFourCustomDataModule private customImpl;
    ZeroXFourPresetValidator private validator;
    MockDescriptorImpl private tokModImpl;
    MockDescriptorImpl private vaultImpl;
    MockDescriptorImpl private curveImpl;
    MockDescriptorImpl private migImpl;
    MockToken private tokImpl;

    bytes32 private constant ID_TOK_IMPL = keccak256("TOK_IMPL");
    bytes32 private constant ID_TOK = keccak256("TOK");
    bytes32 private constant ID_VAULT = keccak256("VAULT");
    bytes32 private constant ID_CURVE = keccak256("CURVE");
    bytes32 private constant ID_TRADE = keccak256("TRADE");
    bytes32 private constant ID_MIG = keccak256("MIG");
    bytes32 private constant ID_CUSTOM = keccak256("CUSTOM");

    function setUp() public {
        wbnb = new MockWBNB();
        registry = new MockRegistry();
        core = new MockCore(address(wbnb));
        poseidon2 = IPoseidon2(Poseidon2Bytecode.deploy());
        verifier = new ClaimVerifier();
        bindingGuard = new ZeroXFourBindingGuard(address(registry), address(core), PRESET_ID, address(poseidon2));
        pool = new ZeroXFourLaunchPool(
            address(registry),
            address(core),
            PRESET_ID,
            treasury,
            address(poseidon2),
            address(verifier),
            address(bindingGuard)
        );
        tradeImpl = new ZeroXFourTradeModule();
        customImpl = new ZeroXFourCustomDataModule();
        validator = new ZeroXFourPresetValidator(address(pool), address(wbnb));

        tokImpl = new MockToken("Impl", "IMP", 0);
        tokModImpl = new MockDescriptorImpl("module.token.standard");
        vaultImpl = new MockDescriptorImpl("module.vault.basic");
        curveImpl = new MockDescriptorImpl("module.curve.bonding");
        migImpl = new MockDescriptorImpl("module.migrate.bonding");

        registry.setTokenImpl(ID_TOK_IMPL, address(tokImpl), "1.0.0");
        registry.setModule(ID_TOK, address(tokModImpl), IOpenFourRegistry.ModuleKind.Token, "1.0.0", true);
        registry.setModule(ID_VAULT, address(vaultImpl), IOpenFourRegistry.ModuleKind.Vault, "1.0.0", true);
        registry.setModule(ID_CURVE, address(curveImpl), IOpenFourRegistry.ModuleKind.Curve, "1.0.0", true);
        registry.setModule(ID_TRADE, address(tradeImpl), IOpenFourRegistry.ModuleKind.Trade, "1.0.0", true);
        registry.setModule(ID_MIG, address(migImpl), IOpenFourRegistry.ModuleKind.Migrate, "1.0.0", true);
        registry.setModule(ID_CUSTOM, address(customImpl), IOpenFourRegistry.ModuleKind.CustomData, "1.0.0", true);

        registry.setPreset(
            OpenFourTypes.Preset({
                id: PRESET_ID,
                name: "0xFour",
                description: "0xFour v1",
                version: "1.0.0",
                active: true,
                createEnabled: true,
                validator: address(validator),
                tokenModuleId: ID_TOK,
                vaultModuleId: ID_VAULT,
                curveModuleId: ID_CURVE,
                tradeModuleId: ID_TRADE,
                migrateModuleId: ID_MIG,
                tokenImplId: ID_TOK_IMPL,
                customDataId: ID_CUSTOM,
                author: address(this)
            })
        );
    }

    function _deployLaunch(
        uint256 reqId,
        uint256 denomination,
        uint256 capWei,
        uint16 maxParticipants,
        uint64 startDelay,
        uint64 windowSeconds,
        uint64 graceSeconds,
        uint256 maxPriceWeiPerToken,
        uint16 maxFeeBps
    ) internal returns (MockToken tok, MockVault vault, ZeroXFourCustomDataModule cd) {
        return _deployLaunchForPool(
            pool,
            reqId,
            denomination,
            capWei,
            maxParticipants,
            startDelay,
            windowSeconds,
            graceSeconds,
            maxPriceWeiPerToken,
            maxFeeBps
        );
    }

    function _deployLaunchForPool(
        ZeroXFourLaunchPool targetPool,
        uint256 reqId,
        uint256 denomination,
        uint256 capWei,
        uint16 maxParticipants,
        uint64 startDelay,
        uint64 windowSeconds,
        uint64 graceSeconds,
        uint256 maxPriceWeiPerToken,
        uint16 maxFeeBps
    ) internal returns (MockToken tok, MockVault vault, ZeroXFourCustomDataModule cd) {
        tok = new MockToken("TestToken", "TST", reqId);
        uint256 saleAmt = 8_000_000 ether;
        vault = new MockVault(address(tok), address(core), address(wbnb), saleAmt);

        IZeroXFourCustomData.LaunchConfig memory cfg = IZeroXFourCustomData.LaunchConfig({
            pool: address(targetPool),
            denomination: denomination,
            capWei: capWei,
            maxParticipants: maxParticipants,
            startDelay: startDelay,
            windowSeconds: windowSeconds,
            graceSeconds: graceSeconds,
            maxPriceWeiPerToken: maxPriceWeiPerToken,
            maxFeeBps: maxFeeBps
        });
        cd = ZeroXFourCustomDataModule(
            address(
                new ERC1967Proxy(
                    address(customImpl),
                    abi.encodeCall(ZeroXFourCustomDataModule.init, (address(tok), address(core), abi.encode(cfg), "1.0.0"))
                )
            )
        );
        address tradeMod = address(
            new ERC1967Proxy(
                address(tradeImpl),
                abi.encodeCall(ZeroXFourTradeModule.init, (address(tok), address(core), "", "1.0.0"))
            )
        );
        tok.wire(address(vault), address(tokModImpl), address(curveImpl), tradeMod, address(migImpl), address(cd), 10_000_000 ether);

        core.registerToken(
            MockCore.RT({
                presetId: PRESET_ID,
                token: address(tok),
                maxSupply: 10_000_000 ether,
                saleAmount: saleAmt,
                quoteAsset: address(wbnb),
                vault: address(vault),
                curveModule: address(curveImpl),
                tradeModule: tradeMod,
                migrateModule: address(migImpl),
                tokenModule: address(tokModImpl),
                customData: address(cd),
                exists: true,
                paused: false,
                antiSniper: false
            })
        );
    }

    /// @notice ZK-01 & ZK-02: Verify on-chain Poseidon, Merkle roots, domain tags, and REAL Groth16 ClaimVerifier
    ///         match locked `packages/circuits/vectors/claim-v1-vectors.json` bit-for-bit, plus 7/7 signal mutations.
    function test_ZK01_ZK02_LockedVectorsAndOnChainGroth16Verifier() public view {
        string memory json = vm.readFile("../circuits/vectors/claim-v1-vectors.json");

        uint256 expEmptyRoot = vm.parseJsonUint(json, ".emptyRoot");
        assertEq(pool.emptyRoot(), expEmptyRoot, "ZK-01: on-chain emptyRoot != vector emptyRoot");

        uint256 vecChainId = vm.parseJsonUint(json, ".fixtures.index2.chainId");
        address vecPool = vm.parseJsonAddress(json, ".fixtures.index2.pool");
        address vecToken = vm.parseJsonAddress(json, ".fixtures.index2.token");
        uint256 vecLaunchId = vm.parseJsonUint(json, ".fixtures.index2.launchId");
        uint256 expDL = vm.parseJsonUint(json, ".fixtures.index2.D_L");

        uint256 gotDL = ZeroXFourDomainHash.domainLaunch(poseidon2, vecChainId, vecPool, vecToken, vecLaunchId);
        assertEq(gotDL, expDL, "ZK-01: on-chain D_L != vector D_L");

        // Verify commitments -> leaves -> roots match for i = 0..2
        uint256[3] memory vecCommitments = [
            vm.parseJsonUint(json, ".fixtures.index2.commitments[0]"),
            vm.parseJsonUint(json, ".fixtures.index2.commitments[1]"),
            vm.parseJsonUint(json, ".fixtures.index2.commitments[2]")
        ];
        uint256[3] memory vecLeaves = [
            vm.parseJsonUint(json, ".fixtures.index2.leaves[0]"),
            vm.parseJsonUint(json, ".fixtures.index2.leaves[1]"),
            vm.parseJsonUint(json, ".fixtures.index2.leaves[2]")
        ];
        for (uint256 i = 0; i < 3; i++) {
            uint256 gotLeaf = ZeroXFourDomainHash.ticketLeaf(poseidon2, expDL, address(uint160(100 + i)), 1, vecCommitments[i]);
            assertEq(gotLeaf, vecLeaves[i], "ZK-01: on-chain leaf != vector leaf");
        }

        // Verify real Groth16 proof from vectors on-chain via ClaimVerifier!
        uint256[2] memory pA = [
            vm.parseJsonUint(json, ".fixtures.index2.solidityCalldata.pA[0]"),
            vm.parseJsonUint(json, ".fixtures.index2.solidityCalldata.pA[1]")
        ];
        uint256[2][2] memory pB = [
            [
                vm.parseJsonUint(json, ".fixtures.index2.solidityCalldata.pB[0][0]"),
                vm.parseJsonUint(json, ".fixtures.index2.solidityCalldata.pB[0][1]")
            ],
            [
                vm.parseJsonUint(json, ".fixtures.index2.solidityCalldata.pB[1][0]"),
                vm.parseJsonUint(json, ".fixtures.index2.solidityCalldata.pB[1][1]")
            ]
        ];
        uint256[2] memory pC = [
            vm.parseJsonUint(json, ".fixtures.index2.solidityCalldata.pC[0]"),
            vm.parseJsonUint(json, ".fixtures.index2.solidityCalldata.pC[1]")
        ];
        uint256[7] memory pubSignals;
        for (uint256 i = 0; i < 7; i++) {
            pubSignals[i] = vm.parseJsonUint(json, string.concat(".fixtures.index2.solidityCalldata.pubSignals[", vm.toString(i), "]"));
        }

        assertTrue(verifier.verifyProof(pA, pB, pC, pubSignals), "ZK-01: real proof failed on-chain verifier");

        // Verify payoutBind matches on-chain formula.
        uint256 gotBind = ZeroXFourDomainHash.payoutBind(
            poseidon2, expDL, pubSignals[2], uint8(pubSignals[3]), address(uint160(pubSignals[4])), pubSignals[5]
        );
        assertEq(gotBind, pubSignals[6], "ZK-01: on-chain bind != vector bind");

        // ZK-02: Mutate ALL 7/7 public signals individually (+1 mod Fr, isolated per index) -> 7/7 MUST return false on-chain!
        for (uint256 i = 0; i < 7; i++) {
            uint256[7] memory mutated = _clone7(pubSignals);
            mutated[i] = addmod(mutated[i], 1, ZeroXFourDomainHash.BN254_FR);
            assertFalse(verifier.verifyProof(pA, pB, pC, mutated), "ZK-02: mutated signal unexpectedly verified");
        }
    }

    function _clone7(uint256[7] memory src) internal pure returns (uint256[7] memory dst) {
        for (uint256 i = 0; i < 7; i++) {
            dst[i] = src[i];
        }
    }

    /// @notice ZK-02 & ZK-03: End-to-end `join` -> `finalize` -> `zkClaim` with real Groth16 proof on-chain
    ///         (etching pool/token at vector addresses & chainId=97 so the exact frozen Groth16 proof executes through LaunchPool!),
    ///         plus replay, front-run relay, historical root rejection, and invalid signal rejection.
    function test_ZK02_ZK03_EndToEndRealGroth16ZkClaimAndReplay() public {
        string memory json = vm.readFile("../circuits/vectors/claim-v1-vectors.json");
        vm.chainId(97);

        address vecPool = vm.parseJsonAddress(json, ".fixtures.index2.pool");
        address vecToken = vm.parseJsonAddress(json, ".fixtures.index2.token");
        uint256 vecLaunchId = vm.parseJsonUint(json, ".fixtures.index2.launchId");

        // Deploy LaunchPool at exact vector pool address (via vm.deployCodeTo) & MockToken at exact vector token address!
        deployCodeTo(
            "ZeroXFourLaunchPool.sol:ZeroXFourLaunchPool",
            abi.encode(
                address(registry),
                address(core),
                PRESET_ID,
                treasury,
                address(poseidon2),
                address(verifier),
                address(bindingGuard)
            ),
            vecPool
        );
        ZeroXFourLaunchPool vPool = ZeroXFourLaunchPool(payable(vecPool));
        ZeroXFourPresetValidator vVal = new ZeroXFourPresetValidator(vecPool, address(wbnb));
        registry.setPreset(
            OpenFourTypes.Preset({
                id: PRESET_ID,
                name: "0xFour",
                description: "0xFour v1",
                version: "1.0.0",
                active: true,
                createEnabled: true,
                validator: address(vVal),
                tokenModuleId: ID_TOK,
                vaultModuleId: ID_VAULT,
                curveModuleId: ID_CURVE,
                tradeModuleId: ID_TRADE,
                migrateModuleId: ID_MIG,
                tokenImplId: ID_TOK_IMPL,
                customDataId: ID_CUSTOM,
                author: address(this)
            })
        );

        deployCodeTo("ZeroXFourLaunchPoolUnit.t.sol:MockToken", abi.encode("VecTok", "VTK", vecLaunchId), vecToken);
        MockToken vTok = MockToken(vecToken);
        uint256 saleAmt = 8_000_000 ether;
        MockVault vVault = new MockVault(vecToken, address(core), address(wbnb), saleAmt);
        IZeroXFourCustomData.LaunchConfig memory cfg = IZeroXFourCustomData.LaunchConfig({
            pool: vecPool,
            denomination: 0.05 ether, // tier 1
            capWei: 0.10 ether,
            maxParticipants: 64,
            startDelay: 0,
            windowSeconds: 300,
            graceSeconds: 3600,
            maxPriceWeiPerToken: 1e16,
            maxFeeBps: 500
        });
        ZeroXFourCustomDataModule vCd = ZeroXFourCustomDataModule(
            address(
                new ERC1967Proxy(
                    address(customImpl),
                    abi.encodeCall(ZeroXFourCustomDataModule.init, (vecToken, address(core), abi.encode(cfg), "1.0.0"))
                )
            )
        );
        address vTrade = address(
            new ERC1967Proxy(
                address(tradeImpl),
                abi.encodeCall(ZeroXFourTradeModule.init, (vecToken, address(core), "", "1.0.0"))
            )
        );
        vTok.wire(address(vVault), address(tokModImpl), address(curveImpl), vTrade, address(migImpl), address(vCd), 10_000_000 ether);
        core.registerToken(
            MockCore.RT({
                presetId: PRESET_ID,
                token: vecToken,
                maxSupply: 10_000_000 ether,
                saleAmount: saleAmt,
                quoteAsset: address(wbnb),
                vault: address(vVault),
                curveModule: address(curveImpl),
                tradeModule: vTrade,
                migrateModule: address(migImpl),
                tokenModule: address(tokModImpl),
                customData: address(vCd),
                exists: true,
                paused: false,
                antiSniper: false
            })
        );

        // 3 vector depositors (100, 101, 102) join with exact vector commitments!
        uint256 rootAfter2;
        for (uint256 i = 0; i < 3; i++) {
            address dep = address(uint160(100 + i));
            uint256 comm = vm.parseJsonUint(json, string.concat(".fixtures.index2.commitments[", vm.toString(i), "]"));
            uint256 expRoot = vm.parseJsonUint(json, string.concat(".fixtures.index2.roots[", vm.toString(i), "]"));
            vm.deal(dep, 1 ether);
            vm.prank(dep);
            vPool.join{value: 0.05 ether}(vecToken, comm);
            ZeroXFourLaunchPool.LaunchState memory st = vPool.getLaunch(vecToken);
            assertEq(st.currentRoot, expRoot, "incremental root mismatch");
            if (i == 1) rootAfter2 = st.currentRoot;
        }

        vm.warp(block.timestamp + 301);
        vPool.finalize(vecToken);
        ZeroXFourLaunchPool.LaunchState memory fin = vPool.getLaunch(vecToken);
        assertEq(fin.finalRoot, vm.parseJsonUint(json, ".fixtures.index2.finalRoot"));

        uint256[2] memory pA = [
            vm.parseJsonUint(json, ".fixtures.index2.solidityCalldata.pA[0]"),
            vm.parseJsonUint(json, ".fixtures.index2.solidityCalldata.pA[1]")
        ];
        uint256[2][2] memory pB = [
            [
                vm.parseJsonUint(json, ".fixtures.index2.solidityCalldata.pB[0][0]"),
                vm.parseJsonUint(json, ".fixtures.index2.solidityCalldata.pB[0][1]")
            ],
            [
                vm.parseJsonUint(json, ".fixtures.index2.solidityCalldata.pB[1][0]"),
                vm.parseJsonUint(json, ".fixtures.index2.solidityCalldata.pB[1][1]")
            ]
        ];
        uint256[2] memory pC = [
            vm.parseJsonUint(json, ".fixtures.index2.solidityCalldata.pC[0]"),
            vm.parseJsonUint(json, ".fixtures.index2.solidityCalldata.pC[1]")
        ];
        uint256[7] memory pub;
        for (uint256 i = 0; i < 7; i++) {
            pub[i] = vm.parseJsonUint(json, string.concat(".fixtures.index2.solidityCalldata.pubSignals[", vm.toString(i), "]"));
        }

        // Negative: historical root (rootAfter2) rejected!
        uint256[7] memory badRoot = _clone7(pub);
        badRoot[0] = rootAfter2;
        vm.expectRevert(ZeroXFourLaunchPool.RootMismatch.selector);
        vPool.zkClaim(vecToken, pA, pB, pC, badRoot);

        // Negative: non-zero relayerPacked rejected!
        uint256[7] memory badRel = _clone7(pub);
        badRel[5] = 1;
        vm.expectRevert(ZeroXFourLaunchPool.InvalidRelayerPacked.selector);
        vPool.zkClaim(vecToken, pA, pB, pC, badRel);

        // Negative: recipient == pool rejected!
        uint256[7] memory badRec = _clone7(pub);
        badRec[4] = uint256(uint160(vecPool));
        vm.expectRevert(ZeroXFourLaunchPool.InvalidRecipient.selector);
        vPool.zkClaim(vecToken, pA, pB, pC, badRec);

        // Negative: recipient swapped with recomputed bind still fails Groth16 verifier!
        uint256[7] memory swappedRec = _clone7(pub);
        address attacker = address(0xBAD);
        swappedRec[4] = uint256(uint160(attacker));
        swappedRec[6] = ZeroXFourDomainHash.payoutBind(poseidon2, fin.domainLaunch, pub[2], fin.tier, attacker, 0);
        vm.expectRevert(ZeroXFourLaunchPool.InvalidProof.selector);
        vPool.zkClaim(vecToken, pA, pB, pC, swappedRec);

        // ZK-03: Transfer failure rollback & retry!
        // When token transfer to B1 reverts, spent[D_L][nullifier] MUST remain false and liability unchanged!
        address relayer1 = address(0x9E1A01);
        address freshB = address(uint160(pub[4]));
        assertEq(freshB.balance, 0);
        assertEq(vTok.balanceOf(freshB), 0);

        vTok.setFailTransferTo(freshB, true);
        vm.prank(relayer1);
        vm.expectRevert(bytes("MockToken transfer failed"));
        vPool.zkClaim(vecToken, pA, pB, pC, pub);
        assertFalse(vPool.spent(fin.domainLaunch, pub[2]), "ZK-03: failed transfer consumed nullifier!");
        assertEq(vPool.getLaunch(vecToken).unclaimedTokens, fin.unclaimedTokens);
        assertEq(vPool.totalTokenLiability(vecToken), fin.tokensAcquired);
        vTok.setFailTransferTo(freshB, false);

        // ZK-03: Same-ticket competing-B race with TWO distinct valid real Groth16 proofs (B1 vs B2)!
        uint256[2] memory pAB2 = [
            vm.parseJsonUint(json, ".fixtures.index2CompetingB2.solidityCalldata.pA[0]"),
            vm.parseJsonUint(json, ".fixtures.index2CompetingB2.solidityCalldata.pA[1]")
        ];
        uint256[2][2] memory pBB2 = [
            [
                vm.parseJsonUint(json, ".fixtures.index2CompetingB2.solidityCalldata.pB[0][0]"),
                vm.parseJsonUint(json, ".fixtures.index2CompetingB2.solidityCalldata.pB[0][1]")
            ],
            [
                vm.parseJsonUint(json, ".fixtures.index2CompetingB2.solidityCalldata.pB[1][0]"),
                vm.parseJsonUint(json, ".fixtures.index2CompetingB2.solidityCalldata.pB[1][1]")
            ]
        ];
        uint256[2] memory pCB2 = [
            vm.parseJsonUint(json, ".fixtures.index2CompetingB2.solidityCalldata.pC[0]"),
            vm.parseJsonUint(json, ".fixtures.index2CompetingB2.solidityCalldata.pC[1]")
        ];
        uint256[7] memory pubB2;
        for (uint256 i = 0; i < 7; i++) {
            pubB2[i] = vm.parseJsonUint(
                json, string.concat(".fixtures.index2CompetingB2.solidityCalldata.pubSignals[", vm.toString(i), "]")
            );
        }
        address freshB2 = address(uint160(pubB2[4]));
        assertTrue(freshB2 != freshB && pubB2[2] == pub[2], "competing B2 must share nullifier");

        // Reverse race in snapshot: B2 wins -> B1 reverts AlreadySpent and receives 0!
        uint256 snapRace = vm.snapshotState();
        vm.prank(relayer1);
        vPool.zkClaim(vecToken, pAB2, pBB2, pCB2, pubB2);
        assertEq(vTok.balanceOf(freshB2), fin.tokenPerTicket);
        assertEq(vTok.balanceOf(freshB), 0);
        vm.expectRevert(ZeroXFourLaunchPool.AlreadySpent.selector);
        vPool.zkClaim(vecToken, pA, pB, pC, pub);
        vm.revertToState(snapRace);

        // Positive: ANY relayer submits B1 proof -> delivers q ONLY to bound B1; competing B2 & replay revert AlreadySpent!
        vm.prank(relayer1);
        vPool.zkClaim(vecToken, pA, pB, pC, pub);
        assertEq(vTok.balanceOf(freshB), fin.tokenPerTicket, "ZK-03: B did not receive exact q");
        assertEq(vTok.balanceOf(relayer1), 0, "ZK-03: relayer stole tokens");

        address relayer2 = address(0x9E1A02);
        vm.prank(relayer2);
        vm.expectRevert(ZeroXFourLaunchPool.AlreadySpent.selector);
        vPool.zkClaim(vecToken, pAB2, pBB2, pCB2, pubB2);
        assertEq(vTok.balanceOf(freshB2), 0, "ZK-03: losing competing B2 received tokens");

        vm.prank(relayer2);
        vm.expectRevert(ZeroXFourLaunchPool.AlreadySpent.selector);
        vPool.zkClaim(vecToken, pA, pB, pC, pub);

        // ZK-02: Cross-domain rejection on a second settled launch on the same pool (different token & launchId)!
        (MockToken tokOther,, ZeroXFourCustomDataModule cdOther) =
            _deployLaunchForPool(vPool, vecLaunchId + 1, 0.05 ether, 0.10 ether, 16, 0, 100, 200, 1e16, 500);
        for (uint256 i = 0; i < 3; i++) {
            address dep = address(uint160(300 + i));
            vm.deal(dep, 1 ether);
            vm.prank(dep);
            vPool.join{value: 0.05 ether}(address(tokOther), i + 77);
        }
        vm.warp(cdOther.endTime());
        vPool.finalize(address(tokOther));
        vm.expectRevert(ZeroXFourLaunchPool.RootMismatch.selector);
        vPool.zkClaim(address(tokOther), pA, pB, pC, pub);
        uint256[7] memory patchedRootOther = _clone7(pub);
        patchedRootOther[0] = vPool.getLaunch(address(tokOther)).finalRoot;
        vm.expectRevert(ZeroXFourLaunchPool.DomainMismatch.selector);
        vPool.zkClaim(address(tokOther), pA, pB, pC, patchedRootOther);

        // Additional signal guard checks: non-canonical >= Fr, domain mismatch, tier mismatch, zero recipient, bad bind, receive() rejection, double collectDust.
        uint256[7] memory nonCanon = _clone7(pub);
        nonCanon[2] = ZeroXFourDomainHash.BN254_FR;
        vm.expectRevert(abi.encodeWithSelector(ZeroXFourLaunchPool.NonCanonicalSignal.selector, 2, ZeroXFourDomainHash.BN254_FR));
        vPool.zkClaim(vecToken, pA, pB, pC, nonCanon);

        uint256[7] memory badDomain = _clone7(pub);
        badDomain[1] = addmod(pub[1], 1, ZeroXFourDomainHash.BN254_FR);
        vm.expectRevert(ZeroXFourLaunchPool.DomainMismatch.selector);
        vPool.zkClaim(vecToken, pA, pB, pC, badDomain);

        uint256[7] memory badTier = _clone7(pub);
        badTier[2] = 999999; // unspent nullifier so tier check is reached
        badTier[3] = 2;
        vm.expectRevert(ZeroXFourLaunchPool.TierMismatch.selector);
        vPool.zkClaim(vecToken, pA, pB, pC, badTier);

        uint256[7] memory zeroRec = _clone7(pub);
        zeroRec[2] = 999999;
        zeroRec[4] = 0;
        vm.expectRevert(ZeroXFourLaunchPool.InvalidRecipient.selector);
        vPool.zkClaim(vecToken, pA, pB, pC, zeroRec);

        uint256[7] memory badBind = _clone7(pub);
        badBind[2] = 999999;
        badBind[6] = addmod(pub[6], 1, ZeroXFourDomainHash.BN254_FR);
        vm.expectRevert(ZeroXFourLaunchPool.InvalidPayoutBind.selector);
        vPool.zkClaim(vecToken, pA, pB, pC, badBind);

        // Direct ETH send to Pool outside settling reverts UnexpectedNativeReceive!
        vm.deal(relayer1, 1 ether);
        vm.prank(relayer1);
        (bool ethOk, bytes memory ethRet) = vecPool.call{value: 1 wei}("");
        assertFalse(ethOk);
        assertEq(bytes4(ethRet), ZeroXFourLaunchPool.UnexpectedNativeReceive.selector);

        // Dust collection succeeds once (if non-zero) and second call reverts NoDust!
        if (fin.dustToken > 0 || fin.dustBnb > 0) {
            vPool.collectDust(vecToken);
            vm.expectRevert(ZeroXFourLaunchPool.NoDust.selector);
            vPool.collectDust(vecToken);
        }
    }

    /// @notice Blocker 6 & PRO-01/PRO-02/PRO-05: Registry ModuleKind mismatch, Trade boundToken/fourCore mismatch,
    ///         post-bind Registry slot drift blocking join/finalize while keeping exits independent, and Vault phase states.
    function test_PRO01_PRO02_PRO05_BindingGuardsRegistryDriftAndMigrationPhases() public {
        // 1) Wrong ModuleKind in Registry rejected at bind!
        uint256 snap = vm.snapshotState();
        registry.setModule(ID_TRADE, address(tradeImpl), IOpenFourRegistry.ModuleKind.Curve, "1.0.0", true);
        (MockToken badKindTok,,) = _deployLaunch(901, 0.05 ether, 0.10 ether, 8, 0, 100, 200, 1e16, 500);
        vm.expectRevert(abi.encodeWithSelector(ZeroXFourBindingGuard.UntrustedToken.selector, "module mismatch"));
        pool.bind(address(badKindTok));
        vm.revertToState(snap);

        // 2) Trade boundToken != token rejected at bind!
        (MockToken wrongTradeTok, MockVault wv, ZeroXFourCustomDataModule wcd) =
            _deployLaunch(902, 0.05 ether, 0.10 ether, 8, 0, 100, 200, 1e16, 500);
        address mismatchedTrade = address(
            new ERC1967Proxy(
                address(tradeImpl),
                abi.encodeCall(ZeroXFourTradeModule.init, (address(0xDEAD), address(core), "", "1.0.0"))
            )
        );
        wrongTradeTok.wire(address(wv), address(tokModImpl), address(curveImpl), mismatchedTrade, address(migImpl), address(wcd), 1);
        core.registerToken(
            MockCore.RT({
                presetId: PRESET_ID,
                token: address(wrongTradeTok),
                maxSupply: 10_000_000 ether,
                saleAmount: 8_000_000 ether,
                quoteAsset: address(wbnb),
                vault: address(wv),
                curveModule: address(curveImpl),
                tradeModule: mismatchedTrade,
                migrateModule: address(migImpl),
                tokenModule: address(tokModImpl),
                customData: address(wcd),
                exists: true,
                paused: false,
                antiSniper: false
            })
        );
        vm.expectRevert(abi.encodeWithSelector(ZeroXFourLaunchPool.UntrustedToken.selector, "trade binding mismatch"));
        pool.bind(address(wrongTradeTok));

        // 3) Trade fourCore != address(core) rejected at bind!
        address wrongCoreTrade = address(
            new ERC1967Proxy(
                address(tradeImpl),
                abi.encodeCall(ZeroXFourTradeModule.init, (address(wrongTradeTok), address(0xC0DE), "", "1.0.0"))
            )
        );
        wrongTradeTok.wire(address(wv), address(tokModImpl), address(curveImpl), wrongCoreTrade, address(migImpl), address(wcd), 1);
        core.registerToken(
            MockCore.RT({
                presetId: PRESET_ID,
                token: address(wrongTradeTok),
                maxSupply: 10_000_000 ether,
                saleAmount: 8_000_000 ether,
                quoteAsset: address(wbnb),
                vault: address(wv),
                curveModule: address(curveImpl),
                tradeModule: wrongCoreTrade,
                migrateModule: address(migImpl),
                tokenModule: address(tokModImpl),
                customData: address(wcd),
                exists: true,
                paused: false,
                antiSniper: false
            })
        );
        vm.expectRevert(abi.encodeWithSelector(ZeroXFourLaunchPool.UntrustedToken.selector, "trade binding mismatch"));
        pool.bind(address(wrongTradeTok));

        // 4) PRO-05 Vault non-Trading phases (SoldOut / MigratePending / Migrated / Terminal) rejected at bind & join!
        (MockToken phaseTok, MockVault pv,) = _deployLaunch(903, 0.05 ether, 0.10 ether, 8, 0, 100, 200, 1e16, 500);
        OpenFourTypes.Phase[4] memory blockedPhases = [
            OpenFourTypes.Phase.SoldOut,
            OpenFourTypes.Phase.MigratePending,
            OpenFourTypes.Phase.Migrated,
            OpenFourTypes.Phase.Terminal
        ];
        for (uint256 i = 0; i < blockedPhases.length; i++) {
            pv.setState(blockedPhases[i], 0, 8_000_000 ether);
            vm.expectRevert(abi.encodeWithSelector(ZeroXFourLaunchPool.UntrustedToken.selector, "vault not Trading"));
            pool.bind(address(phaseTok));
        }
        pv.setState(OpenFourTypes.Phase.Trading, 0, 8_000_000 ether);

        // 5) Post-bind Registry slot drift (module impl upgraded or deactivated) blocks join & finalize (at N>=3),
        //    while cancelExpired + refundFor STILL SUCCEED!
        (MockToken driftTok,, ZeroXFourCustomDataModule dcd) =
            _deployLaunch(904, 0.05 ether, 0.15 ether, 8, 0, 100, 200, 1e16, 500);
        address u1 = address(0x7101);
        address u2 = address(0x7102);
        address u3 = address(0x7103);
        address u4 = address(0x7104);
        vm.deal(u1, 1 ether);
        vm.deal(u2, 1 ether);
        vm.deal(u3, 1 ether);
        vm.deal(u4, 1 ether);
        vm.prank(u1);
        pool.join{value: 0.05 ether}(address(driftTok), 11);
        vm.prank(u2);
        pool.join{value: 0.05 ether}(address(driftTok), 12);
        vm.prank(u3);
        pool.join{value: 0.05 ether}(address(driftTok), 13);

        // Upgrade curve impl in Registry after bind -> snapshot drift!
        MockDescriptorImpl altCurve = new MockDescriptorImpl("module.curve.bonding");
        registry.setModule(ID_CURVE, address(altCurve), IOpenFourRegistry.ModuleKind.Curve, "1.0.1", true);

        vm.prank(u4);
        vm.expectRevert(abi.encodeWithSelector(ZeroXFourLaunchPool.UntrustedToken.selector, "registry preset drifted"));
        pool.join{value: 0.05 ether}(address(driftTok), 14);

        vm.warp(dcd.endTime());
        vm.expectRevert(abi.encodeWithSelector(ZeroXFourLaunchPool.UntrustedToken.selector, "registry preset drifted"));
        pool.finalize(address(driftTok));

        // Independent exit works despite Registry drift!
        vm.warp(dcd.deadline());
        pool.cancelExpired(address(driftTok));
        uint256 u1Before = u1.balance;
        pool.refundFor(address(driftTok), u1);
        assertEq(u1.balance - u1Before, 0.05 ether);
        pool.refundFor(address(driftTok), u2);
        pool.refundFor(address(driftTok), u3);

        // Restore curve module.
        registry.setModule(ID_CURVE, address(curveImpl), IOpenFourRegistry.ModuleKind.Curve, "1.0.0", true);

        // 6) PRO-04: Pre-settlement SELL rejection + same-block settlement callback reentrancy guard!
        (MockToken cbTok,, ZeroXFourCustomDataModule cbCd) =
            _deployLaunch(905, 0.05 ether, 0.15 ether, 8, 0, 100, 200, 1e16, 500);
        ZeroXFourTradeModule cbTrade = ZeroXFourTradeModule(cbTok.tradeModule());
        OpenFourTypes.TradeResult memory sellLocked = cbTrade.evaluate(
            OpenFourTypes.TradeContext({
                token: address(cbTok),
                trader: u1,
                amount: 100 ether,
                isBuy: false,
                timestamp: block.timestamp,
                blockNumber: block.number,
                remainingForSale: 8_000_000 ether,
                totalRaised: 0,
                curveQuote: 0.01 ether,
                proof: ""
            })
        );
        assertFalse(sellLocked.allowed, "PRO-04: pre-settlement sell must be denied");
        assertEq(bytes4(sellLocked.revertData), ZeroXFourTradeModule.LaunchLocked.selector);

        // Simulate same-block callback window: `batchExecuted == true` in `block.number`, while Pool has NOT yet flipped Settled!
        uint256 snapCb = vm.snapshotState();
        vm.prank(address(core));
        cbCd.afterHook(
            OpenFourTypes.TradeHookContext({
                token: address(cbTok),
                trader: address(pool),
                requestedAmount: 1000 ether,
                executedAmount: 1000 ether,
                isBuy: true,
                timestamp: block.timestamp,
                blockNumber: block.number,
                curveQuote: 0.10 ether,
                traderQuote: 0.101 ether,
                proof: ""
            })
        );
        assertFalse(pool.isSettled(address(cbTok)));
        OpenFourTypes.TradeResult memory sameBlockReenter = cbTrade.evaluate(
            OpenFourTypes.TradeContext({
                token: address(cbTok),
                trader: u1,
                amount: 100 ether,
                isBuy: true,
                timestamp: block.timestamp,
                blockNumber: block.number,
                remainingForSale: 7_999_000 ether,
                totalRaised: 0.10 ether,
                curveQuote: 0.01 ether,
                proof: ""
            })
        );
        assertFalse(sameBlockReenter.allowed, "PRO-04: same-block pre-Settled callback trade must be denied!");
        assertEq(bytes4(sameBlockReenter.revertData), ZeroXFourTradeModule.LaunchLocked.selector);
        vm.revertToState(snapCb);

        // 7) PRO-05: Failed finalize/migration rolls back cleanly with 0 partial liabilities & allows retry,
        //    and once Settled, non-Trading Vault phases (SoldOut/MigratePending/Migrated/Terminal) NEVER block exits!
        MockAlwaysPassVerifier pvOk = new MockAlwaysPassVerifier();
        ZeroXFourLaunchPool exitPool = new ZeroXFourLaunchPool(
            address(registry), address(core), PRESET_ID, treasury, address(poseidon2), address(pvOk), address(bindingGuard)
        );
        ZeroXFourPresetValidator exitVal = new ZeroXFourPresetValidator(address(exitPool), address(wbnb));
        OpenFourTypes.Preset memory origPreset = registry.getPreset(PRESET_ID);
        OpenFourTypes.Preset memory exitPreset = origPreset;
        exitPreset.validator = address(exitVal);
        registry.setPreset(exitPreset);

        (MockToken migTok, MockVault migVault, ZeroXFourCustomDataModule migCd) =
            _deployLaunchForPool(exitPool, 906, 0.05 ether, 0.10 ether, 8, 0, 100, 200, 1e16, 500);
        for (uint256 i = 0; i < 3; i++) {
            address u = address(uint160(0x7200 + i));
            vm.deal(u, 1 ether);
            vm.prank(u);
            exitPool.join{value: 0.05 ether}(address(migTok), 600 + i);
        }
        vm.warp(migCd.endTime());
        // Simulate LATE migration failure (AFTER token mint, afterHook, and change payout) ->
        // atomic rollback: status stays Active, _settling=false, batchExecuted=false, 0 token liability, Pool balance intact!
        uint256 poolBalBeforeFail = address(exitPool).balance;
        uint256 tokBalBeforeFail = migTok.balanceOf(address(exitPool));
        core.setRevertLateMigration(true);
        vm.expectRevert(bytes("MockCore: late migration rollback"));
        exitPool.finalize(address(migTok));
        assertEq(uint256(exitPool.getLaunch(address(migTok)).status), uint256(ZeroXFourLaunchPool.Status.Active));
        assertFalse(exitPool.isSettling(address(migTok)));
        assertEq(exitPool.totalTokenLiability(address(migTok)), 0);
        assertEq(address(exitPool).balance, poolBalBeforeFail);
        assertEq(migTok.balanceOf(address(exitPool)), tokBalBeforeFail);
        assertFalse(migCd.batchExecuted());

        core.setRevertLateMigration(false);
        exitPool.finalize(address(migTok));
        ZeroXFourLaunchPool.LaunchState memory settledSt = exitPool.getLaunch(address(migTok));
        assertEq(uint256(settledSt.status), uint256(ZeroXFourLaunchPool.Status.Settled));

        // Verify in isolated snapshot that Phase.Terminal STILL allows zkClaim, refundFor, AND collectDust!
        uint256 snapTerminal = vm.snapshotState();
        migVault.setState(OpenFourTypes.Phase.Terminal, settledSt.curveQuote, 0);
        {
            uint256 nulT = 8800;
            address recT = address(0x7A00);
            uint256 bT = ZeroXFourDomainHash.payoutBind(poseidon2, settledSt.domainLaunch, nulT, settledSt.tier, recT, 0);
            uint256[7] memory sigsT = [settledSt.finalRoot, settledSt.domainLaunch, nulT, uint256(settledSt.tier), uint256(uint160(recT)), 0, bT];
            uint256[2] memory zA;
            uint256[2][2] memory zB;
            uint256[2] memory zC;
            exitPool.zkClaim(address(migTok), zA, zB, zC, sigsT);
            assertEq(migTok.balanceOf(recT), settledSt.tokenPerTicket, "PRO-05: Terminal zkClaim failed");
            address dep0 = address(0x7200);
            uint256 dep0Bal = dep0.balance;
            exitPool.refundFor(address(migTok), dep0);
            assertEq(dep0.balance - dep0Bal, settledSt.refundPerTicket, "PRO-05: Terminal refundFor failed");
            if (settledSt.dustToken > 0 || settledSt.dustBnb > 0) {
                exitPool.collectDust(address(migTok));
            }
        }
        vm.revertToState(snapTerminal);

        // Flip Vault through SoldOut -> MigratePending -> Migrated -> Terminal across full exit cycle!
        for (uint256 i = 0; i < 3; i++) {
            migVault.setState(blockedPhases[i], settledSt.curveQuote, 0);
            uint256 nul = 7700 + i;
            address rec = address(uint160(0x7900 + i));
            uint256 b = ZeroXFourDomainHash.payoutBind(poseidon2, settledSt.domainLaunch, nul, settledSt.tier, rec, 0);
            uint256[7] memory sigs = [settledSt.finalRoot, settledSt.domainLaunch, nul, uint256(settledSt.tier), uint256(uint160(rec)), 0, b];
            uint256[2] memory zA;
            uint256[2][2] memory zB;
            uint256[2] memory zC;
            exitPool.zkClaim(address(migTok), zA, zB, zC, sigs);
            assertEq(migTok.balanceOf(rec), settledSt.tokenPerTicket);
            exitPool.refundFor(address(migTok), address(uint160(0x7200 + i)));
        }
        migVault.setState(OpenFourTypes.Phase.Terminal, settledSt.curveQuote, 0);
        if (settledSt.dustToken > 0 || settledSt.dustBnb > 0) {
            exitPool.collectDust(address(migTok));
        }
        assertEq(exitPool.totalTokenLiability(address(migTok)), 0);
        registry.setPreset(origPreset);
    }

    /// @notice PRO-03 & PRO-06: Exact timestamp boundaries (-1/0/+1), d±1, duplicate A, N=0/1/2 cancel, deadline cancel.
    function test_PRO03_PRO06_BoundariesAndCancellations() public {
        (MockToken tok,, ZeroXFourCustomDataModule cd) =
            _deployLaunch(101, 0.05 ether, 0.15 ether, 4, 10, 100, 200, 1e16, 500);
        uint64 sT = cd.startTime();
        uint64 eT = cd.endTime();
        uint64 dL = cd.deadline();

        address a1 = address(0x1001);
        address a2 = address(0x1002);
        vm.deal(a1, 1 ether);
        vm.deal(a2, 1 ether);

        // startTime - 1 -> NotOpen
        vm.warp(sT - 1);
        vm.prank(a1);
        vm.expectRevert(ZeroXFourLaunchPool.NotOpen.selector);
        pool.join{value: 0.05 ether}(address(tok), 111);

        // startTime -> d - 1 and d + 1 rejected, commitment 0 and >= Fr rejected
        vm.warp(sT);
        vm.prank(a1);
        vm.expectRevert(abi.encodeWithSelector(ZeroXFourLaunchPool.WrongDenomination.selector, 0.05 ether - 1, 0.05 ether));
        pool.join{value: 0.05 ether - 1}(address(tok), 111);
        vm.prank(a1);
        vm.expectRevert(abi.encodeWithSelector(ZeroXFourLaunchPool.WrongDenomination.selector, 0.05 ether + 1, 0.05 ether));
        pool.join{value: 0.05 ether + 1}(address(tok), 111);
        vm.prank(a1);
        vm.expectRevert(ZeroXFourLaunchPool.InvalidCommitment.selector);
        pool.join{value: 0.05 ether}(address(tok), 0);
        vm.prank(a1);
        vm.expectRevert(ZeroXFourLaunchPool.InvalidCommitment.selector);
        pool.join{value: 0.05 ether}(address(tok), ZeroXFourDomainHash.BN254_FR);

        // Valid join at startTime AND startTime + 1!
        vm.prank(a1);
        pool.join{value: 0.05 ether}(address(tok), 111);

        // Duplicate A rejected
        vm.prank(a1);
        vm.expectRevert(ZeroXFourLaunchPool.AlreadyJoined.selector);
        pool.join{value: 0.05 ether}(address(tok), 222);

        // startTime + 1 open; endTime - 1 still open; finalize reverts NotEnded
        vm.warp(sT + 1);
        vm.prank(a2);
        pool.join{value: 0.05 ether}(address(tok), 222);
        vm.warp(eT - 1);
        vm.expectRevert(ZeroXFourLaunchPool.NotEnded.selector);
        pool.finalize(address(tok));

        // endTime & endTime + 1 -> join closed; N=2 finalize cancels cleanly with full refunds
        vm.warp(eT);
        vm.expectRevert(ZeroXFourLaunchPool.NotOpen.selector);
        pool.join{value: 0.05 ether}(address(tok), 333);
        vm.warp(eT + 1);
        vm.expectRevert(ZeroXFourLaunchPool.NotOpen.selector);
        pool.join{value: 0.05 ether}(address(tok), 333);

        (uint256 p, uint256 t) = pool.finalize(address(tok));
        assertEq(p, 0);
        assertEq(t, 0);
        ZeroXFourLaunchPool.LaunchState memory st = pool.getLaunch(address(tok));
        assertEq(uint256(st.status), uint256(ZeroXFourLaunchPool.Status.Cancelled));
        assertEq(st.refundPerTicket, 0.05 ether);

        uint256 b1 = a1.balance;
        pool.refundFor(address(tok), a1);
        assertEq(a1.balance - b1, 0.05 ether);
        pool.refundFor(address(tok), a2);
        assertEq(pool.totalNativeLiability(), 0);

        // PRO-03: Below-tree-capacity full launch (maxParticipants = 4 < 4096):
        //         4 tickets fill launch, 5th reverts LaunchFull, and full launch CANNOT finalize before endTime!
        (MockToken tokCap4,, ZeroXFourCustomDataModule cdCap4) =
            _deployLaunch(108, 0.05 ether, 0.15 ether, 4, 0, 100, 200, 1e16, 500);
        for (uint256 i = 0; i < 4; i++) {
            address u = address(uint160(0x2800 + i));
            vm.deal(u, 1 ether);
            vm.prank(u);
            pool.join{value: 0.05 ether}(address(tokCap4), 800 + i);
        }
        address fifth = address(0x2804);
        vm.deal(fifth, 1 ether);
        vm.prank(fifth);
        vm.expectRevert(ZeroXFourLaunchPool.LaunchFull.selector);
        pool.join{value: 0.05 ether}(address(tokCap4), 804);
        // Full launch before endTime MUST NOT settle early!
        vm.expectRevert(ZeroXFourLaunchPool.NotEnded.selector);
        pool.finalize(address(tokCap4));
        vm.warp(cdCap4.endTime());
        pool.finalize(address(tokCap4));
        assertEq(uint256(pool.getLaunch(address(tokCap4)).status), uint256(ZeroXFourLaunchPool.Status.Settled));
        for (uint256 i = 0; i < 4; i++) {
            pool.refundFor(address(tokCap4), address(uint160(0x2800 + i)));
        }

        // N = 0 empty launch cancels without div-by-zero
        (MockToken tok0,, ZeroXFourCustomDataModule cd0) =
            _deployLaunch(102, 0.05 ether, 0.15 ether, 4, 0, 60, 120, 1e16, 500);
        vm.warp(cd0.endTime());
        pool.finalize(address(tok0));
        assertEq(uint256(pool.getLaunch(address(tok0)).status), uint256(ZeroXFourLaunchPool.Status.Cancelled));

        // N >= 3 past deadline (deadline - 1, deadline, deadline + 1) -> finalize reverts DeadlinePassed; cancelExpired succeeds even if paused
        (MockToken tokExp,, ZeroXFourCustomDataModule cdExp) =
            _deployLaunch(103, 0.05 ether, 0.15 ether, 4, 0, 60, 120, 1e16, 500);
        for (uint256 i = 0; i < 3; i++) {
            address u = address(uint160(0x3000 + i));
            vm.deal(u, 1 ether);
            vm.prank(u);
            pool.join{value: 0.05 ether}(address(tokExp), 500 + i);
        }
        core.setPaused(address(tokExp), true);
        vm.warp(cdExp.deadline() - 1);
        vm.expectRevert(ZeroXFourLaunchPool.DeadlineNotReached.selector);
        pool.cancelExpired(address(tokExp));

        vm.warp(cdExp.deadline());
        vm.expectRevert(ZeroXFourLaunchPool.DeadlinePassed.selector);
        pool.finalize(address(tokExp));
        vm.warp(cdExp.deadline() + 1);
        vm.expectRevert(ZeroXFourLaunchPool.DeadlinePassed.selector);
        pool.finalize(address(tokExp));
        pool.cancelExpired(address(tokExp));
        assertEq(uint256(pool.getLaunch(address(tokExp)).status), uint256(ZeroXFourLaunchPool.Status.Cancelled));
        for (uint256 i = 0; i < 3; i++) {
            pool.refundFor(address(tokExp), address(uint160(0x3000 + i)));
        }
        assertEq(dL, eT + 200);
    }

    /// @notice PRO-02: Disabling `createEnabled` on Preset does NOT break existing active launches (`join`/`finalize`/`zkClaim`),
    ///         and pausing token blocks `join`/`finalize` while preserving `N<3` cancel and `refundFor`.
    function test_PRO02_CreateDisabledAndPausedExitRights() public {
        (MockToken tok,, ZeroXFourCustomDataModule cd) =
            _deployLaunch(109, 0.05 ether, 0.15 ether, 8, 0, 60, 120, 1e16, 500);

        // Disable new creations (`createEnabled = false`, `active = true`).
        OpenFourTypes.Preset memory p = registry.getPreset(PRESET_ID);
        p.createEnabled = false;
        registry.setPreset(p);

        // Existing launch still accepts joins & finalizes cleanly!
        for (uint256 i = 0; i < 3; i++) {
            address u = address(uint160(0x6100 + i));
            vm.deal(u, 1 ether);
            vm.prank(u);
            pool.join{value: 0.05 ether}(address(tok), 900 + i);
        }
        vm.warp(cd.endTime());
        (uint256 spent, uint256 acq) = pool.finalize(address(tok));
        assertGt(spent, 0);
        assertGt(acq, 0);

        // Re-enable createEnabled, create N=2 launch, then pause token -> join blocked, N<3 cancel & refund succeed!
        p.createEnabled = true;
        registry.setPreset(p);
        (MockToken tok2,, ZeroXFourCustomDataModule cd2) =
            _deployLaunch(110, 0.05 ether, 0.15 ether, 8, 0, 60, 120, 1e16, 500);
        address u1 = address(0x6201);
        address u2 = address(0x6202);
        address u3 = address(0x6203);
        vm.deal(u1, 1 ether);
        vm.deal(u2, 1 ether);
        vm.deal(u3, 1 ether);
        vm.prank(u1);
        pool.join{value: 0.05 ether}(address(tok2), 910);
        vm.prank(u2);
        pool.join{value: 0.05 ether}(address(tok2), 911);

        core.setPaused(address(tok2), true);
        vm.prank(u3);
        vm.expectRevert(abi.encodeWithSelector(ZeroXFourLaunchPool.UntrustedToken.selector, "token unavailable or paused"));
        pool.join{value: 0.05 ether}(address(tok2), 912);

        vm.warp(cd2.endTime());
        (uint256 s2, uint256 a2) = pool.finalize(address(tok2));
        assertEq(s2, 0);
        assertEq(a2, 0);
        uint256 u1Before = u1.balance;
        pool.refundFor(address(tok2), u1);
        assertEq(u1.balance - u1Before, 0.05 ether);
    }

    /// @notice RES-08: BNB-rejecting re-entrant participant receives exact WBNB without blocking others;
    ///         double failure (native reject + WBNB transfer revert) rolls back atomically preserving liability.
    function test_RES08_WbnbFallbackAndDoubleFailureRollback() public {
        (MockToken tok,, ZeroXFourCustomDataModule cd) =
            _deployLaunch(104, 0.05 ether, 0.06 ether, 4, 0, 60, 120, 1e16, 500);
        RejectBnbParticipant bad = new RejectBnbParticipant(pool);
        bad.setReenter(address(tok), true);
        address good1 = address(0x4001);
        address good2 = address(0x4002);
        vm.deal(address(bad), 1 ether);
        vm.deal(good1, 1 ether);
        vm.deal(good2, 1 ether);

        vm.prank(address(bad));
        bad.doJoin{value: 0.05 ether}(address(tok), 11);
        vm.prank(good1);
        pool.join{value: 0.05 ether}(address(tok), 12);
        vm.prank(good2);
        pool.join{value: 0.05 ether}(address(tok), 13);

        vm.warp(cd.endTime());
        pool.finalize(address(tok));
        ZeroXFourLaunchPool.LaunchState memory st = pool.getLaunch(address(tok));
        uint256 r = st.refundPerTicket;
        assertGt(r, 0);

        // Double failure: WBNB also fails -> reverts cleanly, liability preserved!
        wbnb.setFailTransfers(true);
        vm.expectRevert();
        pool.refundFor(address(tok), address(bad));
        assertFalse(pool.hasRefunded(address(tok), address(bad)));
        assertEq(pool.getLaunch(address(tok)).dueRefunds, r * 3);

        // Restore WBNB -> bad receives exact r in WBNB, good1/good2 receive native BNB.
        wbnb.setFailTransfers(false);
        pool.refundFor(address(tok), address(bad));
        assertEq(wbnb.balanceOf(address(bad)), r);
        assertTrue(pool.hasRefunded(address(tok), address(bad)));

        uint256 g1Before = good1.balance;
        pool.refundFor(address(tok), good1);
        assertEq(good1.balance - g1Before, r);
        pool.refundFor(address(tok), good2);
        assertEq(pool.getLaunch(address(tok)).dueRefunds, 0);
    }

    /// @notice PRO-08: Full 4096-leaf tree capacity check (4097th reverts LaunchFull) & finalize gas < 50% of 30M block limit.
    function test_PRO08_Full4096LeavesAndFinalizeGasUnder50Pct() public {
        (MockToken tok,, ZeroXFourCustomDataModule cd) =
            _deployLaunch(105, 0.01 ether, 1 ether, 4096, 0, 300, 600, 1e16, 500);

        for (uint256 i = 0; i < 4096; i++) {
            address u = address(uint160(0x100000 + i));
            vm.deal(u, 0.01 ether);
            vm.prank(u);
            pool.join{value: 0.01 ether}(address(tok), i + 1);
        }

        // 4097th ticket MUST revert LaunchFull!
        address extra = address(0x999999);
        vm.deal(extra, 0.01 ether);
        vm.prank(extra);
        vm.expectRevert(ZeroXFourLaunchPool.LaunchFull.selector);
        pool.join{value: 0.01 ether}(address(tok), 9999);

        vm.warp(cd.endTime());
        uint256 gasBefore = gasleft();
        pool.finalize(address(tok));
        uint256 gasUsed = gasBefore - gasleft();
        console2.log("PRO-08 finalize gas at N=4096:", gasUsed);
        // BSC Testnet block gas limit >= 30M; 50% = 15M. O(1) finalize uses < 500k!
        assertLt(gasUsed, 15_000_000, "PRO-08: finalize gas >= 50% block limit");
    }

    struct FuzzStats {
        uint256 totalActions;
        uint256 feeCapReverts;
        uint256 minOutReverts;
        uint256 dupRefundReverts;
        uint256 dupClaimReverts;
        uint256 dupDustReverts;
        uint256 nonZeroDustToken;
        uint256 nonZeroDustBnb;
        uint256 cancelledCount;
        uint256 forcedEthInjections;
    }

    /// @notice PRO-07: 1,000 deterministic fixed-seed stateful sequences (>= 20 REAL non-empty actions each!)
    ///         across parallel launches, forced native balance injection, varied fees, fee-cap & minOut reverts,
    ///         duplicate refund/claim/dust reverts, explicit error-selector checks (zero silent catch!), and
    ///         independent shadow liability reconciliation checking exact 0-wei conservation at every step.
    function test_PRO07_1000SeedStatefulConservationInvariants() public {
        MockAlwaysPassVerifier passVerifier = new MockAlwaysPassVerifier();
        MockFastPoseidon2 fastHash = new MockFastPoseidon2();
        ZeroXFourBindingGuard fastGuard = new ZeroXFourBindingGuard(
            address(registry), address(core), PRESET_ID, address(fastHash)
        );
        ZeroXFourLaunchPool invPool = new ZeroXFourLaunchPool(
            address(registry),
            address(core),
            PRESET_ID,
            treasury,
            address(fastHash),
            address(passVerifier),
            address(fastGuard)
        );
        ZeroXFourPresetValidator invVal = new ZeroXFourPresetValidator(address(invPool), address(wbnb));
        registry.setPreset(
            OpenFourTypes.Preset({
                id: PRESET_ID,
                name: "0xFour",
                description: "0xFour v1",
                version: "1.0.0",
                active: true,
                createEnabled: true,
                validator: address(invVal),
                tokenModuleId: ID_TOK,
                vaultModuleId: ID_VAULT,
                curveModuleId: ID_CURVE,
                tradeModuleId: ID_TRADE,
                migrateModuleId: ID_MIG,
                tokenImplId: ID_TOK_IMPL,
                customDataId: ID_CUSTOM,
                author: address(this)
            })
        );

        FuzzStats memory totals;
        uint256 snap = vm.snapshotState();

        for (uint256 seed = 1; seed <= 1000; seed++) {
            vm.revertToState(snap);
            FuzzStats memory s = this.runInvariantSeed(invPool, seed);
            assertGe(s.totalActions, 20, "PRO-07: seed executed < 20 real actions");
            totals.totalActions += s.totalActions;
            totals.feeCapReverts += s.feeCapReverts;
            totals.minOutReverts += s.minOutReverts;
            totals.dupRefundReverts += s.dupRefundReverts;
            totals.dupClaimReverts += s.dupClaimReverts;
            totals.dupDustReverts += s.dupDustReverts;
            totals.nonZeroDustToken += s.nonZeroDustToken;
            totals.nonZeroDustBnb += s.nonZeroDustBnb;
            totals.cancelledCount += s.cancelledCount;
            totals.forcedEthInjections += s.forcedEthInjections;
        }

        assertGe(totals.totalActions, 20_000, "PRO-07: total real actions < 20,000");
        assertGt(totals.feeCapReverts, 0, "PRO-07: zero FeeCapExceeded coverage");
        assertGt(totals.minOutReverts, 0, "PRO-07: zero MinOutNotMet coverage");
        assertGt(totals.dupRefundReverts, 0, "PRO-07: zero duplicate refund rejection coverage");
        assertGt(totals.dupClaimReverts, 0, "PRO-07: zero duplicate claim rejection coverage");
        assertGt(totals.dupDustReverts, 0, "PRO-07: zero duplicate dust rejection coverage");
        assertGt(totals.nonZeroDustToken, 0, "PRO-07: zero non-zero token dust coverage");
        assertGt(totals.nonZeroDustBnb, 0, "PRO-07: zero non-zero BNB dust coverage");
        assertGt(totals.cancelledCount, 0, "PRO-07: zero cancellation coverage");
        assertGt(totals.forcedEthInjections, 0, "PRO-07: zero forced ETH injection coverage");

        console2.log("PRO-07 1000-seed invariant fuzzing PASSED! Real actions:", totals.totalActions);
        console2.log("  feeCapReverts / minOutReverts:", totals.feeCapReverts, totals.minOutReverts);
        console2.log("  dupRefund / dupClaim / dupDust:", totals.dupRefundReverts, totals.dupClaimReverts);
        console2.log("  nonZeroDustToken / nonZeroDustBnb:", totals.nonZeroDustToken, totals.nonZeroDustBnb);
    }

    function runInvariantSeed(ZeroXFourLaunchPool invPool, uint256 seed) external returns (FuzzStats memory stats) {
        uint256 rng = uint256(keccak256(abi.encode(seed)));

        uint256 d = (rng & 1) == 0 ? 0.01 ether : 0.05 ether;
        uint256 cap1 = d * (1 + (rng % 4));
        uint256 cap2 = d * (1 + ((rng >> 4) % 3));
        // maxPriceWeiPerToken = 1e15 wei/token -> normal 10_000 tokens/ETH (=1e14 wei/token) passes,
        // while extreme low output 500 tokens/ETH (=2e15 wei/token) triggers MinOutNotMet!
        (MockToken tok1,, ZeroXFourCustomDataModule cd1) =
            _deployLaunchForPool(invPool, seed * 2, d, cap1, 8, 0, 100, 200, 1e15, 500);
        (MockToken tok2,, ZeroXFourCustomDataModule cd2) =
            _deployLaunchForPool(invPool, seed * 2 + 1, d, cap2, 8, 0, 100, 200, 1e15, 500);

        address[2] memory toks = [address(tok1), address(tok2)];
        uint64[2] memory ends = [cd1.endTime(), cd2.endTime()];
        uint64[2] memory deadlines = [cd1.deadline(), cd2.deadline()];
        address[8][2] memory joined;
        uint256[2] memory joinedLen;
        uint256[2] memory claimedCount;
        bool[2] memory dustCollected;
        bool[2] memory countedCancel;

        // Independent shadow accounting for cross-checking global & per-launch liabilities!
        uint256[2] memory shadowDeposited;
        uint256[2] memory shadowNetSpent;
        uint256[2] memory shadowPaidRefunds;
        uint256[2] memory shadowPaidDustBnb;
        uint256[2] memory shadowTokensAcquired;
        uint256[2] memory shadowClaimedTokens;
        uint256[2] memory shadowPaidDustToken;
        uint256[2] memory lastClaimedNul;
        address[2] memory lastClaimedRec;
        address[2] memory lastRefundedAddr;

        IPoseidon2 invHash = invPool.poseidon2();
        uint256 guard = 0;
        while (stats.totalActions < 20 && guard < 120) {
            guard++;
            rng = uint256(keccak256(abi.encode(rng, guard)));
            uint256 which = rng & 1;
            address tok = toks[which];
            ZeroXFourLaunchPool.LaunchState memory st = invPool.getLaunch(tok);
            bool didAction = false;

            // Phase 1 (first 8 actions): actively populate both launches before closing windows so we get rich N>=3 & N<3 states!
            if (stats.totalActions < 7 && block.timestamp < ends[which] && joinedLen[which] < 6) {
                address u = address(uint160(0x50000 + seed * 16 + joinedLen[which]));
                vm.deal(u, d);
                vm.prank(u);
                invPool.join{value: d}(tok, guard);
                joined[which][joinedLen[which]] = u;
                joinedLen[which]++;
                shadowDeposited[which] += d;
                didAction = true;
            } else {
                uint256 act = (rng >> 2) % 9;

                if (act == 0 && block.timestamp < ends[which] && joinedLen[which] < 8) {
                    address u = address(uint160(0x50000 + seed * 16 + joinedLen[which]));
                    vm.deal(u, d);
                    vm.prank(u);
                    invPool.join{value: d}(tok, guard);
                    joined[which][joinedLen[which]] = u;
                    joinedLen[which]++;
                    shadowDeposited[which] += d;
                    didAction = true;
                } else if (act == 1) {
                    // Forced ETH injection (coinbase/selfdestruct surplus) - MUST NEVER alter tracked liabilities!
                    vm.deal(address(invPool), address(invPool).balance + (rng % 1000) + 1);
                    stats.forcedEthInjections++;
                    didAction = true;
                } else if (act == 2 && st.status == ZeroXFourLaunchPool.Status.Active && block.timestamp < deadlines[which]) {
                    if (block.timestamp < ends[which]) vm.warp(ends[which]);
                    uint256 mode = (rng >> 8) % 5;
                    if (mode == 0 && joinedLen[which] >= 3) {
                        // Force FeeCapExceeded (> 500 bps)
                        core.setPricing(650, 10_000 ether, 0, false);
                        try invPool.finalize(tok) {
                            revert("PRO-07: expected FeeCapExceeded");
                        } catch (bytes memory err) {
                            assertEq(bytes4(err), ZeroXFourLaunchPool.FeeCapExceeded.selector, "wrong err on feeCap");
                            stats.feeCapReverts++;
                            didAction = true;
                        }
                        core.setPricing(100, 10_000 ether, 0, false);
                    } else if (mode == 1 && joinedLen[which] >= 3) {
                        // Force price/slippage bound revert (low tokensPerEth = 500 ether -> unit price 2e15 > maxPrice 1e15)
                        core.setPricing(100, 500 ether, 0, false);
                        try invPool.finalize(tok) {
                            revert("PRO-07: expected slippage/MinOutNotMet");
                        } catch (bytes memory err) {
                            bool isSlip = keccak256(err) == keccak256(abi.encodeWithSignature("Error(string)", "MockCore: slippage"))
                                || bytes4(err) == ZeroXFourLaunchPool.MinOutNotMet.selector;
                            assertTrue(isSlip, "wrong err on minOut");
                            stats.minOutReverts++;
                            didAction = true;
                        }
                        core.setPricing(100, 10_000 ether, 0, false);
                    } else {
                        // Normal finalize (N < 3 cancels, N >= 3 settles with non-zero change/odd tokens to induce dust!)
                        uint256 chg = ((rng >> 16) % 2) == 0 ? (((rng >> 20) % 777) + 1) : 0;
                        core.setPricing(100, 10_000 ether + ((rng >> 24) % 97) + 1, chg, false);
                        invPool.finalize(tok);
                        core.setPricing(100, 10_000 ether, 0, false);
                        ZeroXFourLaunchPool.LaunchState memory post = invPool.getLaunch(tok);
                        if (post.status == ZeroXFourLaunchPool.Status.Settled) {
                            shadowNetSpent[which] = post.netSpent;
                            shadowTokensAcquired[which] = post.tokensAcquired;
                        } else if (post.status == ZeroXFourLaunchPool.Status.Cancelled && !countedCancel[which]) {
                            countedCancel[which] = true;
                            stats.cancelledCount++;
                        }
                        didAction = true;
                    }
                } else if (act == 3 && st.status == ZeroXFourLaunchPool.Status.Active) {
                    if (block.timestamp < deadlines[which]) vm.warp(deadlines[which]);
                    invPool.cancelExpired(tok);
                    if (!countedCancel[which]) {
                        countedCancel[which] = true;
                        stats.cancelledCount++;
                    }
                    didAction = true;
                } else if (
                    act == 4
                        && (st.status == ZeroXFourLaunchPool.Status.Settled || st.status == ZeroXFourLaunchPool.Status.Cancelled)
                        && joinedLen[which] > 0
                ) {
                    // Refund an unrefunded participant or explicitly test duplicate refund rejection!
                    address target = address(0);
                    for (uint256 idx = 0; idx < joinedLen[which]; idx++) {
                        if (!invPool.hasRefunded(tok, joined[which][idx])) {
                            target = joined[which][idx];
                            break;
                        }
                    }
                    if (target != address(0) && st.refundPerTicket > 0) {
                        invPool.refundFor(tok, target);
                        shadowPaidRefunds[which] += st.refundPerTicket;
                        lastRefundedAddr[which] = target;
                        didAction = true;
                    } else if (lastRefundedAddr[which] != address(0)) {
                        try invPool.refundFor(tok, lastRefundedAddr[which]) {
                            revert("PRO-07: duplicate refund succeeded!");
                        } catch (bytes memory err) {
                            assertEq(bytes4(err), ZeroXFourLaunchPool.AlreadyRefunded.selector, "wrong err on dup refund");
                            stats.dupRefundReverts++;
                            didAction = true;
                        }
                    }
                } else if (act == 5 && st.status == ZeroXFourLaunchPool.Status.Settled) {
                    if (claimedCount[which] < st.participantCount) {
                        uint256 nul = 1000 + claimedCount[which];
                        address rec = address(uint160(0x90000 + seed * 16 + claimedCount[which]));
                        uint256 b = ZeroXFourDomainHash.payoutBind(invHash, st.domainLaunch, nul, st.tier, rec, 0);
                        uint256[7] memory sigs = [st.finalRoot, st.domainLaunch, nul, uint256(st.tier), uint256(uint160(rec)), 0, b];
                        uint256[2] memory zA;
                        uint256[2][2] memory zB;
                        uint256[2] memory zC;
                        invPool.zkClaim(tok, zA, zB, zC, sigs);
                        claimedCount[which]++;
                        shadowClaimedTokens[which] += st.tokenPerTicket;
                        lastClaimedNul[which] = nul;
                        lastClaimedRec[which] = rec;
                        didAction = true;
                    } else if (lastClaimedNul[which] != 0) {
                        // Explicit duplicate claim rejection check!
                        uint256 nul = lastClaimedNul[which];
                        address rec = lastClaimedRec[which];
                        uint256 b = ZeroXFourDomainHash.payoutBind(invHash, st.domainLaunch, nul, st.tier, rec, 0);
                        uint256[7] memory sigs = [st.finalRoot, st.domainLaunch, nul, uint256(st.tier), uint256(uint160(rec)), 0, b];
                        uint256[2] memory zA;
                        uint256[2][2] memory zB;
                        uint256[2] memory zC;
                        try invPool.zkClaim(tok, zA, zB, zC, sigs) {
                            revert("PRO-07: duplicate claim succeeded!");
                        } catch (bytes memory err) {
                            assertEq(bytes4(err), ZeroXFourLaunchPool.AlreadySpent.selector, "wrong err on dup claim");
                            stats.dupClaimReverts++;
                            didAction = true;
                        }
                    }
                } else if (act == 6 && st.status == ZeroXFourLaunchPool.Status.Settled) {
                    if (!dustCollected[which] && (st.unpaidDustToken > 0 || st.unpaidDustBnb > 0)) {
                        shadowPaidDustToken[which] += st.unpaidDustToken;
                        shadowPaidDustBnb[which] += st.unpaidDustBnb;
                        invPool.collectDust(tok);
                        dustCollected[which] = true;
                        didAction = true;
                    } else {
                        try invPool.collectDust(tok) {
                            revert("PRO-07: duplicate/zero collectDust succeeded!");
                        } catch (bytes memory err) {
                            assertEq(bytes4(err), ZeroXFourLaunchPool.NoDust.selector, "wrong err on dup dust");
                            stats.dupDustReverts++;
                            didAction = true;
                        }
                    }
                } else if (act == 7 && st.status == ZeroXFourLaunchPool.Status.Settled) {
                    // Explicit double-finalize rejection check!
                    try invPool.finalize(tok) {
                        revert("PRO-07: double finalize succeeded!");
                    } catch (bytes memory err) {
                        assertEq(bytes4(err), ZeroXFourLaunchPool.AlreadyFinalized.selector, "wrong err on double finalize");
                        didAction = true;
                    }
                } else if (act == 8 && st.status == ZeroXFourLaunchPool.Status.Active && block.timestamp >= ends[which]) {
                    // Explicit join-after-end rejection check!
                    address late = address(uint160(0xA0000 + guard));
                    vm.deal(late, d);
                    vm.prank(late);
                    try invPool.join{value: d}(tok, guard) {
                        revert("PRO-07: late join succeeded!");
                    } catch (bytes memory err) {
                        assertEq(bytes4(err), ZeroXFourLaunchPool.NotOpen.selector, "wrong err on late join");
                        didAction = true;
                    }
                }
            }

            if (!didAction) continue;
            stats.totalActions++;

            // Independent per-step global & per-launch conservation + shadow liability check!
            uint256 expectedTotalNative = 0;
            for (uint256 k = 0; k < 2; k++) {
                address tk = toks[k];
                ZeroXFourLaunchPool.LaunchState memory s = invPool.getLaunch(tk);
                uint256 expNativeK = shadowDeposited[k] - shadowNetSpent[k] - shadowPaidRefunds[k] - shadowPaidDustBnb[k];
                uint256 expTokenK = shadowTokensAcquired[k] - shadowClaimedTokens[k] - shadowPaidDustToken[k];
                expectedTotalNative += expNativeK;

                assertEq(invPool.totalTokenLiability(tk), expTokenK, "PRO-07: shadow token liability mismatch");
                assertGe(MockToken(tk).balanceOf(address(invPool)), expTokenK, "PRO-07: token solvency violated");

                if (s.status == ZeroXFourLaunchPool.Status.Settled || s.status == ZeroXFourLaunchPool.Status.Cancelled) {
                    assertEq(s.totalDeposited, s.netSpent + s.paidRefunds + s.dueRefunds + s.dustBnb, "PRO-07: D conservation != 0 wei");
                    assertEq(s.tokensAcquired, s.claimedTokens + s.unclaimedTokens + s.dustToken, "PRO-07: T conservation != 0 wei");
                    assertEq(s.dueRefunds + s.unpaidDustBnb, expNativeK, "PRO-07: native state != shadow");
                    assertEq(s.unclaimedTokens + s.unpaidDustToken, expTokenK, "PRO-07: token state != shadow");
                    if (s.participantCount == 0) {
                        assertEq(s.dustToken, 0);
                        assertEq(s.dustBnb, 0);
                    } else {
                        assertLt(s.dustToken, s.participantCount);
                        assertLt(s.dustBnb, s.participantCount);
                        if (s.dustToken > 0) stats.nonZeroDustToken++;
                        if (s.dustBnb > 0) stats.nonZeroDustBnb++;
                    }
                }
            }
            assertEq(invPool.totalNativeLiability(), expectedTotalNative, "PRO-07: shadow native liability mismatch");
            assertGe(address(invPool).balance, expectedTotalNative, "PRO-07: native solvency violated");
        }
    }
}
