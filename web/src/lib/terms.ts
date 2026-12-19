import { formatEther, parseEther } from "ethers/utils";
import type { TokenItem } from "./api";

function units(value: string) {
  if (
    value.length > 96 ||
    !/^\d*\.?\d{0,18}$/.test(value) ||
    !/[0-9]/.test(value)
  )
    return 0n;
  try {
    return parseEther(value);
  } catch {
    return 0n;
  }
}

// Do not send a sealed budget to a quote endpoint. At the floor, before
// fees and other orders, this is an upper bound, never a promised fill.
export function sealedTerms(
  input: string,
  minimum: string,
  tiers: readonly string[],
  token: TokenItem,
) {
  const spend = units(input);
  const bucket = spend > 0n ? (tiers.find((t) => units(t) >= spend) ?? "") : "";
  const price = units(token.initialPrice);
  const limit = units(token.privacy?.maxPerParticipant ?? "");
  const available = units(token.remainingForSale);
  const maxBuy = units(token.maxBuyAmount ?? token.remainingForSale);
  const minBuy = units(token.minPurchase ?? "0");
  const ceiling = [
    price ? (spend * 10n ** 18n) / price : 0n,
    limit,
    available,
    maxBuy,
  ].reduce((a, b) => (a < b ? a : b));
  const min = units(minimum);
  const tooSmall = !ceiling || (ceiling < minBuy && ceiling < available);
  return {
    bucket,
    ceiling,
    tooSmall,
    tooHigh: min > ceiling,
    low: min > 0n && min * 2n < ceiling,
    valid: !!bucket && !tooSmall && min > 0n && min <= ceiling,
    change: bucket ? formatEther(units(bucket) - spend) : "",
  };
}

export function durationSeconds(value: string, unit: number) {
  if (!/^\d+$/.test(value) || ![1, 60, 3600, 86400].includes(unit)) return 0;
  const seconds = Number(value) * unit;
  return Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 31536000
    ? seconds
    : 0;
}

export function revealCalendar(
  start: number,
  end: number,
  offset: number,
  now: number,
  uid: string,
  zh: boolean,
) {
  const stamp = (t: number) =>
    new Date(t * 1000).toISOString().replace(/[-:]/g, "").split(".")[0] + "Z";
  if (!/^[a-f0-9-]{36}$/i.test(uid) || !(end > start && end - offset > now))
    throw Error("Invalid reminder");
  const label = zh ? "0xFour 揭晓窗口" : "0xFour reveal window";
  // A second alert inside the window, never before the opening alert.
  const lead = Math.min(900, Math.floor((end - start) / 3));
  const lastCall = lead >= 60 && end - offset - lead > now;
  const alarm = (trigger: string, text: string) => [
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    "TRIGGER:" + trigger,
    "DESCRIPTION:" + text,
    "END:VALARM",
  ];
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//0xFour//Launch//EN",
    "BEGIN:VEVENT",
    "UID:" + uid + "@0xfour",
    "DTSTAMP:" + stamp(now),
    "DTSTART:" + stamp(start - offset),
    "DTEND:" + stamp(end - offset),
    "SUMMARY:" + label,
    "CLASS:PRIVATE",
    "TRANSP:TRANSPARENT",
    ...alarm("PT0S", label),
    ...(lastCall
      ? alarm(
          "PT" + (end - start - lead) + "S",
          zh ? "0xFour 揭晓即将截止" : "0xFour reveal closing soon",
        )
      : []),
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");
}
