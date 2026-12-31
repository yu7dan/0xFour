import { isAddress, parseAbi, verifyMessage, type Abi, type Hex, type PublicClient } from "viem";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  publishedPlan,
  sameFees,
  loginMessage,
  validateDraft,
  IssueError,
  creationCall,
  type Draft,
} from "../src/lib/issue.ts";
import { core, tools } from "../src/lib/bsc.ts";
import {
  creatorPreset,
  creatorTags,
  emptyModuleParams,
  openCreationCall,
  openIssueTerms,
  sameOpenSettings,
  type OpenIssueTerms,
} from "../src/lib/openIssue.ts";
import { taxPayload } from "../src/lib/launchSettings.ts";
import { SingleFlightCache } from "./cache.ts";
import { applyRateHeaders, clientKey, SlidingWindowLimiter } from "./rateLimit.ts";
import { freshnessSec, telemetry } from "./telemetry.ts";
import type { Terms } from "../src/lib/issue.ts";
import { launchStore, registeredLaunches } from "./launches.ts";
const base = "https://four.meme/meme-api/v1/";
const bscNetworkCode = 0;
const steps = {
  "public/config": "读取发行模板",
  "private/user/nonce/generate": "获取钱包验证消息",
  "private/user/login/dex": "钱包登录",
  "private/token/upload": "上传图片",
  "private/token/create": "签发代币参数",
  "public/token_template/search": "读取 OpenFour 模板目录",
  "public/token_template/config": "读取 OpenFour 募集设置",
  "private/token_template/token/create": "签发 OpenFour 代币参数",
};
const descriptor = "(string name,string abiType,uint8 decimals,bool optional,string title,string defaultValue,string hint,string minValue,string maxValue)";
const schema = `(string kind,uint8 version,${descriptor}[] params)` as const;
const openAbi = parseAbi([
  "function registry() view returns (address)",
  "function isPresetCreateEnabled(uint256 presetId) view returns (bool)",
  "function encodePresetTags(uint256 presetId) view returns (bytes)",
]);
const schemaAbi = parseAbi([
  `function getPresetEncodeSchemas(uint256 presetId) view returns (${schema}, ${schema}, ${schema}, ${schema}, ${schema}, ${schema})`,
] as readonly string[]) as Abi;
async function official(path: keyof typeof steps, body?: object, token?: string) {
  const form = body instanceof FormData;
  const endpoint = new URL(path, base);
  if (path === "public/token_template/config") endpoint.searchParams.set("templateId", String(creatorPreset));
  const response = await fetch(endpoint.href, {
    method: body ? "POST" : "GET",
    redirect: "error",
    signal: AbortSignal.timeout(12000),
    headers: {
      Accept: "application/json",
      "meme-network-code": String(bscNetworkCode),
      ...(body && !form ? { "Content-Type": "application/json" } : {}),
      ...(token ? { "meme-web-access": token } : {}),
    },
    body: form ? body : body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok)
    throw new IssueError(`Four.meme ${steps[path]}失败（HTTP ${response.status}）。`);
  const json = await response.json();
  if (String(json?.code) !== "0" || !json.data) {
    const code = /^-?\d{1,8}$/.test(String(json?.code)) ? `（代码 ${json.code}）` : "";
    throw new IssueError(`Four.meme ${steps[path]}失败${code}。`);
  }
  return json.data;
}

type Chain = Pick<PublicClient, "readContract" | "getBlockNumber">;
async function openBnbPlan(chain: Chain) {
  const args = [BigInt(creatorPreset)] as const;
  const [catalog, config, registry, schemas, tags] = await Promise.all([
    official("public/token_template/search", { sort: "LAST" }),
    official("public/token_template/config"),
    chain.readContract({ address: core, abi: openAbi, functionName: "registry" }),
    chain.readContract({ address: tools, abi: schemaAbi, functionName: "getPresetEncodeSchemas", args }),
    chain.readContract({ address: tools, abi: openAbi, functionName: "encodePresetTags", args }),
  ]);
  if (
    tags !== creatorTags ||
    !Array.isArray(schemas) || schemas.length !== 6 ||
    !schemas.every((part) => Array.isArray(part?.params) && part.params.length === 0) ||
    !(await chain.readContract({ address: registry, abi: openAbi, functionName: "isPresetCreateEnabled", args }))
  )
    throw new IssueError("OpenFour 创作者激励模板的链上配置已变更，暂无法发行。");
  return openIssueTerms(catalog, config);
}

async function read(req: IncomingMessage) {
  const bytes: Buffer[] = [];
  let n = 0;
  for await (const part of req) {
    n += part.length;
    if (n > 1650000) throw new IssueError("图片过大。");
    bytes.push(part);
  }
  try {
    return JSON.parse(Buffer.concat(bytes).toString("utf8"));
  } catch {
    throw new IssueError("无法读取发行资料。");
  }
}
function sameOrigin(origin: string | undefined, host: string | undefined) {
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}
const ISSUE_CONCURRENCY_LIMIT = 5;
const issueLimiter = new SlidingWindowLimiter({ limit: 30, windowMs: 60_000 });
const classicTermsCache = new SingleFlightCache<Terms>({ maxEntries: 1, ttlMs: freshnessSec.issue * 1000 });
const openTermsCache = new SingleFlightCache<OpenIssueTerms>({ maxEntries: 1, ttlMs: freshnessSec.issue * 1000 });
let active = 0;
export async function issueApi(req: IncomingMessage, res: ServerResponse, path: string, chain: Chain) {
  const startedAt = Date.now();
  function send(status: number, data: unknown) {
    res.statusCode = status;
    telemetry.recordRequest("issue", status, Date.now() - startedAt);
    res.end(JSON.stringify(data));
  }
  res.setHeader("Cache-Control", "no-store");
  const limit = issueLimiter.check(clientKey(req));
  applyRateHeaders(res, limit);
  if (!limit.allowed) {
    telemetry.recordRateLimited();
    return send(429, { error: "请求过于频繁，请稍后再试。", retryAfterSec: limit.retryAfterSec });
  }
  if (active >= ISSUE_CONCURRENCY_LIMIT) return send(429, { error: "发行请求繁忙，请稍后再试。" });
  active++;
  telemetry.setInflight("issue", active);
  try {
    if (path === "/api/spot/issue/launches" && req.method === "GET") {
      return send(200, { launches: registeredLaunches() });
    }
    if (path === "/api/spot/issue" && req.method === "GET") {
      const terms = await classicTermsCache.getOrLoad("classic", async () => {
        const result = publishedPlan(await official("public/config")).terms;
        telemetry.recordIssueTerms("Classic");
        return result;
      });
      return send(200, terms);
    }
    if (path === "/api/spot/issue/openfour" && req.method === "GET") {
      const terms = await openTermsCache.getOrLoad("openfour", async () => {
        const result = await openBnbPlan(chain);
        telemetry.recordIssueTerms("OpenFour");
        return result;
      });
      return send(200, terms);
    }
    if (
      req.method !== "POST" ||
      !sameOrigin(req.headers.origin, req.headers.host) ||
      !req.headers["content-type"]?.startsWith("application/json") ||
      !["/api/spot/issue/nonce", "/api/spot/issue/prepare", "/api/spot/issue/openfour/prepare"].includes(path)
    )
      return send(403, { error: "请从本站发起请求。" });
    const data = await read(req);
    const account = data?.account;
    if (typeof account !== "string" || !isAddress(account)) throw new IssueError("请重新连接钱包。");
    if (path.endsWith("/nonce")) {
      const nonce = await official("private/user/nonce/generate", {
        accountAddress: account,
        verifyType: "LOGIN",
        networkCode: bscNetworkCode,
      });
      loginMessage(nonce);
      return send(200, { nonce });
    }
    const draft: Draft = data.draft;
    validateDraft(draft);
    const { name, symbol, desc, logo, preSale, webUrl, twitterUrl, telegramUrl } = draft;
    const signature: Hex = data.signature;
    if (
      !/^0x[\da-f]{130}$/i.test(signature) ||
      !(await verifyMessage({ address: account, message: loginMessage(data.nonce), signature }))
    )
      throw new IssueError("钱包登录签名与当前地址不符。");
    const open = path === "/api/spot/issue/openfour/prepare";
    const classic = open ? undefined : publishedPlan(await official("public/config"));
    const openTerms = open ? await openBnbPlan(chain) : undefined;
    if (classic && !sameFees(data.terms, classic.terms)) throw new IssueError("官方费率已更新，请重新核对。");
    if (openTerms && !sameOpenSettings(data.terms as OpenIssueTerms, openTerms))
      throw new IssueError("OpenFour 模板参数已更新，请重新核对。");
    if (open && draft.tax !== null) throw new IssueError("OpenFour 创作者激励模板不接受自定义项目税。");
    const registry = launchStore();
    const access = await official("private/user/login/dex", {
      region: "OTHER",
      langType: "EN",
      verifyInfo: { address: account, networkCode: bscNetworkCode, signature, verifyType: "LOGIN" },
      walletName: data.embedded ? "Privy" : "injected",
    });
    if (typeof access !== "string") throw new IssueError("无法完成 Four.meme 登录。");
    const image = new FormData();
    image.append(
      "file",
      new Blob([Uint8Array.from(Buffer.from(logo.split(",")[1]!, "base64"))], { type: "image/png" }),
      "logo.png",
    );
    const imgUrl = await official("private/token/upload", image, access);
    if (typeof imgUrl !== "string" || !/^https:\/\/(static\.)?four\.meme\//.test(imgUrl))
      throw new IssueError("官方图片上传失败。");
    const profile = {
      name,
      shortName: symbol,
      desc,
      imgUrl,
      ...(webUrl ? { webUrl } : {}),
      ...(twitterUrl ? { twitterUrl } : {}),
      ...(telegramUrl ? { telegramUrl } : {}),
      ...(draft.deboxUrl ? { deboxUrl: draft.deboxUrl } : {}),
      label: draft.label,
      feePlan: draft.feePlan,
    };
    if (openTerms) {
      const signed = await official("private/token_template/token/create", {
        ...profile,
        templateId: openTerms.presetId,
        symbol: "BNB",
        raisedAmount: openTerms.target,
        totalSupply: openTerms.supply,
        saleAmount: openTerms.sale,
        presaleQuote: preSale,
        initParams: emptyModuleParams,
      }, access);
      const reply = Array.isArray(signed) ? (signed.length === 1 ? signed[0] : undefined) : signed;
      if (!reply || typeof reply !== "object") throw new IssueError("OpenFour 签发响应缺少代币参数。");
      const call = openCreationCall(draft, openTerms, reply);
      registry.prepare("OpenFour", account, call, draft, imgUrl, await chain.getBlockNumber({ cacheTime: 0 }));
      return send(200, { createArg: reply.createArg, signature: reply.signature, terms: openTerms });
    }
    if (!classic) throw Error();
    const { plan, terms } = classic;
    const reply = await official(
      "private/token/create",
      {
        ...profile,
        preSale,
        launchTime: Date.now(),
        symbol: plan.symbol,
        raisedAmount: Number(terms.target),
        totalSupply: Number(plan.totalAmount),
        saleRate: Number(plan.saleRate),
        reserveRate: 0,
        lpTradingFee: 0.0025,
        dexType: "PANCAKE_SWAP",
        funGroup: false,
        clickFun: false,
        rushMode: false,
        onlyMPC: false,
        ...(draft.tax ? { tokenTaxInfo: taxPayload(draft.tax) } : {}),
        raisedToken: plan,
      },
      access,
    );
    const call = creationCall(draft, terms, reply);
    registry.prepare("Classic", account, call, draft, imgUrl, await chain.getBlockNumber({ cacheTime: 0 }));
    return send(200, { createArg: reply.createArg, signature: reply.signature, terms });
  } catch (err) {
    if (req.method === "GET") {
      if (path === "/api/spot/issue") telemetry.recordIssueFailure("Classic");
      if (path === "/api/spot/issue/openfour") telemetry.recordIssueFailure("OpenFour");
    }
    return err instanceof IssueError
      ? send(422, { error: err.message })
      : send(503, { error: "无法连接 Four.meme，请稍后重试。" });
  } finally {
    active--;
    telemetry.setInflight("issue", active);
  }
}
