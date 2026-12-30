import { isAddress, zeroAddress } from "viem";
import { protocolDestination } from "./privacyGuard.ts";

export const tags = [
  "Meme",
  "AI",
  "Defi",
  "Games",
  "Infra",
  "De-Sci",
  "Social",
  "Depin",
  "Charity",
  "Others",
] as const;
export const shares = [
  ["recipientRate", "收款钱包", "#d4ff4e"],
  ["divideRate", "持币分红", "#ab97ff"],
  ["burnRate", "销毁", "#ff996c"],
  ["liquidityRate", "流动性", "#5ccde2"],
  ["giggleCharityRate", "Giggle 慈善", "#ff86c1"],
] as const;
export type Allocation = Record<(typeof shares)[number][0], number>;
export const allocations = [
  ["全部给收款人", [100, 0, 0, 0, 0]],
  ["一半给持币人", [50, 50, 0, 0, 0]],
  ["全部给持币人", [0, 100, 0, 0, 0]],
  ["均分五项", [20, 20, 20, 20, 20]],
] as const;
export function split(values: readonly number[]): Allocation {
  return Object.fromEntries(shares.map(([key], i) => [key, values[i]])) as Allocation;
}
export type Tax = Allocation & {
  feeRate: number;
  feeRateSell: number;
  recipientAddress: string;
  minSharing: number;
};
export type LaunchSettings = { label: (typeof tags)[number]; feePlan: boolean; tax: Tax | null };
export const defaultTax: Tax = {
  feeRate: 1,
  feeRateSell: 1,
  ...split(allocations[2][1]),
  minSharing: 10000,
  recipientAddress: "",
};
export function total(t: Tax) {
  return shares.reduce((n, [key]) => n + t[key], 0);
}
export function taxProblem(t: Tax) {
  if (!t || ![t.feeRate, t.feeRateSell].every((v) => Number.isInteger(v) && v >= 1 && v <= 10))
    return "买税、卖税需分别填写 1 至 10 的整数。";
  if (shares.some(([key]) => !Number.isInteger(t[key]) || t[key] < 0 || t[key] > 100) || total(t) !== 100)
    return "各项须为整数，分配总计需为 100%。";
  if (
    t.divideRate > 0 &&
    (!Number.isSafeInteger(t.minSharing) || !/^[1-9]0{4,8}$/.test(String(t.minSharing)))
  )
    return "分红门槛请用 1 至 9 乘以整十次幂，范围为 1 万至 9 亿枚。";
  if (
    t.recipientRate > 0 &&
    (typeof t.recipientAddress !== "string" ||
      !isAddress(t.recipientAddress) ||
      t.recipientAddress === zeroAddress)
  )
    return "请填写能接收 BNB 的收款钱包地址。";
  if (t.recipientRate > 0 && protocolDestination(t.recipientAddress))
    return "不能将协议合约设为分税收款钱包，税款可能无法找回。";
  return "";
}
// Project only the supported fields, discarding inactive branches and unknown JSON keys.
export function taxPayload(t: Tax) {
  const problem = taxProblem(t);
  if (problem) throw new Error(problem);
  return {
    feeRate: t.feeRate,
    feeRateSell: t.feeRateSell,
    recipientRate: t.recipientRate,
    recipientAddress: t.recipientRate ? t.recipientAddress : "",
    divideRate: t.divideRate,
    minSharing: t.divideRate ? t.minSharing : 0,
    burnRate: t.burnRate,
    liquidityRate: t.liquidityRate,
    giggleCharityRate: t.giggleCharityRate,
    binanceCharityRate: 0,
  };
}

// Compare the full public BNB template word in createArg with the selected terms.
// Classic and TaxToken9 only. Reject other creator/quote flags and alternate layouts.
// See scripts/issue-fork.mjs and docs/tax-guide.md in four-meme-community/fourmeme-docs.
export function expectedTemplate(s: Pick<LaunchSettings, "tax" | "feePlan">) {
  if (typeof s.feePlan !== "boolean") throw Error();
  const anti = s.feePlan ? 1n << 86n : 0n;
  if (s.tax === null) return anti;
  const t = taxPayload(s.tax);
  const min = String(t.minSharing);
  const units = t.minSharing ? Number(min[0]) * 16 + (min.length - 1) : 0;
  return (
    anti |
    (9n << 10n) |
    (BigInt(t.giggleCharityRate) << 18n) |
    (BigInt(t.feeRate) << 32n) |
    (BigInt(t.feeRateSell) << 40n) |
    (BigInt(t.recipientRate) << 48n) |
    (BigInt(t.divideRate) << 55n) |
    (BigInt(t.burnRate) << 62n) |
    (BigInt(t.liquidityRate) << 69n) |
    (BigInt(units) << 76n) |
    (BigInt(t.recipientAddress || zeroAddress) << 96n)
  );
}
