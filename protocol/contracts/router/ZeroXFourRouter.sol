// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/security/ReentrancyGuard.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {IOpenFourCore} from "../interfaces/IOpenFourCore.sol";
import {IOpenFourToken} from "../interfaces/IOpenFourToken.sol";
import {IOpenFourVault} from "../interfaces/IOpenFourVault.sol";
import {ZeroXFourTypes} from "../libraries/ZeroXFourTypes.sol";

interface IWrappedNativeRefund {
    function deposit() external payable;
}

interface IZeroXFourPrivacyWindow {
    function commitEnd() external view returns (uint64);
    function revealEnd() external view returns (uint64);
}

interface IPancakeV2RouterMinimal {
    function swapExactTokensForETHSupportingFeeOnTransferTokens(
        uint256 amountIn,
        uint256 amountOutMin,
        address[] calldata path,
        address to,
        uint256 deadline
    ) external;
}

/// @title ZeroXFourRouter
/// @notice Peripheral privacy router & gasless EIP-712 Stealth Vault for 0xFour on OpenFour:
///         1) Escrows standardized native BNB deposit buckets + commitment hashes during Commit Window.
///         2) Enforces strict Reveal Window [commitEnd, revealEnd), verifies commitment preimages +
///            optional Groth16 ZK proofs via OpenFourCore, refunds unused BNB, and credits tokens to
///            either the gasless Stealth Vault (when stealthRecipient != committer) or direct EOA.
///         3) Refunds expired unrevealed commitments after Reveal Window minus the current timeout fee.
///         4) Supports optional Open Curve stealth buys into the gasless Stealth Vault.
///         5) Supports 1-tx atomic gasless EIP-712 Stealth Exit (`stealthExit`) from 0-BNB stealth keys:
///            sells via OpenFourCore (Open Curve) OR PancakeSwap V2 (Graduated), or withdraws raw ERC-20,
///            delivering net native BNB to a specified `payoutRecipient` visible on chain.
contract ZeroXFourRouter is ReentrancyGuard, Ownable, EIP712 {
    using SafeERC20 for IERC20;

    enum CommitStatus {
        None,
        Pending,
        Revealed,
        Refunded
    }

    struct Commitment {
        address committer;
        address token;
        bytes32 commitHash;
        uint256 bucketAmount;
        uint64 committedAt;
        CommitStatus status;
    }

    struct StealthExitOrder {
        address token;
        address stealthOwner;
        uint256 amount;
        uint256 minBnbOut;
        address payoutRecipient;
        uint16 relayerFeeBps;
        uint256 nonce;
        uint256 deadline;
        bool withdrawRawTokens;
    }

    bytes32 public constant STEALTH_EXIT_TYPEHASH = keccak256(
        "StealthExitOrder(address token,address stealthOwner,uint256 amount,uint256 minBnbOut,address payoutRecipient,uint16 relayerFeeBps,uint256 nonce,uint256 deadline,bool withdrawRawTokens)"
    );

    address internal constant BSC_V2_ROUTER = 0x10ED43C718714eb63d5aA57B78B54704E256024E;
    address internal constant BSC_TESTNET_V2_ROUTER = 0xD99D1c33F9fC3444f8101754aBC46c52416550D1;

    uint16 public constant MAX_PENALTY_BPS = 1000; // 10% ceiling
    uint16 public constant MAX_RELAYER_FEE_BPS = 200; // 2% max relayer fee ceiling
    uint16 public constant BPS_DENOMINATOR = 10_000;

    address public immutable fourCore;
    address public treasury;
    uint16 public timeoutPenaltyBps = 200; // 2% griefing deterrence on expired unrevealed commits

    mapping(uint256 => bool) public allowedBuckets;
    mapping(address => uint256) public nonces;
    mapping(bytes32 => Commitment) public commitments;

    /// @notice Gasless Stealth Vault custody balances: token => stealthOwner => tokenBalance
    mapping(address => mapping(address => uint256)) public stealthBalances;
    /// @notice EIP-712 replay-protection nonces per stealthOwner key
    mapping(address => uint256) public stealthNonces;

    event RefundWrapped(
        address indexed token, bytes32 indexed commitId, address indexed recipient,
        address wrappedNative, uint256 amount, bool isPenalty
    );
    event BucketUpdated(uint256 amount, bool allowed);
    event TimeoutPenaltyUpdated(uint16 bps, address treasury);
    event SealedCommitted(address indexed token, bytes32 indexed commitId, bytes32 commitHash, uint256 bucketAmount);
    event SealedRevealed(
        address indexed token,
        bytes32 indexed commitId,
        address indexed stealthRecipient,
        uint256 quoteSpent,
        uint256 tokensBought,
        uint256 quoteRefunded
    );
    event ExpiredCommitmentRefunded(
        address indexed token,
        bytes32 indexed commitId,
        address indexed committer,
        uint256 refundedAmount,
        uint256 penaltyAmount
    );
    /// @notice ERC-5564 style stealth announcement for client-side wallet scanning & Viewing Key export.
    event StealthAnnouncement(
        address indexed token,
        address indexed stealthRecipient,
        bytes ephemeralPubKey,
        bytes1 indexed viewTag,
        uint256 tokenAmount
    );
    event StealthExited(
        address indexed token,
        address indexed stealthOwner,
        address indexed payoutRecipient,
        uint256 tokenAmount,
        uint256 bnbOut,
        uint256 relayerFee,
        bool withdrewRawTokens
    );

    constructor(address fourCore_, address treasury_) EIP712("ZeroXFourRouter", "1") {
        require(fourCore_ != address(0) && treasury_ != address(0), "0x4Router: zero address");
        fourCore = fourCore_;
        treasury = treasury_;

        // Standardized native BNB deposit buckets (testnet-friendly + mainnet tiers)
        allowedBuckets[0.01 ether] = true;
        allowedBuckets[0.05 ether] = true;
        allowedBuckets[0.1 ether] = true;
        allowedBuckets[0.5 ether] = true;
        allowedBuckets[1 ether] = true;
        allowedBuckets[2 ether] = true;
    }

    receive() external payable {}

    // Only called from nonReentrant settlement paths. A contract recipient may
    // reject native currency. Preserve the payee and amount using Core's wrapper.
    function _refund(address token, bytes32 id, address payee, uint256 amount, bool isPenalty) private {
        if (amount == 0) return;
        (bool sent,) = payable(payee).call{value: amount, gas: 50_000}("");
        if (sent) return;

        address wrapped = IOpenFourCore(fourCore).wrappedNative();
        IERC20 asset = IERC20(wrapped);
        uint256 beforeDeposit = asset.balanceOf(address(this));
        IWrappedNativeRefund(wrapped).deposit{value: amount}();
        require(asset.balanceOf(address(this)) == beforeDeposit + amount, "0x4Router: wrap mismatch");
        uint256 beforeTransfer = asset.balanceOf(payee);
        asset.safeTransfer(payee, amount);
        require(asset.balanceOf(payee) == beforeTransfer + amount, "0x4Router: refund mismatch");
        emit RefundWrapped(token, id, payee, wrapped, amount, isPenalty);
    }

    function setAllowedBucket(uint256 amount, bool allowed) external onlyOwner {
        require(amount > 0, "0x4Router: zero bucket");
        allowedBuckets[amount] = allowed;
        emit BucketUpdated(amount, allowed);
    }

    function setTimeoutPenalty(uint16 bps, address treasury_) external onlyOwner {
        require(bps <= MAX_PENALTY_BPS, "0x4Router: penalty too high");
        require(treasury_ != address(0), "0x4Router: zero treasury");
        timeoutPenaltyBps = bps;
        treasury = treasury_;
        emit TimeoutPenaltyUpdated(bps, treasury_);
    }

    /// @notice Deterministic commitment hash helper shared across contracts, backend, and frontend.
    function computeCommitHash(
        address token,
        address stealthRecipient,
        uint256 actualSpend,
        uint256 minTokensOut,
        bytes32 salt
    ) public pure returns (bytes32) {
        return keccak256(abi.encode(token, stealthRecipient, actualSpend, minTokensOut, salt));
    }

    /// @notice Phase 1: Submit a blinded commitment with a standardized native BNB deposit bucket.
    function commitOrder(address token, bytes32 commitHash) external payable nonReentrant returns (bytes32 commitId) {
        require(token != address(0) && commitHash != bytes32(0), "0x4Router: invalid input");
        require(allowedBuckets[msg.value], "0x4Router: non-standard bucket");

        address customData = IOpenFourToken(token).customData();
        require(customData != address(0), "0x4Router: not a 0xFour token");
        require(block.timestamp < IZeroXFourPrivacyWindow(customData).commitEnd(), "0x4Router: commit closed");

        uint256 nonce = nonces[msg.sender]++;
        commitId = keccak256(abi.encode(token, msg.sender, commitHash, nonce));

        commitments[commitId] = Commitment({
            committer: msg.sender,
            token: token,
            commitHash: commitHash,
            bucketAmount: msg.value,
            committedAt: uint64(block.timestamp),
            status: CommitStatus.Pending
        });

        emit SealedCommitted(token, commitId, commitHash, msg.value);
    }

    /// @notice Phase 2: Reveal commitment + optional Groth16 ZK proof, execute fair-floor buy via OpenFourCore,
    ///         credit tokens to the gasless Stealth Vault (or direct EOA if non-stealth), and refund unused BNB.
    function revealAndBuy(
        bytes32 commitId,
        address stealthRecipient,
        uint256 actualSpend,
        uint256 minTokensOut,
        bytes32 salt,
        ZeroXFourTypes.ZkProof calldata zk,
        bytes calldata ephemeralPubKey,
        bytes1 viewTag
    ) external nonReentrant returns (uint256 tokensBought) {
        Commitment storage c = commitments[commitId];
        require(c.status == CommitStatus.Pending, "0x4Router: not pending");
        require(stealthRecipient != address(0), "0x4Router: zero stealthRecipient");
        require(actualSpend > 0 && actualSpend <= c.bucketAmount, "0x4Router: invalid actualSpend");

        // Enforce strict Reveal Window [commitEnd, revealEnd) so expired commits cannot bypass 2% penalty or ZK gate
        address customData = IOpenFourToken(c.token).customData();
        require(customData != address(0), "0x4Router: not a 0xFour token");
        require(
            block.timestamp >= IZeroXFourPrivacyWindow(customData).commitEnd()
                && block.timestamp < IZeroXFourPrivacyWindow(customData).revealEnd(),
            "0x4Router: reveal window closed"
        );

        bytes32 expectedHash = computeCommitHash(c.token, stealthRecipient, actualSpend, minTokensOut, salt);
        require(expectedHash == c.commitHash, "0x4Router: hash mismatch");

        c.status = CommitStatus.Revealed;

        bytes memory coreProof = abi.encode(
            ZeroXFourTypes.RevealProof({
                commitId: commitId,
                committer: c.committer,
                stealthRecipient: stealthRecipient,
                nullifierHash: zk.nullifierHash,
                pA: zk.pA,
                pB: zk.pB,
                pC: zk.pC
            })
        );

        uint256 ethBefore = address(this).balance;
        uint256 tokBefore = IERC20(c.token).balanceOf(address(this));

        IOpenFourCore(fourCore).buyByBudget{value: actualSpend}(c.token, actualSpend, minTokensOut, 0, coreProof);

        tokensBought = IERC20(c.token).balanceOf(address(this)) - tokBefore;
        uint256 ethUsed = ethBefore - address(this).balance;
        require(tokensBought >= minTokensOut && tokensBought > 0, "0x4Router: zero tokens");
        require(ethUsed <= c.bucketAmount, "0x4Router: overspent");

        // Stealth addresses (different from committer) use the gasless EIP-712 Stealth Vault so 0-BNB keys can exit cleanly!
        if (stealthRecipient != c.committer) {
            stealthBalances[c.token][stealthRecipient] += tokensBought;
        } else {
            IERC20(c.token).safeTransfer(stealthRecipient, tokensBought);
        }

        uint256 refund = c.bucketAmount - ethUsed;
        _refund(c.token, commitId, c.committer, refund, false);

        emit StealthAnnouncement(c.token, stealthRecipient, ephemeralPubKey, viewTag, tokensBought);
        emit SealedRevealed(c.token, commitId, stealthRecipient, ethUsed, tokensBought, refund);
    }

    /// @notice Reclaim an expired unrevealed commitment after Reveal Window ends (minus anti-griefing fee).
    function refundExpiredCommitment(bytes32 commitId) external nonReentrant {
        Commitment storage c = commitments[commitId];
        require(c.status == CommitStatus.Pending, "0x4Router: not pending");

        address customData = IOpenFourToken(c.token).customData();
        require(block.timestamp >= IZeroXFourPrivacyWindow(customData).revealEnd(), "0x4Router: reveal not ended");

        c.status = CommitStatus.Refunded;

        uint256 penalty = (c.bucketAmount * timeoutPenaltyBps) / BPS_DENOMINATOR;
        uint256 refund = c.bucketAmount - penalty;

        _refund(c.token, commitId, treasury, penalty, true);
        _refund(c.token, commitId, c.committer, refund, false);

        emit ExpiredCommitmentRefunded(c.token, commitId, c.committer, refund, penalty);
    }

    /// @notice Phase 3 (Open Curve): Optional stealth buy that routes native BNB through OpenFourCore
    ///         and credits tokens to the gasless Stealth Vault for `stealthRecipient`.
    function stealthBuy(
        address token,
        address stealthRecipient,
        uint256 minTokensOut,
        bytes calldata ephemeralPubKey,
        bytes1 viewTag
    ) external payable nonReentrant returns (uint256 tokensBought) {
        require(token != address(0) && stealthRecipient != address(0), "0x4Router: zero address");
        require(msg.value > 0, "0x4Router: zero value");

        uint256 ethBefore = address(this).balance;
        uint256 tokBefore = IERC20(token).balanceOf(address(this));

        IOpenFourCore(fourCore).buyByBudget{value: msg.value}(token, msg.value, minTokensOut, 0, "");

        tokensBought = IERC20(token).balanceOf(address(this)) - tokBefore;
        uint256 ethUsed = ethBefore - address(this).balance;
        require(tokensBought >= minTokensOut && tokensBought > 0, "0x4Router: zero tokens");

        if (stealthRecipient != msg.sender) {
            stealthBalances[token][stealthRecipient] += tokensBought;
        } else {
            IERC20(token).safeTransfer(stealthRecipient, tokensBought);
        }

        uint256 refund = msg.value - ethUsed;
        _refund(token, bytes32(0), msg.sender, refund, false);

        emit StealthAnnouncement(token, stealthRecipient, ephemeralPubKey, viewTag, tokensBought);
    }

    /// @notice Gasless EIP-712 Stealth Exit: allows a 0-BNB stealth key to atomically sell its vaulted tokens
    ///         for native BNB (via OpenFourCore during Open Curve OR PancakeSwap V2 after Graduation),
    ///         or withdraw raw ERC-20 tokens, to any chosen `payoutRecipient`.
    function stealthExit(StealthExitOrder calldata order, bytes calldata signature)
        external
        nonReentrant
        returns (uint256 netBnbOut)
    {
        require(block.timestamp <= order.deadline, "0x4Router: expired");
        require(order.token != address(0) && order.stealthOwner != address(0) && order.payoutRecipient != address(0), "0x4Router: zero address");
        require(order.amount > 0, "0x4Router: zero amount");
        require(order.relayerFeeBps <= MAX_RELAYER_FEE_BPS, "0x4Router: relayer fee too high");
        require(order.nonce == stealthNonces[order.stealthOwner], "0x4Router: bad nonce");
        require(stealthBalances[order.token][order.stealthOwner] >= order.amount, "0x4Router: insufficient stealth balance");

        bytes32 structHash = keccak256(
            abi.encode(
                STEALTH_EXIT_TYPEHASH,
                order.token,
                order.stealthOwner,
                order.amount,
                order.minBnbOut,
                order.payoutRecipient,
                order.relayerFeeBps,
                order.nonce,
                order.deadline,
                order.withdrawRawTokens
            )
        );
        address recovered = ECDSA.recover(_hashTypedDataV4(structHash), signature);
        require(recovered == order.stealthOwner, "0x4Router: invalid signature");

        stealthNonces[order.stealthOwner] += 1;
        stealthBalances[order.token][order.stealthOwner] -= order.amount;

        if (order.withdrawRawTokens) {
            IERC20(order.token).safeTransfer(order.payoutRecipient, order.amount);
            emit StealthExited(order.token, order.stealthOwner, order.payoutRecipient, order.amount, 0, 0, true);
            return 0;
        }

        uint256 bnbBefore = address(this).balance;
        uint8 vaultPhase = _getVaultPhase(order.token);

        if (vaultPhase == 3) {
            // Post-graduation: atomically swap on PancakeSwap V2 for native BNB
            address pcsRouter = _resolvePcsRouter();
            require(pcsRouter != address(0) && pcsRouter.code.length > 0, "0x4Router: no pcs router");
            IERC20(order.token).safeApprove(pcsRouter, 0);
            IERC20(order.token).safeApprove(pcsRouter, order.amount);

            address[] memory path = new address[](2);
            path[0] = order.token;
            path[1] = IOpenFourCore(fourCore).wrappedNative();

            IPancakeV2RouterMinimal(pcsRouter).swapExactTokensForETHSupportingFeeOnTransferTokens(
                order.amount,
                order.minBnbOut,
                path,
                address(this),
                order.deadline
            );
        } else {
            // Open Curve: atomically sell via OpenFourCore for native BNB
            IERC20(order.token).safeApprove(fourCore, 0);
            IERC20(order.token).safeApprove(fourCore, order.amount);
            IOpenFourCore(fourCore).sell(order.token, order.amount, order.minBnbOut, 0, "");
        }

        uint256 bnbReceived = address(this).balance - bnbBefore;
        require(bnbReceived >= order.minBnbOut && bnbReceived > 0, "0x4Router: slippage");

        uint256 relayerFee = (bnbReceived * order.relayerFeeBps) / BPS_DENOMINATOR;
        netBnbOut = bnbReceived - relayerFee;

        if (relayerFee > 0) {
            (bool fSent,) = payable(msg.sender).call{value: relayerFee}("");
            require(fSent, "0x4Router: relayer fee failed");
        }
        if (netBnbOut > 0) {
            (bool pSent,) = payable(order.payoutRecipient).call{value: netBnbOut}("");
            require(pSent, "0x4Router: payout failed");
        }

        emit StealthExited(order.token, order.stealthOwner, order.payoutRecipient, order.amount, netBnbOut, relayerFee, false);
    }

    function _getVaultPhase(address token) internal view returns (uint8) {
        address vault = IOpenFourToken(token).vault();
        if (vault == address(0)) return 0;
        (bool ok, bytes memory data) = vault.staticcall(abi.encodeWithSelector(IOpenFourVault.phase.selector));
        if (!ok || data.length < 32) return 0;
        return abi.decode(data, (uint8));
    }

    function _resolvePcsRouter() internal view returns (address) {
        if (block.chainid == 56) return BSC_V2_ROUTER;
        if (block.chainid == 97 || block.chainid == 31337) return BSC_TESTNET_V2_ROUTER;
        return address(0);
    }
}
