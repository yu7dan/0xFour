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

    constructor(string memory name_, string memory symbol_, uint256 reqId_) ERC20(name_, symbol_) {
        requestId = reqId_;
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
        pool = new ZeroXFourLaunchPool(
            address(registry), address(core), PRESET_ID, treasury, address(poseidon2), address(verifier)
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
            abi.encode(address(registry), address(core), PRESET_ID, treasury, address(poseidon2), address(verifier)),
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

        // Positive: ANY relayer (front-runner or backup relayer) submits exact proof -> delivers q ONLY to bound B (address(200))!
        address relayer1 = address(0x9E1A01);
        address freshB = address(uint160(pub[4]));
        assertEq(freshB.balance, 0);
        assertEq(vTok.balanceOf(freshB), 0);

        vm.prank(relayer1);
        vPool.zkClaim(vecToken, pA, pB, pC, pub);
        assertEq(vTok.balanceOf(freshB), fin.tokenPerTicket, "ZK-03: B did not receive exact q");
        assertEq(vTok.balanceOf(relayer1), 0, "ZK-03: relayer stole tokens");

        // Replay by second relayer MUST revert AlreadySpent!
        address relayer2 = address(0x9E1A02);
        vm.prank(relayer2);
        vm.expectRevert(ZeroXFourLaunchPool.AlreadySpent.selector);
        vPool.zkClaim(vecToken, pA, pB, pC, pub);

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

        // Valid join at startTime
        vm.prank(a1);
        pool.join{value: 0.05 ether}(address(tok), 111);

        // Duplicate A rejected
        vm.prank(a1);
        vm.expectRevert(ZeroXFourLaunchPool.AlreadyJoined.selector);
        pool.join{value: 0.05 ether}(address(tok), 222);

        // endTime - 1 still open; finalize reverts NotEnded
        vm.warp(eT - 1);
        vm.expectRevert(ZeroXFourLaunchPool.NotEnded.selector);
        pool.finalize(address(tok));
        vm.prank(a2);
        pool.join{value: 0.05 ether}(address(tok), 222);

        // endTime -> join closed; N=2 finalize cancels cleanly with full refunds
        vm.warp(eT);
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

        // N = 0 empty launch cancels without div-by-zero
        (MockToken tok0,, ZeroXFourCustomDataModule cd0) =
            _deployLaunch(102, 0.05 ether, 0.15 ether, 4, 0, 60, 120, 1e16, 500);
        vm.warp(cd0.endTime());
        pool.finalize(address(tok0));
        assertEq(uint256(pool.getLaunch(address(tok0)).status), uint256(ZeroXFourLaunchPool.Status.Cancelled));

        // N >= 3 past deadline -> finalize reverts DeadlinePassed; cancelExpired succeeds even if paused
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
        pool.cancelExpired(address(tokExp));
        assertEq(uint256(pool.getLaunch(address(tokExp)).status), uint256(ZeroXFourLaunchPool.Status.Cancelled));
        for (uint256 i = 0; i < 3; i++) {
            pool.refundFor(address(tokExp), address(uint160(0x3000 + i)));
        }
        assertEq(pool.totalNativeLiability(), 0);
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

    /// @notice PRO-07: 1,000 deterministic fixed-seed stateful sequences (>= 20 actions each) across parallel launches,
    ///         forced native balance injection, varied fees, fee-cap/slippage reverts, refunds, claims, and dust collection,
    ///         checking exact 0-wei conservation & liability coverage at every single step.
    function test_PRO07_1000SeedStatefulConservationInvariants() public {
        MockAlwaysPassVerifier passVerifier = new MockAlwaysPassVerifier();
        ZeroXFourLaunchPool invPool = new ZeroXFourLaunchPool(
            address(registry), address(core), PRESET_ID, treasury, address(poseidon2), address(passVerifier)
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

        uint256 nonZeroDustCount = 0;
        uint256 snap = vm.snapshotState();

        for (uint256 seed = 1; seed <= 1000; seed++) {
            vm.revertToState(snap);
            nonZeroDustCount += this.runInvariantSeed(invPool, seed);
        }

        assertGt(nonZeroDustCount, 0, "PRO-07: expected >= 1 non-zero rounding dust observation");
        console2.log("PRO-07 1000-seed invariant fuzzing PASSED! Non-zero dust observations:", nonZeroDustCount);
    }

    function runInvariantSeed(ZeroXFourLaunchPool invPool, uint256 seed) external returns (uint256 dustHits) {
        uint256 rng = uint256(keccak256(abi.encode(seed)));

        uint256 d = (rng & 1) == 0 ? 0.01 ether : 0.05 ether;
        uint256 cap1 = d * (1 + (rng % 4));
        uint256 cap2 = d * (1 + ((rng >> 4) % 3));
        (MockToken tok1,, ZeroXFourCustomDataModule cd1) =
            _deployLaunchForPool(invPool, seed * 2, d, cap1, 8, 0, 100, 200, 1e16, 500);
        (MockToken tok2,, ZeroXFourCustomDataModule cd2) =
            _deployLaunchForPool(invPool, seed * 2 + 1, d, cap2, 8, 0, 100, 200, 1e16, 500);

        address[2] memory toks = [address(tok1), address(tok2)];
        uint64[2] memory ends = [cd1.endTime(), cd2.endTime()];
        uint64[2] memory deadlines = [cd1.deadline(), cd2.deadline()];
        address[8][2] memory joined;
        uint256[2] memory joinedLen;
        uint256[2] memory claimedCount;

        // 20 randomized stateful actions per seed.
        for (uint256 step = 0; step < 20; step++) {
            rng = uint256(keccak256(abi.encode(rng, step)));
            uint256 which = rng & 1;
            address tok = toks[which];
            uint256 act = (rng >> 2) % 8;

            if (act <= 2) {
                // Join during window
                if (block.timestamp < ends[which] && joinedLen[which] < 8) {
                    address u = address(uint160(0x50000 + seed * 16 + joinedLen[which]));
                    vm.deal(u, d);
                    vm.prank(u);
                    try invPool.join{value: d}(tok, step + 1) {
                        joined[which][joinedLen[which]] = u;
                        joinedLen[which]++;
                    } catch {}
                }
            } else if (act == 3) {
                // Forced ETH injection (simulated coinbase/selfdestruct surplus) - must NEVER distort liabilities!
                vm.deal(address(invPool), address(invPool).balance + (rng % 1000) + 1);
            } else if (act == 4) {
                // Advance time past end and attempt finalize with varied fee/change/revert settings
                if (block.timestamp < ends[which]) vm.warp(ends[which]);
                uint16 feeBps = uint16((rng >> 8) % 650); // occasionally > 500 -> tests fee-cap revert
                uint256 chg = ((rng >> 16) % 3) == 0 ? ((rng >> 20) % 777) : 0;
                core.setPricing(feeBps, 10_000 ether + ((rng >> 24) % 97), chg, ((rng >> 30) % 10) == 0);
                try invPool.finalize(tok) {} catch {}
                core.setPricing(100, 10_000 ether, 0, false);
            } else if (act == 5) {
                // Advance past deadline & cancelExpired if still active
                if (block.timestamp < deadlines[which]) vm.warp(deadlines[which]);
                try invPool.cancelExpired(tok) {} catch {}
            } else if (act == 6) {
                // Refund a joined participant
                if (joinedLen[which] > 0) {
                    address u = joined[which][(rng >> 8) % joinedLen[which]];
                    try invPool.refundFor(tok, u) {} catch {}
                }
            } else {
                // Claim or collectDust if Settled
                ZeroXFourLaunchPool.LaunchState memory st = invPool.getLaunch(tok);
                if (st.status == ZeroXFourLaunchPool.Status.Settled) {
                    if (claimedCount[which] < st.participantCount) {
                        uint256 nul = 1000 + claimedCount[which];
                        address rec = address(uint160(0x90000 + seed * 16 + claimedCount[which]));
                        uint256 b = ZeroXFourDomainHash.payoutBind(poseidon2, st.domainLaunch, nul, st.tier, rec, 0);
                        uint256[7] memory sigs = [st.finalRoot, st.domainLaunch, nul, uint256(st.tier), uint256(uint160(rec)), 0, b];
                        uint256[2] memory zA;
                        uint256[2][2] memory zB;
                        uint256[2] memory zC;
                        invPool.zkClaim(tok, zA, zB, zC, sigs);
                        claimedCount[which]++;
                    } else {
                        try invPool.collectDust(tok) {} catch {}
                    }
                }
            }

            // Per-step global & per-launch conservation check!
            assertGe(address(invPool).balance, invPool.totalNativeLiability(), "PRO-07: native solvency violated");
            for (uint256 k = 0; k < 2; k++) {
                address tk = toks[k];
                assertGe(MockToken(tk).balanceOf(address(invPool)), invPool.totalTokenLiability(tk), "PRO-07: token solvency violated");
                ZeroXFourLaunchPool.LaunchState memory s = invPool.getLaunch(tk);
                if (s.status == ZeroXFourLaunchPool.Status.Settled || s.status == ZeroXFourLaunchPool.Status.Cancelled) {
                    assertEq(s.totalDeposited, s.netSpent + s.paidRefunds + s.dueRefunds + s.dustBnb, "PRO-07: D conservation != 0 wei");
                    assertEq(s.tokensAcquired, s.claimedTokens + s.unclaimedTokens + s.dustToken, "PRO-07: T conservation != 0 wei");
                    if (s.participantCount == 0) {
                        assertEq(s.dustToken, 0);
                        assertEq(s.dustBnb, 0);
                    } else {
                        assertLt(s.dustToken, s.participantCount);
                        assertLt(s.dustBnb, s.participantCount);
                        if (s.dustToken > 0 || s.dustBnb > 0) dustHits++;
                    }
                }
            }
        }
    }
}
