import type { Hash } from "viem";
import type { ErrorCode, SdkError } from "./types.js";

export class SdkClientError extends Error implements SdkError {
  readonly code: ErrorCode;
  readonly retryable: boolean;
  readonly txHash?: Hash;
  readonly nonce?: number;

  constructor(
    code: ErrorCode,
    options?: {
      retryable?: boolean;
      txHash?: Hash;
      nonce?: number;
    }
  ) {
    // Strictly emit only error code and optional public tx locators — NEVER echo secrets or raw params.
    super(`0xFour SDK error: ${code}`);
    this.name = "SdkClientError";
    this.code = code;
    this.retryable = options?.retryable ?? defaultRetryable(code);
    if (options?.txHash) this.txHash = options.txHash;
    if (options?.nonce !== undefined) this.nonce = options.nonce;
  }

  toSdkError(): SdkError {
    const out: SdkError = { code: this.code, retryable: this.retryable };
    if (this.txHash) out.txHash = this.txHash;
    if (this.nonce !== undefined) out.nonce = this.nonce;
    return out;
  }
}

function defaultRetryable(code: ErrorCode): boolean {
  switch (code) {
    case "stale":
    case "rpcUnavailable":
    case "pendingUnknown":
    case "reorg":
    case "relayUnavailable":
    case "rateLimited":
    case "notReady":
      return true;
    default:
      return false;
  }
}

export function asSdkError(err: unknown, fallback: ErrorCode = "reverted"): SdkClientError {
  if (err instanceof SdkClientError) return err;
  if (isSdkErrorLike(err)) {
    return new SdkClientError(err.code, {
      retryable: err.retryable,
      txHash: err.txHash,
      nonce: err.nonce,
    });
  }
  const msg = err instanceof Error ? err.message : String(err ?? "");
  const lower = msg.toLowerCase();
  if (lower.includes("user rejected") || lower.includes("rejected the request") || lower.includes("action_rejected") || lower.includes("4001")) {
    return new SdkClientError("rejected", { retryable: false });
  }
  if (lower.includes("429") || lower.includes("rate limit")) {
    return new SdkClientError("rateLimited", { retryable: true });
  }
  if (lower.includes("abort") || lower.includes("cancel")) {
    return new SdkClientError("cancelled", { retryable: false });
  }
  if (lower.includes("timeout") || lower.includes("network") || lower.includes("econn") || lower.includes("fetch failed")) {
    return new SdkClientError("rpcUnavailable", { retryable: true });
  }
  if (lower.includes("alreadyspent") || lower.includes("already_spent") || lower.includes("nullifier_recipient_conflict") || lower.includes("conflict_other_recipient_won")) {
    return new SdkClientError("alreadySpent", { retryable: false });
  }
  if (lower.includes("invalidproof") || lower.includes("invalid_proof") || lower.includes("non_canonical_signal")) {
    return new SdkClientError("proof", { retryable: false });
  }
  if (lower.includes("notready") || lower.includes("not_ready") || lower.includes("notsettled")) {
    return new SdkClientError("notReady", { retryable: true });
  }
  if (lower.includes("unsaferecipient") || lower.includes("unsafe_recipient") || lower.includes("invalid_recipient")) {
    return new SdkClientError("unsafeRecipient", { retryable: false });
  }
  if (lower.includes("wrong_chain") || lower.includes("wrongchain")) {
    return new SdkClientError("wrongChain", { retryable: false });
  }
  if (
    lower.includes("wrong_pool") ||
    lower.includes("invalid_token") ||
    lower.includes("invalid_body") ||
    lower.includes("malformed_json") ||
    lower.includes("payload_too_large") ||
    lower.includes("nonzero_relayer_packed") ||
    lower.includes("zero_nullifier") ||
    lower.includes("invalid_signals_length") ||
    lower.includes("invalid_signal_integer")
  ) {
    return new SdkClientError("invalidInput", { retryable: false });
  }
  if (lower.includes("queue_full") || lower.includes("relay_unavailable") || lower.includes("relay_poll_timeout")) {
    return new SdkClientError("relayUnavailable", { retryable: true });
  }
  if (lower.includes("alreadyjoined")) {
    return new SdkClientError("alreadyJoined", { retryable: false });
  }
  if (lower.includes("launchfull")) {
    return new SdkClientError("full", { retryable: false });
  }
  if (lower.includes("notopen")) {
    return new SdkClientError("notOpen", { retryable: false });
  }
  if (lower.includes("minoutnotmet") || lower.includes("feecapexceeded")) {
    return new SdkClientError("priceLimit", { retryable: false });
  }
  if (lower.includes("norefunddue") || lower.includes("alreadyrefunded")) {
    return new SdkClientError("noRefund", { retryable: false });
  }
  return new SdkClientError(fallback);
}

function isSdkErrorLike(value: unknown): value is SdkError {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as SdkError).code === "string" &&
    typeof (value as SdkError).retryable === "boolean"
  );
}

export function assertNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new SdkClientError("cancelled", { retryable: false });
  }
}
