import { getAddress, isAddress, zeroAddress, type Address } from "viem";
import type { Hygiene } from "./types.js";

/**
 * Verbatim PRD §5.3 green-light disclosure templates.
 * Must NEVER be exaggerated to claim network-layer anonymity.
 */
export function formatGreenNoticeZh(block: bigint): string {
  return `截至区块 #${block.toString()}，在所检查的链上范围内未发现与原认购地址的直接关联（本检查不代表网络层绝对匿名；收币免 Gas，但日后从该地址转出/卖出仍需少量 BNB，切勿从原认购钱包转入 Gas）`;
}

export function formatGreenNoticeEn(block: bigint): string {
  return `As of block #${block.toString()}, no direct link to the original deposit address was found within the checked on-chain scope (this check does not guarantee network-layer anonymity; receiving tokens is gasless, but transferring or selling later requires a small amount of BNB — never fund gas from the original deposit wallet)`;
}

export interface HygieneEvaluationInput {
  recipientRaw: string;
  block: bigint;
  time: bigint;
  k: number;
  settledTime?: bigint;
  isSettled: boolean;
  depositors: ReadonlySet<string>;
  usedRecipients: ReadonlySet<string>;
  dangerousAddresses: ReadonlySet<string>;
  connectedWallet?: Address;
  sessionExposedAddresses?: ReadonlySet<string>;
  recipientNonce?: bigint;
  recipientNativeBalance?: bigint;
  recipientHasCode?: boolean;
  recipientErc20Activity?: boolean;
  directEdgeObserved?: boolean;
  sharedFunderObserved?: boolean;
  coverage: string[];
  unknown: string[];
}

/**
 * Pure deterministic evaluator implementing PRD §5.3 & Acceptance Gates RES-09.
 * Strict priority: Red > Amber > Green.
 * - Unknown / missing data NEVER overrides a confirmed Red condition.
 * - Connected wallet == fresh B (not in depositors) is Amber ("connected_wallet_disconnect_recommended"), NEVER Red.
 * - Green ONLY when all required checks completed cleanly (unknown.length === 0) and zero Red/Amber flags exist.
 */
export function evaluateHygiene(input: HygieneEvaluationInput): Hygiene {
  const redReasons: string[] = [];
  const amberReasons: string[] = [];
  const unknown = [...new Set(input.unknown)];
  const coverage = [...input.coverage];

  // 1. Address syntax, zero address, dangerous protocol addresses
  const validAddr = isAddress(input.recipientRaw);
  if (!validAddr) {
    redReasons.push("invalid_recipient");
  } else {
    const normalized = getAddress(input.recipientRaw).toLowerCase();
    if (normalized === zeroAddress) {
      redReasons.push("zero_address");
    }
    if (input.dangerousAddresses.has(normalized)) {
      redReasons.push("dangerous_protocol_address");
    }
    if (input.depositors.has(normalized)) {
      redReasons.push("recipient_is_depositor");
    }
    if (input.usedRecipients.has(normalized)) {
      redReasons.push("recipient_already_used_in_launch");
    }
    if (input.directEdgeObserved) {
      redReasons.push("direct_funding_edge_with_depositor");
    }

    // 2. Amber checks (risk warnings; allow informed proceed)
    if (input.recipientNonce !== undefined && input.recipientNonce > 0n) {
      amberReasons.push("recipient_nonzero_nonce");
    }
    if (input.recipientNativeBalance !== undefined && input.recipientNativeBalance > 0n) {
      amberReasons.push("recipient_nonzero_native_balance");
    }
    if (input.recipientHasCode) {
      amberReasons.push("recipient_is_contract");
    }
    if (input.recipientErc20Activity) {
      amberReasons.push("recipient_erc20_balance_or_history");
    }
    if (input.sharedFunderObserved) {
      amberReasons.push("shared_funding_source_observed");
    }

    // Special case: currently connected wallet == fresh B and NOT a depositor -> recommend disconnect (NOT Red)
    const connectedLower = input.connectedWallet ? input.connectedWallet.toLowerCase() : undefined;
    if (connectedLower && connectedLower === normalized && !input.depositors.has(normalized)) {
      amberReasons.push("connected_wallet_disconnect_recommended");
    }

    if (input.sessionExposedAddresses?.has(normalized)) {
      amberReasons.push("recipient_exposed_in_session");
    }
  }

  // Anonymity set size checks (k = N upper bound)
  if (input.k === 1) {
    amberReasons.push("single_ticket_no_anonymity");
  } else if (input.k < 3) {
    amberReasons.push("small_anonymity_set");
  }

  // Timing correlation check (< 600s after settlement)
  if (input.isSettled && input.settledTime !== undefined) {
    const elapsed = input.time >= input.settledTime ? input.time - input.settledTime : 0n;
    if (elapsed < 600n) {
      amberReasons.push("settled_under_600s");
    }
  } else if (!input.isSettled) {
    unknown.push("launch_not_settled");
  }

  // Missing/degraded/conflicting data prevents Green
  if (unknown.length > 0) {
    amberReasons.push("incomplete_or_degraded_data");
  }

  // Priority: Red > Amber > Green
  if (redReasons.length > 0) {
    return {
      light: "red",
      reasons: [...new Set([...redReasons, ...amberReasons])],
      block: input.block,
      time: input.time,
      k: input.k,
      coverage,
      unknown,
    };
  }

  if (amberReasons.length > 0) {
    return {
      light: "amber",
      reasons: [...new Set(amberReasons)],
      block: input.block,
      time: input.time,
      k: input.k,
      coverage,
      unknown,
    };
  }

  return {
    light: "green",
    reasons: [formatGreenNoticeZh(input.block)],
    block: input.block,
    time: input.time,
    k: input.k,
    coverage,
    unknown: [],
  };
}
