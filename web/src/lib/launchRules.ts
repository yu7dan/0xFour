import { parseEther, formatEther } from "ethers/utils";

export interface Economics {
  maxSupply: string;
  saleAmount: string;
  raiseAmount: string;
  fairPrice: string;
  sealedPct: string;
  maxPerUserPct: string;
}
const unit = 10n ** 18n;
const max = (1n << 256n) - 1n;

export function projectLinkInput(raw: string, prefix: "" | "x.com/" | "t.me/") {
  if (!raw.trim()) return "";
  let value = raw
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/^@/, "");
  if (/[\s\\]/.test(value) || value.includes("://")) throw Error("link");
  if (prefix) {
    if (prefix === "x.com/")
      value = value.replace(/^twitter\.com\//i, "x.com/");
    if (value.toLowerCase().startsWith(prefix))
      value = value.slice(prefix.length);
    if (
      !value ||
      value.includes("@") ||
      value.split("/")[0].includes(".") ||
      value.startsWith("/") ||
      /^[?#]/.test(value)
    )
      throw Error("link");
  }
  const url = new URL("https://" + prefix + value);
  if (
    !url.hostname.includes(".") ||
    url.username ||
    url.password ||
    url.hostname.endsWith(".") ||
    (prefix && (url.hostname !== prefix.slice(0, -1) || url.pathname === "/"))
  )
    throw Error("link");
  return url.href;
}

// The contract uses 18-decimal units, integer floors and a strict slope check.
// Match its arithmetic before creating metadata or requesting a signature.
export function launchRules(input: Economics, zh = false) {
  const l = (en: string, cn: string) => (zh ? cn : en);
  const invalid = (error: string) => ({
    error,
    sealedSupply: "0",
    maxPerParticipant: "0",
    fixedQuote: "0",
    endPrice: "0",
  });
  function units(s: string) {
    if (s.length > 96 || !/^(?:\d+\.?\d{0,18}|\.\d{1,18})$/.test(s))
      throw Error();
    const n = parseEther(s);
    if (n > max || n <= 0n) throw Error();
    return n;
  }
  try {
    const [supply, sale, raise, floor, share, cap] = [
      input.maxSupply,
      input.saleAmount,
      input.raiseAmount,
      input.fairPrice,
      input.sealedPct,
      input.maxPerUserPct,
    ].map(units);
    if (sale >= supply)
      return invalid(
        l(
          "Reserve some supply for the liquidity pool.",
          "公售量必须小于总供应量，需预留组池代币。",
        ),
      );
    if (
      share < 5n * unit ||
      share > 90n * unit ||
      cap < 5n * unit ||
      cap > 100n * unit
    )
      return invalid(
        l(
          "Use 5–90% for fixed supply and 5–100% for the participant cap.",
          "固定价占比范围为 5–90%，个人上限比例为 5–100%。",
        ),
      );
    if (raise < unit / 10n)
      return invalid(l("Raise at least 0.1 BNB.", "毕业目标至少为 0.1 BNB。"));
    // The studio intentionally allocates whole tokens for both limits.
    const fixed = (sale * share) / (100n * unit * unit);
    const per = (fixed * cap) / (100n * unit);
    if (per < 100n)
      return invalid(
        l(
          "Participant cap must cover the 100-token minimum.",
          "个人上限不能低于最低购买量 100 枚。",
        ),
      );
    const quote = fixed * floor;
    const twice = (2n * (raise - quote) * unit) / (sale - fixed * unit);
    if (
      quote >= raise ||
      twice <= 2n * floor ||
      twice > max ||
      2n * (raise - quote) > max ||
      2n * (twice - floor) > max
    )
      return invalid(
        l(
          "Check the target and lower the starting price for a rising curve.",
          "请核对募集目标并调低起始价，确保曲线递增。",
        ),
      );
    return {
      error: null,
      sealedSupply: String(fixed),
      maxPerParticipant: String(per),
      fixedQuote: formatEther(quote),
      endPrice: formatEther(twice - floor),
    };
  } catch {
    return invalid(
      l(
        "Use positive decimals with up to 18 places and no exponent.",
        "请填写正数，最多 18 位小数，不支持科学计数法。",
      ),
    );
  }
}
