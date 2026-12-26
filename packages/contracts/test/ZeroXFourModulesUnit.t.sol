// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ERC1967Proxy} from "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import {OpenFourTypes, ModuleEncodeSchema} from "../src/openfour/libraries/OpenFourTypes.sol";
import {IZeroXFourCustomData} from "../src/interfaces/IZeroXFourCustomData.sol";
import {ZeroXFourCustomDataModule} from "../src/ZeroXFourCustomDataModule.sol";
import {ZeroXFourTradeModule} from "../src/ZeroXFourTradeModule.sol";
import {ZeroXFourPresetValidator} from "../src/ZeroXFourPresetValidator.sol";

contract ZeroXFourModulesUnitTest is Test {
    address private constant WBNB = address(0xB0B1);
    address private constant POOL = address(0x9001);
    address private constant CORE = address(0xC001);
    address private constant TOKEN = address(0x7001);

    ZeroXFourCustomDataModule private customImpl;
    ZeroXFourTradeModule private tradeImpl;
    ZeroXFourPresetValidator private validator;

    function setUp() public {
        customImpl = new ZeroXFourCustomDataModule();
        tradeImpl = new ZeroXFourTradeModule();
        validator = new ZeroXFourPresetValidator(POOL, WBNB);
    }

    function _validConfig() internal pure returns (IZeroXFourCustomData.LaunchConfig memory) {
        return IZeroXFourCustomData.LaunchConfig({
            pool: POOL,
            denomination: 0.05 ether,
            capWei: 0.50 ether,
            maxParticipants: 64,
            startDelay: 0,
            windowSeconds: 300,
            graceSeconds: 3600,
            maxPriceWeiPerToken: 1e15,
            maxFeeBps: 500
        });
    }

    function test_SchemasAndDescriptors() public view {
        ModuleEncodeSchema memory ts = tradeImpl.moduleEncodeSchema();
        assertEq(ts.kind, "trade");
        assertEq(ts.version, 1);
        assertEq(ts.params.length, 0);

        ModuleEncodeSchema memory cs = customImpl.moduleEncodeSchema();
        assertEq(cs.kind, "customData");
        assertEq(cs.version, 1);
        assertEq(cs.params.length, 9);
        assertEq(cs.params[0].name, "pool");
        assertEq(cs.params[1].name, "denomination");
        assertEq(cs.params[8].name, "maxFeeBps");
    }

    function test_ValidatorRejectsBadInputs() public {
        OpenFourTypes.TokenInitParams memory p = OpenFourTypes.TokenInitParams({
            name: "Demo",
            symbol: "DMO",
            tokenUri: "",
            maxSupply: 10_000_000 ether,
            saleAmount: 8_000_000 ether,
            raiseAmount: 0.5 ether,
            quoteAsset: WBNB,
            tokenSalt: bytes32(0),
            tokenParams: "",
            vaultParams: "",
            curveParams: "",
            tradeParams: "",
            migrateParams: "",
            customDataParams: abi.encode(_validConfig())
        });
        // Valid passes.
        validator.validate(9004001, p);

        // Wrong quote reverts.
        p.quoteAsset = address(0xDEAD);
        vm.expectRevert(abi.encodeWithSelector(ZeroXFourPresetValidator.UnsupportedQuoteAsset.selector, address(0xDEAD)));
        validator.validate(9004001, p);
        p.quoteAsset = WBNB;

        // Non-empty tradeParams reverts.
        p.tradeParams = hex"01";
        vm.expectRevert(ZeroXFourPresetValidator.NonEmptyTradeParams.selector);
        validator.validate(9004001, p);
        p.tradeParams = "";

        // Invalid denomination reverts.
        IZeroXFourCustomData.LaunchConfig memory bad = _validConfig();
        bad.denomination = 0.03 ether;
        p.customDataParams = abi.encode(bad);
        vm.expectRevert(abi.encodeWithSelector(ZeroXFourPresetValidator.InvalidDenomination.selector, 0.03 ether));
        validator.validate(9004001, p);

        // Untrusted pool reverts.
        bad = _validConfig();
        bad.pool = address(0xBAD);
        p.customDataParams = abi.encode(bad);
        vm.expectRevert(abi.encodeWithSelector(ZeroXFourPresetValidator.UntrustedPool.selector, address(0xBAD), POOL));
        validator.validate(9004001, p);

        // maxParticipants < 3 reverts.
        bad = _validConfig();
        bad.maxParticipants = 2;
        p.customDataParams = abi.encode(bad);
        vm.expectRevert(abi.encodeWithSelector(ZeroXFourPresetValidator.InvalidParticipants.selector, uint16(2)));
        validator.validate(9004001, p);

        // capWei < denomination reverts.
        bad = _validConfig();
        bad.capWei = 0.04 ether;
        p.customDataParams = abi.encode(bad);
        vm.expectRevert(
            abi.encodeWithSelector(
                ZeroXFourPresetValidator.InvalidCap.selector, 0.04 ether, 0.05 ether, uint256(64) * 0.05 ether
            )
        );
        validator.validate(9004001, p);

        // PRO-03: capWei > maxParticipants * denomination reverts!
        bad = _validConfig();
        bad.capWei = uint256(64) * 0.05 ether + 1;
        p.customDataParams = abi.encode(bad);
        vm.expectRevert(
            abi.encodeWithSelector(
                ZeroXFourPresetValidator.InvalidCap.selector,
                uint256(64) * 0.05 ether + 1,
                0.05 ether,
                uint256(64) * 0.05 ether
            )
        );
        validator.validate(9004001, p);

        // Schedule upper bounds (> 7 days) revert in both Validator and CustomData!
        bad = _validConfig();
        bad.startDelay = 7 days + 1;
        p.customDataParams = abi.encode(bad);
        vm.expectRevert(abi.encodeWithSelector(ZeroXFourPresetValidator.InvalidSchedule.selector, uint64(300), uint64(3600)));
        validator.validate(9004001, p);

        bad = _validConfig();
        bad.windowSeconds = 7 days + 1;
        p.customDataParams = abi.encode(bad);
        vm.expectRevert(
            abi.encodeWithSelector(ZeroXFourPresetValidator.InvalidSchedule.selector, uint64(7 days + 1), uint64(3600))
        );
        validator.validate(9004001, p);

        bad = _validConfig();
        bad.graceSeconds = 7 days + 1;
        p.customDataParams = abi.encode(bad);
        vm.expectRevert(
            abi.encodeWithSelector(ZeroXFourPresetValidator.InvalidSchedule.selector, uint64(300), uint64(7 days + 1))
        );
        validator.validate(9004001, p);

        // maxFeeBps > 2000 & maxPriceWeiPerToken == 0 revert.
        bad = _validConfig();
        bad.maxFeeBps = 2001;
        p.customDataParams = abi.encode(bad);
        vm.expectRevert(abi.encodeWithSelector(ZeroXFourPresetValidator.InvalidPriceOrFee.selector, uint256(1e15), uint16(2001)));
        validator.validate(9004001, p);

        bad = _validConfig();
        bad.maxPriceWeiPerToken = 0;
        p.customDataParams = abi.encode(bad);
        vm.expectRevert(abi.encodeWithSelector(ZeroXFourPresetValidator.InvalidPriceOrFee.selector, uint256(0), uint16(500)));
        validator.validate(9004001, p);
    }

    function test_CustomDataInitOnceAndOnlyCoreHooks() public {
        ZeroXFourCustomDataModule cd = ZeroXFourCustomDataModule(
            address(
                new ERC1967Proxy(
                    address(customImpl),
                    abi.encodeCall(ZeroXFourCustomDataModule.init, (TOKEN, CORE, abi.encode(_validConfig()), "1.0.0"))
                )
            )
        );
        assertEq(cd.pool(), POOL);
        assertEq(cd.tier(), 1);
        assertEq(cd.endTime(), cd.startTime() + 300);
        assertEq(cd.deadline(), cd.endTime() + 3600);

        // Re-init reverts.
        vm.expectRevert();
        cd.init(TOKEN, CORE, abi.encode(_validConfig()), "1.0.0");

        // Non-core afterHook reverts.
        OpenFourTypes.TradeHookContext memory ctx = OpenFourTypes.TradeHookContext({
            token: TOKEN,
            trader: POOL,
            requestedAmount: 1000,
            executedAmount: 1000,
            isBuy: true,
            timestamp: block.timestamp,
            blockNumber: block.number,
            curveQuote: 100,
            traderQuote: 101,
            proof: ""
        });
        vm.expectRevert(ZeroXFourCustomDataModule.OnlyCore.selector);
        cd.afterHook(ctx);

        // Core records batch once; subsequent calls are no-ops.
        vm.prank(CORE);
        cd.afterHook(ctx);
        assertTrue(cd.batchExecuted());
        assertEq(cd.batchExecutedAmount(), 1000);
        assertEq(cd.batchTraderQuote(), 101);
        assertEq(cd.batchCurveQuote(), 100);

        ctx.executedAmount = 9999;
        ctx.trader = address(0xBEEF);
        vm.prank(CORE);
        cd.afterHook(ctx);
        assertEq(cd.batchExecutedAmount(), 1000);
    }
}
