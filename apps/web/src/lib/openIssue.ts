import {
  decodeAbiParameters,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  isAddress,
  isAddressEqual,
  parseAbi,
  parseAbiParameters,
  parseEther,
  parseEventLogs,
  zeroAddress,
  type Address,
  type Hex,
  type TransactionReceipt,
} from "viem";
import { core, openEvents, wbnb } from "./bsc.ts";
import { IssueError, type Draft } from "./issue.ts";

// Four.meme's Creator Incentives BNB template. Its module schemas need no user data.
export const creatorPreset = 1778027615724;
export const creatorTags =
  "0x012c0f2150329e0047287a6b22fdc84dd2d4ea8aaaf7bafef8f4412cc23dbe8d045cb16266c7e6aed437d2350f0b6e04f00000000000000000";
export const emptyModuleParams = {
  tokenParams: "0x",
  vaultParams: "0x",
  curveParams: "0x",
  tradeParams: "0x",
  migrateParams: "0x",
  customDataParams: "0x",
} as const;
export type OpenIssueTerms = {
  presetId: number;
  supply: string;
  sale: string;
  target: string;
  createFee: string;
};
// The target may update with BNB pricing. The final quoted target is verified against the signed call.
export function sameOpenSettings(a: OpenIssueTerms | undefined, b: OpenIssueTerms) {
  return a?.presetId === b.presetId && a.supply === b.supply && a.sale === b.sale && a.createFee === b.createFee;
}
export function openIssueTerms(catalog: unknown, config: unknown): OpenIssueTerms {
  if (
    !Array.isArray(catalog) ||
    !catalog.some((t) => Number(t?.id) === creatorPreset && ["PUBLISHED", "PUBLISH"].includes(t.status)) ||
    !Array.isArray(config)
  ) throw new IssueError("Four.meme 暂未开放 OpenFour 创作者激励模板。");
  const rows = config.filter((p) => p?.symbol === "BNB" && isAddress(p.symbolAddress) && isAddressEqual(p.symbolAddress, wbnb));
  const plan = rows[0];
  if (rows.length !== 1 || Number(plan.decimals) !== 18)
    throw new IssueError("OpenFour 模板的 BNB 募集设置暂不可用。");
  const supply = String(plan.totalSupply), sale = String(plan.saleAmount);
  const target = String(plan.raisedAmount), createFee = String(plan.createFee);
  if (
    ![supply, sale, target, createFee].every((s) => /^(0|[1-9]\d{0,18})(\.\d{1,18})?$/.test(s)) ||
    parseEther(sale) <= 0n || parseEther(sale) >= parseEther(supply) || parseEther(target) <= 0n
  ) throw new IssueError("OpenFour 模板供应量或费用格式无效。");
  return { presetId: creatorPreset, supply, sale, target, createFee };
}

const abi = parseAbi(["function createToken(bytes args, bytes signature) payable"]);
const shape = parseAbiParameters(
  "(uint256 requestId, uint256 presetId, uint256 validTimestamp, uint256 createFee, uint256 presaleQuote, bool antiSniperEnabled, address partner, (string name, string symbol, string tokenUri, uint256 maxSupply, uint256 saleAmount, uint256 raiseAmount, address quoteAsset, bytes32 tokenSalt, bytes tokenParams, bytes vaultParams, bytes curveParams, bytes tradeParams, bytes migrateParams, bytes customDataParams) initParams)",
);
export function openCreationCall(
  draft: Pick<Draft, "name" | "symbol" | "preSale" | "feePlan" | "tax">,
  terms: OpenIssueTerms,
  reply: { createArg: Hex; signature: Hex },
) {
  const { createArg, signature } = reply;
  let args;
  try {
    if (!/^0x[\da-f]{130}$/i.test(signature) || !/^0x(?:[\da-f]{2}){1,4096}$/i.test(createArg)) throw Error();
    [args] = decodeAbiParameters(shape, createArg);
    if (encodeAbiParameters(shape, [args]) !== createArg.toLowerCase()) throw Error();
  } catch {
    throw new IssueError("OpenFour 签发参数的格式无效。");
  }
  const p = args.initParams;
  if (!args.requestId || !args.validTimestamp || terms.presetId !== creatorPreset || args.presetId !== BigInt(creatorPreset))
    throw new IssueError("OpenFour 签发的模板或请求标识不匹配。");
  if (args.createFee !== parseEther(terms.createFee) || args.presaleQuote !== parseEther(draft.preSale))
    throw new IssueError("OpenFour 签发的发行费或首购预算不匹配。");
  if (p.raiseAmount !== parseEther(terms.target))
    throw new IssueError("OpenFour 毕业目标已更新，请重新核对。");
  if (p.name !== draft.name || p.symbol !== draft.symbol || p.maxSupply !== parseEther(terms.supply) || p.saleAmount !== parseEther(terms.sale))
    throw new IssueError("OpenFour 签发的名称、简称或供应量不匹配。");
  if (!isAddressEqual(p.quoteAsset, wbnb) || args.antiSniperEnabled !== draft.feePlan || args.partner !== zeroAddress || draft.tax !== null)
    throw new IssueError("OpenFour 签发的募集币种、防狙击或合作方设置不匹配。");
  if ((Object.keys(emptyModuleParams) as (keyof typeof emptyModuleParams)[]).some((key) => p[key] !== "0x"))
    throw new IssueError("OpenFour 签发的模块参数不匹配。");
  return {
    engine: "OpenFour" as const,
    requestId: String(args.requestId),
    data: encodeFunctionData({ abi, functionName: "createToken", args: [createArg, signature] }),
    value: args.createFee + args.presaleQuote,
  };
}

export function issuedOpenToken(receipt: TransactionReceipt, account: Address, requestId: string) {
  if (receipt.status !== "success" || !receipt.to || !isAddressEqual(receipt.to, core) || !isAddressEqual(receipt.from, account)) return;
  const matches = parseEventLogs({ abi: openEvents, logs: receipt.logs, eventName: "TokenCreated" })
    .filter(({ address, args }) =>
      isAddressEqual(address, core) && typeof args.creator === "string" && typeof args.token === "string" &&
      typeof args.quoteAsset === "string" && isAddressEqual(args.creator, account) &&
      String(args.requestId) === requestId && args.presetId === BigInt(creatorPreset) &&
      isAddressEqual(args.quoteAsset, wbnb) && args.encodedTags === creatorTags && args.token !== zeroAddress,
    );
  if (matches.length === 1) return getAddress(matches[0]!.args.token);
}
