// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Initializable} from "@openzeppelin/contracts/proxy/utils/Initializable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IOpenFourMigrateModule} from "../../interfaces/IOpenFourMigrateModule.sol";
import {IOpenFourModuleSchema} from "../../interfaces/IOpenFourModuleSchema.sol";
import {IOpenFourToken} from "../../interfaces/IOpenFourToken.sol";
import {IOpenFourVault} from "../../interfaces/IOpenFourVault.sol";
import {PancakeV2MigrateLib} from "../../libraries/PancakeV2MigrateLib.sol";
import {OpenFourTypes, ParamDescriptor, ModuleEncodeSchema} from "../../libraries/OpenFourTypes.sol";

/// @title ZeroXFourMigrateModule
/// @notice Automatic sell-out graduation to PancakeSwap V2 with LP permanently burned to `0xdead`.
/// @dev Aligns strictly with official `IOpenFourVault.isSoldOut()` (which treats `remainingForSale <= 1e18`
///      dust as sold out on `StandardVault`): burns any small unsold sale dust (`<= 1e18`) via `vault.burnToken`,
///      verifies real vault token/quote balances and router availability before migrating, and never returns
///      migrated with zero liquidity. Supports BSC Mainnet (56), BSC Testnet (97), and local BSC Testnet forks (31337).
contract ZeroXFourMigrateModule is Initializable, IOpenFourMigrateModule, IOpenFourModuleSchema {
    address internal constant LP_RECIPIENT_DEAD = 0x000000000000000000000000000000000000dEaD;
    address internal constant BSC_V2_ROUTER = 0x10ED43C718714eb63d5aA57B78B54704E256024E;
    address internal constant BSC_TESTNET_V2_ROUTER = 0xD99D1c33F9fC3444f8101754aBC46c52416550D1;
    uint8 private constant PCS_V2_DATA_V1 = 1;

    address public boundToken;
    address public fourCore;
    bytes private _initParams;
    string private _moduleVersion;

    modifier onlyFourCore() {
        require(msg.sender == fourCore, "0x4Migrate: only fourCore");
        _;
    }

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    function init(address token, address fourCore_, address, bytes calldata rawParams, string calldata moduleVersion_)
        external
        override
        initializer
    {
        require(token != address(0) && fourCore_ != address(0), "0x4Migrate: zero address");
        boundToken = token;
        fourCore = fourCore_;
        _initParams = rawParams;
        _moduleVersion = moduleVersion_;
    }

    function descriptor() external view override returns (bytes8 tagId, string memory tag, string memory version) {
        tag = "module.migrate.zeroxfour_pcs_v2";
        return (bytes8(keccak256(bytes(tag))), tag, _moduleVersion);
    }

    function evaluate(OpenFourTypes.MigrateContext calldata ctx)
        external
        view
        override
        onlyFourCore
        returns (OpenFourTypes.MigrateResult memory)
    {
        require(fourCore != address(0), "0x4Migrate: not initialized");
        require(ctx.token == boundToken, "0x4Migrate: wrong token");
        if (!ctx.soldOut) {
            return OpenFourTypes.MigrateResult(false, "", "not sold out");
        }
        if (ctx.totalRaised == 0) {
            return OpenFourTypes.MigrateResult(false, "", "zero quote liquidity");
        }

        address routerAddr = _resolveRouter();
        if (routerAddr == address(0) || routerAddr.code.length == 0) {
            return OpenFourTypes.MigrateResult(false, "", "router missing");
        }

        address vaultAddr = IOpenFourToken(ctx.token).vault();
        if (vaultAddr == address(0)) {
            return OpenFourTypes.MigrateResult(false, "", "zero vault");
        }

        IOpenFourVault vault = IOpenFourVault(vaultAddr);
        uint256 remainingDust = vault.remainingForSale();
        uint256 vaultTokenBal = IERC20(ctx.token).balanceOf(vaultAddr);
        uint256 tokenLiq = _computeTokenLiquidity(ctx.token, vault, vaultTokenBal, remainingDust);
        if (tokenLiq == 0) {
            return OpenFourTypes.MigrateResult(false, "", "zero token liquidity");
        }

        address quoteAsset = vault.quoteAsset();
        if (quoteAsset == address(0) || IERC20(quoteAsset).balanceOf(vaultAddr) == 0) {
            return OpenFourTypes.MigrateResult(false, "", "zero quote liquidity");
        }

        return OpenFourTypes.MigrateResult(true, "", "");
    }

    function executeMigration(OpenFourTypes.MigrateHookContext calldata ctx, bytes calldata)
        external
        override
        onlyFourCore
        returns (uint8 migratedDataVersion, bytes memory encodedMigratedData)
    {
        require(fourCore != address(0), "0x4Migrate: not initialized");
        require(ctx.token == boundToken, "0x4Migrate: wrong token");
        require(ctx.vault != address(0) && ctx.vault == IOpenFourToken(ctx.token).vault(), "0x4Migrate: vault mismatch");
        require(ctx.quoteAsset != address(0), "0x4Migrate: zero quoteAsset");

        IOpenFourVault vault = IOpenFourVault(ctx.vault);
        require(vault.isSoldOut(), "0x4Migrate: not sold out");

        uint256 remainingDust = vault.remainingForSale();
        uint256 vaultTokenBal = IERC20(ctx.token).balanceOf(ctx.vault);
        uint256 tokenLiq = _computeTokenLiquidity(ctx.token, vault, vaultTokenBal, remainingDust);
        require(tokenLiq > 0, "0x4Migrate: zero token liquidity");

        uint256 vaultQuoteBal = IERC20(ctx.quoteAsset).balanceOf(ctx.vault);
        uint256 quoteToUse = ctx.totalRaised < vaultQuoteBal ? ctx.totalRaised : vaultQuoteBal;
        require(quoteToUse > 0, "0x4Migrate: zero quote liquidity");

        address routerAddr = _resolveRouter();
        require(routerAddr != address(0) && routerAddr.code.length > 0, "0x4Migrate: router missing");

        // Burn small unsold dust (0 < remainingForSale <= 1e18) so LP ratio stays exact and zero dust strands in Vault.
        if (remainingDust > 0) {
            vault.burnToken(remainingDust);
        }

        address pair = PancakeV2MigrateLib.executePancakeLiquidity(
            PancakeV2MigrateLib.LiqParams({
                router: routerAddr,
                lpRecipient: LP_RECIPIENT_DEAD,
                tokenLiquidityAmount: tokenLiq,
                quoteToUse: quoteToUse
            }),
            ctx
        );
        require(pair != address(0), "0x4Migrate: pair missing");

        IOpenFourToken(ctx.token).setMigratedPool(pair, true);
        return (PCS_V2_DATA_V1, abi.encode(pair));
    }

    function _computeTokenLiquidity(
        address token,
        IOpenFourVault vault,
        uint256 vaultTokenBal,
        uint256 remainingDust
    ) internal view returns (uint256) {
        if (vaultTokenBal <= remainingDust) return 0;
        uint256 maxSupply = IOpenFourToken(token).maxSupply();
        uint256 initialSale = vault.initialSaleAmount();
        if (maxSupply <= initialSale) return 0;

        uint256 targetLp = maxSupply - initialSale;
        uint256 availableLp = vaultTokenBal - remainingDust;
        return targetLp < availableLp ? targetLp : availableLp;
    }

    function _resolveRouter() internal view returns (address) {
        if (block.chainid == 56) return BSC_V2_ROUTER;
        if (block.chainid == 97 || block.chainid == 31337) return BSC_TESTNET_V2_ROUTER;
        return address(0);
    }

    function getInitParams() external view returns (bytes memory) {
        return _initParams;
    }

    function moduleEncodeSchema() external pure override returns (ModuleEncodeSchema memory) {
        return ModuleEncodeSchema("migrate", 1, new ParamDescriptor[](0));
    }
}
