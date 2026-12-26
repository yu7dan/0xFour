/**
 * Pure BigInt BNB formatting/parsing helpers (zero viem runtime dependency inside widget).
 */
export function formatBnb(wei: bigint, maxDecimals = 4): string {
  const negative = wei < 0n;
  const abs = negative ? -wei : wei;
  const whole = abs / 10n ** 18n;
  const frac = (abs % 10n ** 18n).toString().padStart(18, "0").slice(0, maxDecimals).replace(/0+$/, "");
  const body = frac ? `${whole.toString()}.${frac}` : whole.toString();
  return negative ? `-${body}` : body;
}

export function parseBnb(input: string): bigint | undefined {
  const trimmed = input.trim();
  if (!/^\d+(\.\d{1,18})?$/.test(trimmed)) return undefined;
  const [wholeStr, fracStr = ""] = trimmed.split(".");
  const whole = BigInt(wholeStr!);
  const frac = BigInt(fracStr.padEnd(18, "0"));
  return whole * 10n ** 18n + frac;
}

export function formatTokenAmount(raw: bigint, decimals = 18): string {
  const unit = 10n ** BigInt(decimals);
  const whole = raw / unit;
  const frac = (raw % unit).toString().padStart(decimals, "0").slice(0, 4).replace(/0+$/, "");
  return frac ? `${whole.toString()}.${frac}` : whole.toString();
}

export function shortAddress(addr: string): string {
  if (addr.length < 12) return addr;
  return `${addr.slice(0, 6)}...${addr.slice(-4)}`;
}

export function formatTimeRemaining(targetSec: bigint, nowSec: bigint): string {
  const diff = targetSec > nowSec ? Number(targetSec - nowSec) : 0;
  const h = Math.floor(diff / 3600);
  const m = Math.floor((diff % 3600) / 60);
  const s = diff % 60;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}
