import type { TokenDetailResponse, TokenItem } from "./api";

// Only for idempotent market reads. An older response must not replace a
// newer selection, and a stalled fetch must not stall the next poll.
export function marketReader(timeoutMs = 20000) {
  let active: AbortController | undefined;
  function cancel() {
    active?.abort();
    active = undefined;
  }
  function begin() {
    cancel();
    const request = new AbortController();
    active = request;
    const timer = setTimeout(() => request.abort(), timeoutMs);
    return {
      signal: request.signal,
      current: () => active === request,
      finish() {
        clearTimeout(timer);
        request.abort(); // Release the sibling fetch if Promise.all rejected.
        if (active === request) active = undefined;
      },
    };
  }
  return { begin, cancel, busy: () => active !== undefined };
}

// A partial response or a different project's data cannot restore trading.
export function validMarketPage(page: {
  tokens: TokenItem[];
  blockTimestamp: number;
}) {
  return (
    Number.isSafeInteger(page?.blockTimestamp) &&
    page.blockTimestamp > 0 &&
    Array.isArray(page.tokens) &&
    page.tokens.every(
      (token) =>
        /^0x[0-9a-f]{40}$/i.test(token?.address) &&
        /^0x[0-9a-f]{40}$/i.test(token.creator) &&
        typeof token.name === "string" &&
        typeof token.symbol === "string" &&
        (token.privacy === null ||
          [0, 1, 2, 3].includes(token.privacy?.lifecyclePhase)),
    )
  );
}

export function validProject(detail: TokenDetailResponse, address: string) {
  return (
    validMarketPage({
      tokens: [detail?.token],
      blockTimestamp: detail?.blockTimestamp,
    }) &&
    detail.token.address.toLowerCase() === address.toLowerCase() &&
    Array.isArray(detail.activity) &&
    (detail.candles === undefined || Array.isArray(detail.candles))
  );
}
