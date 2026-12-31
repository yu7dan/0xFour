import { once } from "node:events";
import { createServer } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  encodeAbiParameters,
  encodeEventTopics,
  parseAbiParameters,
  parseEther,
  zeroAddress,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { issueApi } from "../server/issue.ts";
import { core, openEvents, tools, wbnb } from "../src/lib/bsc.ts";
import { loginMessage, type Draft } from "../src/lib/issue.ts";
import {
  creatorPreset,
  creatorTags,
  emptyModuleParams,
  issuedOpenToken,
  openCreationCall,
  openIssueTerms,
} from "../src/lib/openIssue.ts";

const owner = privateKeyToAccount(generatePrivateKey());
const token = "0x2222222222222222222222222222222222222222";
const draft: Draft = {
  name: "Open Cat",
  symbol: "OPCAT",
  desc: "OpenFour integration fixture",
  logo: "data:image/png;base64,iVBORw0KGgoAAAA=",
  label: "Meme",
  tax: null,
  feePlan: false,
  preSale: "0.01",
  webUrl: "",
  deboxUrl: "",
  twitterUrl: "",
  telegramUrl: "",
};
const catalog = [{ id: creatorPreset, status: "PUBLISHED" }];
const config = [{
  symbol: "BNB", symbolAddress: wbnb, decimals: 18,
  totalSupply: "1000000000", saleAmount: "800000000", raisedAmount: "18", createFee: "0.001",
}];
const terms = openIssueTerms(catalog, config);
const layout = parseAbiParameters(
  "(uint256,uint256,uint256,uint256,uint256,bool,address,(string,string,string,uint256,uint256,uint256,address,bytes32,bytes,bytes,bytes,bytes,bytes,bytes))",
);
const init = [
  draft.name, draft.symbol, "", parseEther(terms.supply), parseEther(terms.sale), parseEther(terms.target),
  wbnb, `0x${"00".repeat(32)}` as Hex, "0x", "0x", "0x", "0x", "0x", "0x",
] as const;
const args = [7n, BigInt(creatorPreset), 1800000000n, parseEther(terms.createFee), parseEther(draft.preSale), false, zeroAddress, init] as const;
const signature: Hex = `0x${"11".repeat(65)}`;
const reply = { createArg: encodeAbiParameters(layout, [args]), signature };

afterEach(() => vi.unstubAllGlobals());

describe("OpenFour Creator Incentives BNB launch", () => {
  it("accepts the published BNB config and exact signed contract parameters", () => {
    expect(openCreationCall(draft, terms, reply)).toMatchObject({
      engine: "OpenFour", requestId: "7", value: parseEther("0.011"),
    });
    expect(() => openIssueTerms([{ ...catalog[0], status: "DRAFT" }], config)).toThrow("暂未开放");
    expect(() => openIssueTerms(catalog, [{ ...config[0], symbolAddress: token }])).toThrow("BNB");
    expect(() => openCreationCall(draft, { ...terms, createFee: "0" }, reply)).toThrow("不匹配");
    for (const altered of [
      { ...draft, preSale: "0" },
      { ...draft, name: "Different" },
      { ...draft, feePlan: true },
    ]) expect(() => openCreationCall(altered, terms, reply)).toThrow("不匹配");
    const [id, preset, timestamp, fee, firstBuy, anti] = args;
    const withPartner = encodeAbiParameters(layout, [[id, preset, timestamp, fee, firstBuy, anti, token, init]]);
    expect(() => openCreationCall(draft, terms, { ...reply, createArg: withPartner })).toThrow("不匹配");
  });

  it("finds the token only on the matching Core creation receipt", () => {
    const event = openEvents[0];
    const data = encodeAbiParameters(event.inputs.filter((p) => !("indexed" in p && p.indexed)), [
      7n, draft.name, draft.symbol, parseEther(terms.supply), parseEther(terms.sale), parseEther(terms.target),
      1n, wbnb, token, token, token, token, zeroAddress, zeroAddress, "", 0n, creatorTags,
    ]);
    const topics = encodeEventTopics({ abi: openEvents, eventName: "TokenCreated", args: {
      creator: owner.address, presetId: BigInt(creatorPreset), token,
    } });
    const receipt = { status: "success", from: owner.address, to: core, logs: [{ address: core, topics, data }] } as unknown as TransactionReceipt;
    expect(issuedOpenToken(receipt, owner.address, "7")).toBe(token);
    expect(issuedOpenToken(receipt, owner.address, "8")).toBeUndefined();
    expect(issuedOpenToken({ ...receipt, to: token }, owner.address, "7")).toBeUndefined();
  });

  it("rechecks the published template before wallet login and signs only the verified OpenFour payload", async () => {
    const readContract = vi.fn(async ({ functionName }: { functionName: string }) => {
      if (functionName === "registry") return core;
      if (functionName === "encodePresetTags") return creatorTags;
      if (functionName === "getPresetEncodeSchemas") return Array.from({ length: 6 }, () => ({ params: [] }));
      if (functionName === "isPresetCreateEnabled") return true;
      throw Error(functionName);
    });
    const chain = { readContract, getBlockNumber: async () => 150n } as unknown as Pick<PublicClient, "readContract" | "getBlockNumber">;
    let arrayReply = false;
    const upstream = vi.fn(async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname;
      const response = (data: unknown) => Response.json({ code: 0, data });
      if (path.endsWith("/search")) return response(catalog);
      if (path.endsWith("/config")) return response(config);
      if (path.endsWith("/dex")) return response("access-fixture");
      if (path.endsWith("/upload")) return response("https://static.four.meme/market/open.png");
      expect(path).toBe("/meme-api/v1/private/token_template/token/create");
      expect(new Headers(init.headers).get("meme-web-access")).toBe("access-fixture");
      expect(JSON.parse(String(init.body))).toMatchObject({
        templateId: creatorPreset, symbol: "BNB", totalSupply: terms.supply, raisedAmount: terms.target,
        presaleQuote: draft.preSale, shortName: draft.symbol, initParams: emptyModuleParams,
      });
      return response(arrayReply ? [reply] : reply);
    });
    const remote = fetch;
    vi.stubGlobal("fetch", upstream);
    const server = createServer((req, res) => void issueApi(req, res, req.url!, chain));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    try {
      const configPath = origin + "/api/spot/issue/openfour";
      expect(await (await remote(configPath)).json()).toEqual(terms);
      expect(readContract).toHaveBeenCalledWith(expect.objectContaining({ address: tools, functionName: "getPresetEncodeSchemas" }));
      const nonce = "987654";
      const proof = await owner.signMessage({ message: loginMessage(nonce) });
      const request = (expected: typeof terms) => remote(configPath + "/prepare", {
        method: "POST", headers: { "content-type": "application/json", origin },
        body: JSON.stringify({ account: owner.address, signature: proof, nonce, draft, terms: expected }),
      });
      expect((await request({ ...terms, createFee: "0" })).status).toBe(422);
      expect(upstream.mock.calls.some(([url]) => url.endsWith("/dex"))).toBe(false);
      expect(await (await request({ ...terms, target: "19" })).json()).toEqual({ ...reply, terms });
      arrayReply = true;
      expect(await (await request(terms)).json()).toEqual({ ...reply, terms });
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});
