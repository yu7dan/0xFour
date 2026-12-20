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
