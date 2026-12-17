// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IOpenFourVault} from "../interfaces/IOpenFourVault.sol";
import {IOpenFourMigrateModule} from "../interfaces/IOpenFourMigrateModule.sol";
import {OpenFourTypes} from "../libraries/OpenFourTypes.sol";

/// @title MockZeroXFourQuoteERC20
/// @notice Minimal ERC-20 quote asset (mock WBNB) strictly for in-process Hardhat migration unit tests.
contract MockZeroXFourQuoteERC20 is ERC20 {
    constructor() ERC20("Mock Wrapped BNB", "mWBNB") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @title MockZeroXFourPcsPair
/// @notice Minimal Uniswap/Pancake V2 pair stub matching `IPancakeV2PairLike` in `PancakeV2MigrateLib`.
contract MockZeroXFourPcsPair is ERC20 {
    address public immutable token0;
    address public immutable token1;

    constructor(address tokenA, address tokenB) ERC20("Mock PCS V2 LP", "mLP") {
        token0 = tokenA;
        token1 = tokenB;
    }

    function mint(address to) external returns (uint256 liquidity) {
        uint256 bal0 = IERC20(token0).balanceOf(address(this));
        uint256 bal1 = IERC20(token1).balanceOf(address(this));
        require(bal0 > 0 && bal1 > 0, "MockPair: insufficient liquidity");
        liquidity = bal0 < bal1 ? bal0 : bal1;
        _mint(to, liquidity);
    }
}

/// @title MockZeroXFourPcsFactory
/// @notice Minimal factory stub matching `IPancakeV2FactoryLike` in `PancakeV2MigrateLib`.
contract MockZeroXFourPcsFactory {
    mapping(address => mapping(address => address)) public getPair;

    function createPair(address tokenA, address tokenB) external returns (address pair) {
        require(tokenA != tokenB && tokenA != address(0) && tokenB != address(0), "MockFactory: bad tokens");
        require(getPair[tokenA][tokenB] == address(0), "MockFactory: pair exists");
        pair = address(new MockZeroXFourPcsPair(tokenA, tokenB));
        getPair[tokenA][tokenB] = pair;
        getPair[tokenB][tokenA] = pair;
    }
}

/// @title MockZeroXFourPcsRouter
/// @notice Minimal router stub matching `IPancakeV2RouterMeta` in `PancakeV2MigrateLib`.
contract MockZeroXFourPcsRouter {
    address public immutable factory;

    constructor(address factory_) {
        factory = factory_;
    }
}

/// @title MockZeroXFourMigrateCore
/// @notice Minimal fourCore harness for in-process `StandardVault` + `ZeroXFourMigrateModule` boundary tests.
contract MockZeroXFourMigrateCore {
    address public immutable wrappedNative;

    constructor(address wrappedNative_) {
        wrappedNative = wrappedNative_;
    }

    function setVaultPhase(address vault, OpenFourTypes.Phase p) external {
        IOpenFourVault(vault).setPhase(p);
    }

    function vaultOnBuy(address vault, OpenFourTypes.VaultTradeParams calldata p) external {
        IOpenFourVault(vault).onBuy(p);
    }

    function evaluateMigration(address migrateModule, OpenFourTypes.MigrateContext calldata ctx)
        external
        view
        returns (OpenFourTypes.MigrateResult memory)
    {
        return IOpenFourMigrateModule(migrateModule).evaluate(ctx);
    }

    function runMigration(address migrateModule, OpenFourTypes.MigrateHookContext calldata ctx)
        external
        returns (uint8 version, bytes memory encodedData)
    {
        IOpenFourVault(ctx.vault).setPhase(OpenFourTypes.Phase.MigratePending);
        (version, encodedData) = IOpenFourMigrateModule(migrateModule).executeMigration(ctx, "");
        IOpenFourVault(ctx.vault).setPhase(OpenFourTypes.Phase.Migrated);
    }
}
