import { isAddress, verifyMessage, type Hex } from "viem";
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

import { taxPayload } from "../src/lib/launchSettings.ts";
const base = "https://four.meme/meme-api/v1/";
const bscNetworkCode = 0;
const steps = {
  "public/config": "读取发行模板",
  "private/user/nonce/generate": "获取钱包验证消息",
  "private/user/login/dex": "钱包登录",
  "private/token/upload": "上传图片",
  "private/token/create": "签发代币参数",
};
async function official(path: keyof typeof steps, body?: object, token?: string) {
  const form = body instanceof FormData;
  const response = await fetch(base + path, {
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
let active = 0;
export async function issueApi(req: IncomingMessage, res: ServerResponse, path: string) {
  function send(status: number, data: unknown) {
    res.statusCode = status;
    res.end(JSON.stringify(data));
  }
  res.setHeader("Cache-Control", "no-store");
  if (active >= 5) return send(429, { error: "发行请求繁忙，请稍后再试。" });
  active++;
  try {
    if (path === "/api/spot/issue" && req.method === "GET") {
      const { terms } = publishedPlan(await official("public/config"));
      return send(200, terms);
    }
    if (
      req.method !== "POST" ||
      !sameOrigin(req.headers.origin, req.headers.host) ||
      !req.headers["content-type"]?.startsWith("application/json") ||
      !["/api/spot/issue/nonce", "/api/spot/issue/prepare"].includes(path)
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
    const { plan, terms } = publishedPlan(await official("public/config"));
    if (!sameFees(data.terms, terms)) throw new IssueError("官方费率已更新，请重新核对。");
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
    const reply = await official(
      "private/token/create",
      {
        name,
        shortName: symbol,
        desc,
        imgUrl,
        ...(webUrl ? { webUrl } : {}),
        ...(twitterUrl ? { twitterUrl } : {}),
        ...(telegramUrl ? { telegramUrl } : {}),
        ...(draft.deboxUrl ? { deboxUrl: draft.deboxUrl } : {}),
        preSale,
        launchTime: Date.now(),
        label: draft.label,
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
        feePlan: draft.feePlan,
        ...(draft.tax ? { tokenTaxInfo: taxPayload(draft.tax) } : {}),
        raisedToken: plan,
      },
      access,
    );
    creationCall(draft, terms, reply);
    return send(200, { createArg: reply.createArg, signature: reply.signature, terms });
  } catch (err) {
    return err instanceof IssueError
      ? send(422, { error: err.message })
      : send(503, { error: "无法连接 Four.meme，请稍后重试。" });
  } finally {
    active--;
  }
}
