import {
  decodeAbiParameters,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  isAddressEqual,
  isHex,
  parseAbi,
  parseAbiParameters,
  parseEther,
  parseEventLogs,
  type Address,
  type Hex,
  type TransactionReceipt,
  zeroAddress,
} from "viem";
import { manager, wbnb } from "./bsc.ts";
import { expectedTemplate, tags, taxProblem, type LaunchSettings } from "./launchSettings.ts";
export type Draft = LaunchSettings & {
  deboxUrl: string;
  name: string;
  symbol: string;
  desc: string;
  webUrl: string;
  twitterUrl: string;
  telegramUrl: string;
  preSale: string;
  logo: string;
};
export type Terms = { target: string; feeBuy: string; feeSell: string };
export class IssueError extends Error {}
export function sameFees(a: Terms | undefined, b: Terms | undefined) {
  return !!a && !!b && a.feeBuy === b.feeBuy && a.feeSell === b.feeSell;
}
export function needsFunding(balance: bigint | undefined, firstBuy: string, fee = 0n) {
  if (balance === undefined || !/^(0|[1-9]\d{0,2})(\.\d{1,18})?$/.test(firstBuy)) return false;
  return balance <= parseEther(firstBuy) + fee;
}
const validLink = (link: string, hosts?: string[]) => {
  if (!link) return true;
  try {
    const u = new URL(link);
    return (
      link.length <= 200 &&
      u.protocol === "https:" &&
      !u.username &&
      !u.password &&
      (!hosts || hosts.includes(u.hostname))
    );
  } catch {
    return false;
  }
};
export function validateDraft(d: Draft) {
  if (
    !d ||
    ["name", "symbol", "desc", "webUrl", "deboxUrl", "twitterUrl", "telegramUrl", "preSale", "logo"].some(
      (k) => typeof d[k as keyof Draft] !== "string",
    )
  )
    throw new IssueError("资料不完整。");
  if (
    !d.name.trim() ||
    !d.symbol.trim() ||
    !d.desc.trim() ||
    d.name.trim() !== d.name ||
    d.symbol.trim() !== d.symbol ||
    d.name.length > 48 ||
    d.symbol.length > 24 ||
    d.desc.length > 500 ||
    /[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/.test(d.name + d.symbol)
  )
    throw new IssueError("请填写名称、简称和简介，去掉首尾空格。");
  if (
    !validLink(d.webUrl) ||
    !validLink(d.twitterUrl, ["x.com", "www.x.com", "twitter.com", "www.twitter.com"]) ||
    !validLink(d.telegramUrl, ["t.me", "telegram.me", "telegram.org"]) ||
    !validLink(d.deboxUrl, ["debox.pro", "www.debox.pro", "m.debox.pro", "app.debox.pro"])
  )
    throw new IssueError("请检查网站、X、Telegram 和 DeBox 的 HTTPS 链接。");
  if (!tags.includes(d.label) || typeof d.feePlan !== "boolean")
    throw new IssueError("请选择有效分类和防狙击设置。");
  if (d.tax !== null) {
    const issue = taxProblem(d.tax);
    if (issue) throw new IssueError(issue);
  }
  if (!/^(0|[1-9]\d{0,2})(\.\d{1,18})?$/.test(d.preSale)) throw new IssueError("请输入有效的首购 BNB 金额。");
  if (d.logo.length > 1600000 || !/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/=]+$/.test(d.logo))
    throw new IssueError("请重新选择代币图片。");
}

export function firstDraftError(d: Draft): { fieldId: string; message: string } | null {
  if (d.tax !== null) {
    const issue = taxProblem(d.tax);
    if (issue) {
      const fieldId = d.tax.recipientRate > 0 && issue.includes("收款钱包") ? "tax-wallet" : "issue-tax";
      return { fieldId, message: issue };
    }
  }
  if (
    typeof d.logo !== "string" ||
    d.logo.length > 1600000 ||
    !/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/=]+$/.test(d.logo)
  )
    return { fieldId: "issue-logo", message: "请先选择代币图片。" };
  if (
    typeof d.name !== "string" ||
    !d.name.trim() ||
    d.name.trim() !== d.name ||
    d.name.length > 48 ||
    /[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/.test(d.name)
  )
    return { fieldId: "issue-name", message: "请填写代币名称，去掉首尾空格。" };
  if (
    typeof d.symbol !== "string" ||
    !d.symbol.trim() ||
    d.symbol.trim() !== d.symbol ||
    d.symbol.length > 24 ||
    /[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/.test(d.symbol)
  )
    return { fieldId: "issue-symbol", message: "请填写代币简称，去掉首尾空格。" };
  if (typeof d.desc !== "string" || !d.desc.trim() || d.desc.length > 500)
    return { fieldId: "issue-desc", message: "请填写代币简介（500 字符以内）。" };
  if (!validLink(d.webUrl)) return { fieldId: "issue-webUrl", message: "官方网站请填写有效的 HTTPS 链接。" };
  if (!validLink(d.twitterUrl, ["x.com", "www.x.com", "twitter.com", "www.twitter.com"]))
    return { fieldId: "issue-twitterUrl", message: "X / Twitter 请填写有效的 HTTPS 链接。" };
  if (!validLink(d.telegramUrl, ["t.me", "telegram.me", "telegram.org"]))
    return { fieldId: "issue-telegramUrl", message: "Telegram 请填写有效的 HTTPS 链接。" };
  if (!validLink(d.deboxUrl, ["debox.pro", "www.debox.pro", "m.debox.pro", "app.debox.pro"]))
    return { fieldId: "issue-deboxUrl", message: "DeBox 请填写有效的 HTTPS 链接。" };
  if (!tags.includes(d.label) || typeof d.feePlan !== "boolean")
    return { fieldId: "issue-settings", message: "请选择有效分类和防狙击设置。" };
  if (typeof d.preSale !== "string" || !/^(0|[1-9]\d{0,2})(\.\d{1,18})?$/.test(d.preSale))
    return { fieldId: "issue-preSale", message: "请输入有效的首购 BNB 金额。" };
  return null;
}
export function publishedPlan(data: unknown) {
  const rows = Array.isArray(data) ? data : [];
  const found = rows.filter(
    (r) =>
      r?.symbol === "BNB" &&
      r.nativeSymbol === "BNB" &&
      (r.networkCode === "BSC" || r.networkCode === 0 || r.networkCode === "0") &&
      r.status === "PUBLISH" &&
      r.platform === "MEME" &&
      r.symbolAddress?.toLowerCase() === wbnb.toLowerCase() &&
      r.isRwa !== true,
  );
  const p = found[0];
  if (
    found.length !== 1 ||
    String(p.deployCost) !== "0" ||
    String(p.totalAmount) !== "1000000000" ||
    String(p.saleRate) !== "0.8" ||
    String(p.minTradeFee) !== "0" ||
    ![p.buyFee, p.sellFee, p.totalBAmount].every((n) => /^\d+(\.\d{1,18})?$/.test(String(n))) ||
    Number(p.totalBAmount) <= 0 ||
    Number(p.buyFee) > 1 ||
    Number(p.sellFee) > 1
  )
    throw new IssueError("官方 BNB 模板已变化，请稍后重试。");
  const terms: Terms = {
    target: String(p.totalBAmount),
    feeBuy: String(p.buyFee),
    feeSell: String(p.sellFee),
  };
  return { plan: p, terms };
}
// Preview-only public terms. No wallet, user session or draft is sent to Four.meme.
export async function previewTerms(signal: AbortSignal): Promise<Terms> {
  const response = await fetch("https://four.meme/meme-api/v1/public/config", {
    method: "GET",
    credentials: "omit",
    referrerPolicy: "no-referrer",
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
  });
  if (!response.ok) throw new IssueError("暂时无法获取公开发行模板");
  const json = await response.json();
  if (String(json?.code) !== "0") throw new IssueError("公开发行模板暂不可用");
  return publishedPlan(json.data).terms;
}

export function loginMessage(nonce: string) {
  if (typeof nonce !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(nonce))
    throw new IssueError("Four.meme 登录请求无效。");
  return "You are sign in Meme " + nonce;
}
const createAbi = parseAbi([
  "function createToken(bytes args,bytes signature) payable",
  "event TokenCreate(address creator,address token,uint256 requestId,string name,string symbol,uint256 totalSupply,uint256 launchTime,uint256 launchFee)",
]);
const shape = parseAbiParameters(
  "(uint256,bytes32,string,string,uint256,uint256,uint256,uint256,bytes32,uint256,uint256,uint256,uint256,uint256,uint256,uint256)",
);
const supply = parseEther("1000000000");
export function creationCall(
  d: Pick<Draft, "name" | "symbol" | "preSale" | "tax" | "feePlan">,
  terms: Terms,
  reply: { createArg: Hex; signature: Hex },
) {
  try {
    const { createArg, signature } = reply;
    if (!isHex(signature) || signature.length !== 132 || !isHex(createArg) || createArg.length > 4096)
      throw Error();
    const [args] = decodeAbiParameters(shape, createArg);
    const value = parseEther(d.preSale);
    if (
      encodeAbiParameters(shape, [args]) !== createArg.toLowerCase() ||
      !args[0] ||
      args[2] !== d.name ||
      args[3] !== d.symbol ||
      args[4] !== supply ||
      args[5] !== (supply * 8n) / 10n ||
      BigInt(args[8]) !== expectedTemplate(d) ||
      args[9] !== parseEther(terms.target) ||
      args[10] !== value ||
      [6, 7, 11, 12, 13, 15].some((i) => args[i] !== 0n)
    )
      throw Error();
    return {
      data: encodeFunctionData({ abi: createAbi, functionName: "createToken", args: [createArg, signature] }),
      value,
      requestId: String(args[0]),
    };
  } catch {
    throw new IssueError("官方签发结果与代币、税费或 BNB 设置不匹配，已停止提交。");
  }
}
export function issuedToken(receipt: TransactionReceipt, account: Address, requestId: string) {
  if (
    receipt.status !== "success" ||
    !receipt.to ||
    !isAddressEqual(receipt.to, manager) ||
    !isAddressEqual(receipt.from, account)
  )
    return;
  const found = parseEventLogs({ abi: createAbi, eventName: "TokenCreate", logs: receipt.logs }).filter(
    (l) =>
      isAddressEqual(l.address, manager) &&
      isAddressEqual(l.args.creator, account) &&
      String(l.args.requestId) === requestId &&
      l.args.totalSupply === supply &&
      l.args.launchFee === 0n &&
      l.args.token !== zeroAddress,
  );
  if (found.length === 1) return getAddress(found[0]!.args.token);
}
