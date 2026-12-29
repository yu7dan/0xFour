import { isAddress, verifyMessage, type Hex } from "viem";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  publishedPlan,
  sameTerms,
  loginMessage,
  validateDraft,
  IssueError,
  creationCall,
  type Draft,
} from "../src/lib/issue.ts";

import { taxPayload } from "../src/lib/launchSettings.ts";
const base = "https://four.meme/meme-api/v1/";
async function official(path: string, body?: object, token?: string) {
  const form = body instanceof FormData;
  const response = await fetch(base + path, {
    method: body ? "POST" : "GET",
    redirect: "error",
    signal: AbortSignal.timeout(12000),
    headers: {
      ...(body && !form ? { "Content-Type": "application/json" } : {}),
      ...(token ? { "meme-web-access": token } : {}),
    },
    body: form ? body : body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok)
    throw new IssueError("Four.meme 暂时未接受请求（HTTP " + response.status + "）。请稍后再试。");
  const json = await response.json();
  if (String(json?.code) !== "0" || !json.data)
    throw new IssueError(
      "Four.meme 未接受" +
        (path.endsWith("create") ? "发行资料" : form ? "图片" : "登录请求") +
        "，请重新检查。",
    );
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
        networkCode: "BSC",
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
    if (!sameTerms(data.terms, terms)) throw new IssueError("官方费率或毕业目标已更新，请刷新模板。");
    const access = await official("private/user/login/dex", {
      region: "WEB",
      langType: "EN",
      loginIp: "",
      inviteCode: "",
      verifyInfo: { address: account, networkCode: "BSC", signature, verifyType: "LOGIN" },
      walletName: data.embedded ? "Privy" : "MetaMask",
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
        lpTradingFee: 0.0025,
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
