// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Initializable} from "@openzeppelin/contracts/proxy/utils/Initializable.sol";
import {IOpenFourCustomDataModule} from "../../interfaces/IOpenFourCustomDataModule.sol";
import {IOpenFourModuleSchema} from "../../interfaces/IOpenFourModuleSchema.sol";
import {OpenFourTypes, ParamDescriptor, ModuleEncodeSchema} from "../../libraries/OpenFourTypes.sol";
import {ZeroXFourTypes} from "../../libraries/ZeroXFourTypes.sol";

/// @title ZeroXFourCustomDataModule
/// @notice Per-token privacy launch state & audit ledger written strictly by OpenFourCore hooks.
/// @dev Tracks launch schedule (commitEnd / revealEnd), optional Groth16 ZK allowlist root,
///      consumed commitments, spent nullifierHashes, per-participant caps, and migration snapshot.
contract ZeroXFourCustomDataModule is Initializable, IOpenFourCustomDataModule, IOpenFourModuleSchema {
    /// @notice ABI-encoded privacy configuration (single-tuple encoded per OpenFour schema spec).
    struct Params {
        uint64 commitDuration;
        uint64 revealDuration;
        bytes32 zkMerkleRoot;
        uint256 maxPerParticipant;
        address authorizedRouter;
        address zkVerifier;
    }

    address public token;
    address public fourCore;
    uint64 public commitEnd;
    uint64 public revealEnd;
    bytes32 public zkMerkleRoot;
    uint256 public maxPerParticipant;
    address public authorizedRouter;
    address public zkVerifier;

    mapping(bytes32 => bool) public usedCommitments;
    mapping(bytes32 => bool) public usedNullifiers;
    mapping(bytes32 => uint256) public purchasedByNullifier;
    mapping(address => uint256) public purchasedByCommitter;

    uint256 public totalSealedSold;
    uint256 public revealCount;
    uint256 public openTradeCount;

    bool public migrated;
    uint256 public migratedAt;
    uint256 public migrationTotalRaised;
    uint256 public migrationRemainingForSale;

    bytes private _initParams;
    string private _moduleVersion;

    event PrivacyRevealRecorded(
        address indexed token,
        bytes32 indexed commitId,
        bytes32 indexed nullifierHash,
        address stealthRecipient,
        uint256 executedAmount
    );
    event PrivacyMigrationRecorded(address indexed token, uint256 totalRaised, uint256 remainingForSale);

    modifier onlyFourCore() {
        require(msg.sender == fourCore, "0x4Data: only fourCore");
        _;
    }

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    function init(address token_, address fourCore_, bytes calldata rawParams, string calldata moduleVersion_)
        external
        override
        initializer
    {
        require(token_ != address(0) && fourCore_ != address(0), "0x4Data: zero address");
        Params memory p = abi.decode(rawParams, (Params));
        require(p.commitDuration > 0 && p.revealDuration > 0, "0x4Data: zero window");
        require(p.maxPerParticipant > 0, "0x4Data: zero maxPerParticipant");
        require(p.authorizedRouter != address(0), "0x4Data: zero router");
        if (p.zkMerkleRoot != bytes32(0)) {
            require(p.zkVerifier != address(0), "0x4Data: zero zkVerifier");
        }

        token = token_;
        fourCore = fourCore_;
        commitEnd = uint64(block.timestamp) + p.commitDuration;
        revealEnd = commitEnd + p.revealDuration;
        zkMerkleRoot = p.zkMerkleRoot;
        maxPerParticipant = p.maxPerParticipant;
        authorizedRouter = p.authorizedRouter;
        zkVerifier = p.zkVerifier;
        _initParams = rawParams;
        _moduleVersion = moduleVersion_;
    }

    function descriptor() external view override returns (bytes8 tagId, string memory tag, string memory version) {
        tag = "module.data.zeroxfour_privacy";
        return (bytes8(keccak256(bytes(tag))), tag, _moduleVersion);
    }

    function afterHook(OpenFourTypes.TradeHookContext calldata ctx) external override onlyFourCore {
        require(ctx.token == token, "0x4Data: wrong token");
        if (ctx.executedAmount == 0) return;

        if (ctx.isBuy && ctx.timestamp < revealEnd && ctx.proof.length > 0) {
            ZeroXFourTypes.RevealProof memory rp = abi.decode(ctx.proof, (ZeroXFourTypes.RevealProof));
            usedCommitments[rp.commitId] = true;
            if (zkMerkleRoot != bytes32(0)) {
                usedNullifiers[rp.nullifierHash] = true;
                purchasedByNullifier[rp.nullifierHash] += ctx.executedAmount;
            } else {
                purchasedByCommitter[rp.committer] += ctx.executedAmount;
            }
            totalSealedSold += ctx.executedAmount;
            revealCount += 1;
            emit PrivacyRevealRecorded(token, rp.commitId, rp.nullifierHash, rp.stealthRecipient, ctx.executedAmount);
        } else {
            openTradeCount += 1;
        }
    }

    function onMigrate(OpenFourTypes.MigrateHookContext calldata ctx) external override onlyFourCore {
        require(ctx.token == token, "0x4Data: wrong token");
        migrated = true;
        migratedAt = ctx.timestamp;
        migrationTotalRaised = ctx.totalRaised;
        migrationRemainingForSale = ctx.remainingForSale;
        emit PrivacyMigrationRecorded(token, ctx.totalRaised, ctx.remainingForSale);
    }

    function getPrivacyConfig()
        external
        view
        returns (
            uint64 commitEnd_,
            uint64 revealEnd_,
            bytes32 zkMerkleRoot_,
            uint256 maxPerParticipant_,
            address authorizedRouter_,
            address zkVerifier_
        )
    {
        return (commitEnd, revealEnd, zkMerkleRoot, maxPerParticipant, authorizedRouter, zkVerifier);
    }

    function getInitParams() external view returns (bytes memory) {
        return _initParams;
    }

    function moduleEncodeSchema() external pure override returns (ModuleEncodeSchema memory) {
        ParamDescriptor[] memory p = new ParamDescriptor[](6);
        p[0] = ParamDescriptor({
            name: "commitDuration",
            abiType: "uint64",
            decimals: 0,
            optional: false,
            title: "Sealed commit window (seconds)",
            defaultValue: "600",
            hint: "Plaintext buys are blocked during this window.",
            minValue: "1",
            maxValue: ""
        });
        p[1] = ParamDescriptor({
            name: "revealDuration",
            abiType: "uint64",
            decimals: 0,
            optional: false,
            title: "ZK reveal window (seconds)",
            defaultValue: "300",
            hint: "Uniform fair price settlement window.",
            minValue: "1",
            maxValue: ""
        });
        p[2] = ParamDescriptor({
            name: "zkMerkleRoot",
            abiType: "bytes32",
            decimals: 0,
            optional: true,
            title: "Poseidon Merkle Root (0x0 = public sealed launch)",
            defaultValue: "0x0000000000000000000000000000000000000000000000000000000000000000",
            hint: "Set non-zero to enforce Groth16 anonymous allowlist during reveal.",
            minValue: "",
            maxValue: ""
        });
        p[3] = ParamDescriptor({
            name: "maxPerParticipant",
            abiType: "uint256",
            decimals: 18,
            optional: false,
            title: "Max tokens per participant during fair launch",
            defaultValue: "15000000",
            hint: "Enforced per ZK nullifierHash (or per committer when public).",
            minValue: "1",
            maxValue: ""
        });
        p[4] = ParamDescriptor({
            name: "authorizedRouter",
            abiType: "address",
            decimals: 0,
            optional: false,
            title: "ZeroXFourRouter address",
            defaultValue: "",
            hint: "Only this router may settle commits during the Reveal window.",
            minValue: "",
            maxValue: ""
        });
        p[5] = ParamDescriptor({
            name: "zkVerifier",
            abiType: "address",
            decimals: 0,
            optional: true,
            title: "EligibilityGroth16Verifier address",
            defaultValue: "0x0000000000000000000000000000000000000000",
            hint: "Required when zkMerkleRoot is non-zero.",
            minValue: "",
            maxValue: ""
        });
        return ModuleEncodeSchema("customData", 1, p);
    }
}
