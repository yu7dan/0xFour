import { describe, it, expect, vi, afterEach } from "vitest";
import { encodeAbiParameters, parseAbiParameters, parseEther, zeroHash, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createServer } from "node:http";
import { once } from "node:events";
import { createBoard, matchPoints, parsePoint, getIcon } from "../server/dex.ts";
import { marketApi } from "../server/market.ts";
import {
  needsFunding,
  sameFees,
  creationCall,
  validateDraft,
  publishedPlan,
  previewTerms,
  loginMessage,
} from "../src/lib/issue.ts";
import { defaultTax, expectedTemplate, taxPayload, split, allocations } from "../src/lib/launchSettings.ts";
import { wbnb } from "../src/lib/bsc.ts";
import type { Listing } from "../src/lib/spot.ts";

const addr = "0x1111111111111111111111111111111111111111",
  pair = "0x2222222222222222222222222222222222222222";
const curve = {
  chainId: "bsc",
  dexId: "fourmeme",
  pairAddress: addr + ":4meme",
  baseToken: { address: addr },
  quoteToken: { address: wbnb },
  priceUsd: "0.000012",
  priceChange: { h24: -2 },
  info: { imageUrl: "https://other.test/bad.png" },
};
const listing: Listing = {
  source: "Classic",
  address: addr,
  symbol: "A",
  name: "A",
  price: "0.123",
  trades: 7,
  volume: "0.01",
  block: 5,
  created: true,
  trend: [],
  graduated: false,
  raised: "1",
  target: "17",
};
afterEach(() => vi.unstubAllGlobals());
describe("DEX Screener observations", () => {
  it("limits retries during a DEX outage and serves recovered prices before the next board refresh", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(10000);
    try {
      const board = createBoard(
        async () => ({ from: 1, to: 2, timestamp: 3, listings: [listing] }),
        async () => [],
        async () => new Map(),
      );
      vi.stubGlobal("fetch", async () => new Response(null, { status: 503 }));
      await expect(board()).rejects.toThrow("dex_unavailable");
      vi.stubGlobal("fetch", async () => Response.json([curve]));
      await expect(board()).rejects.toThrow("dex_unavailable");
      clock.mockReturnValue(12500);
      expect((await board()).listings[0]).toMatchObject({ address: addr, usd: 0.000012 });
    } finally {
      clock.mockRestore();
    }
  });
  it("serves a listed icon on another instance and rejects a different key, signature or origin", async () => {
    const key = "example_Logo123";
    const point = parsePoint({
      ...curve,
      info: { imageUrl: "https://cdn.dexscreener.com/cms/images/" + key },
    })!;
    const fetchIcon = vi.fn(
      async () => new Response("fixture", { headers: { "content-type": "image/png" } }),
    );
    vi.stubGlobal("fetch", fetchIcon);
    vi.stubEnv("CAT_ICON_SIGNING_KEY", "fixture-only");
    try {
      const image = matchPoints([point], [listing], new Map())[0]!.image!;
      const sig = new URL(image, "https://preview.test").searchParams.get("sig");
      vi.resetModules();
      const other = await import("../server/dex.ts");
      expect(await other.getIcon(key + "x", sig)).toBeUndefined();
      expect(await other.getIcon("../" + key, sig)).toBeUndefined();
      expect(await other.getIcon(key, "z".repeat(43))).toBeUndefined();
      expect(fetchIcon).not.toHaveBeenCalled();
      expect(await other.getIcon(key, sig)).toMatchObject({ type: "image/png" });
      expect(fetchIcon).toHaveBeenCalledTimes(1);
      vi.stubEnv("CAT_ICON_SIGNING_KEY", "rotated-fixture");
      expect(await other.getIcon(key, sig)).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it("uses the file signature when Four declares the wrong raster MIME", async () => {
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
    const webp = Buffer.from("524946468000000057454250", "hex");
    vi.stubGlobal("fetch", async () => new Response(webp, { headers: { "content-type": "image/png" } }));
    vi.stubEnv("CAT_ICON_SIGNING_KEY", "fixture-four");
    const { fourIconPath, getIcon } = await import("../server/dex.ts");
    const source = "https://static.four.meme/market/12307xbqOMdfBQ.webp";
    const image = fourIconPath(source)!;
    const url = new URL(image, "https://preview.test");
    expect(await getIcon(url.pathname.split("/").at(-1)!, url.searchParams.get("sig"))).toMatchObject({ type: "image/webp" });
    expect(png.length).toBeGreaterThan(0);
  });
  it("ignores lookalikes, other chains, invalid prices and other quote assets", () => {
    for (const change of [
      { chainId: "eth" },
      { dexId: "other" },
      { pairAddress: pair },
      { quoteToken: { address: addr } },
      { priceUsd: "Infinity" },
      { priceUsd: null },
    ])
      expect(parsePoint({ ...curve, ...change })).toBeUndefined();
    expect(parsePoint(curve)).toMatchObject({
      usd: 0.000012,
      volume24: null,
      cap: null,
      image: undefined,
      change24: -2,
    });
  });
  it("validates the V2 pool against the factory and never substitutes a DEX price in BNB", async () => {
    const pool = parsePoint({
      ...curve,
      dexId: "pancakeswap",
      labels: ["v2"],
      pairAddress: pair,
      volume: { h24: 0 },
    })!;
    const tokens = [{ ...listing, graduated: true }];
    expect(matchPoints([pool, parsePoint(curve)!], tokens, new Map())).toEqual([]);
    const rows = matchPoints([pool, pool], tokens, new Map([[addr, pair]]));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ volume24: 0, price: "0.123", pairId: pair });
    expect(await getIcon("not-an-observed-key")).toBeUndefined();
  });
  it("coalesces callers, tolerates partial downtime and chunks 30 tokens per request", async () => {
    const calls = vi.fn(async (url: string) =>
      url.endsWith("ffff") ? new Response("", { status: 429 }) : Response.json([curve]),
    );
    vi.stubGlobal("fetch", calls);
    const listings = Array.from({ length: 61 }, (_, i) =>
      i === 0 ? listing : { ...listing, address: ("0x" + i.toString(16).padStart(40, "0")) as Address },
    );
    const board = createBoard(
      async () => ({ from: 1, to: 2, timestamp: 3, listings }),
      async () => [],
      async () => new Map(),
    );
    const [a, b] = await Promise.all([board(), board()]);
    expect(a).toBe(b);
    expect(a.partial).toBe(true);
    expect(a.listings).toHaveLength(1);
    expect(calls).toHaveBeenCalledTimes(5);
    expect(calls.mock.calls.slice(0, 3).map(([u]) => u.split(",").length)).toEqual([30, 30, 1]);
  });
});
const plan = {
  symbol: "BNB",
  nativeSymbol: "BNB",
  symbolAddress: wbnb,
  platform: "MEME",
  networkCode: "BSC",
  status: "PUBLISH",
  deployCost: "0",
  minTradeFee: "0",
  totalAmount: "1000000000",
  saleRate: "0.8",
  totalBAmount: "17.003",
  buyFee: "0.01",
  sellFee: "0.01",
};
const draft = {
  label: "Meme" as const,
  feePlan: false,
  tax: null,
  deboxUrl: "",
  name: "Moon Cat",
  symbol: "CAT",
  desc: "test",
  webUrl: "",
  telegramUrl: "",
  twitterUrl: "",
  preSale: "0",
  logo: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
};
const createArg = encodeAbiParameters(
  parseAbiParameters(
    "(uint256,bytes32,string,string,uint256,uint256,uint256,uint256,bytes32,uint256,uint256,uint256,uint256,uint256,uint256,uint256)",
  ),
  [
    [
      55n,
      zeroHash,
      draft.name,
      draft.symbol,
      parseEther("1000000000"),
      parseEther("800000000"),
      0n,
      0n,
      zeroHash,
      parseEther(plan.totalBAmount),
      0n,
      0n,
      0n,
      0n,
      123n,
      0n,
    ],
  ],
);
const reply = { createArg, signature: ("0x" + "11".repeat(65)) as Hex };
const terms = publishedPlan([plan]).terms;
const taxable = {
  ...draft,
  label: "AI" as const,
  webUrl: "https://cat.example",
  twitterUrl: "https://x.com/cat",
  telegramUrl: "https://t.me/cat",
  deboxUrl: "https://debox.pro/cat",
  feePlan: true,
  tax: {
    ...defaultTax,
    feeRate: 1,
    feeRateSell: 2,
    recipientRate: 80,
    divideRate: 10,
    burnRate: 10,
    minSharing: 100000,
    recipientAddress: addr,
  },
};
function withTemplate(word: string) {
  const offset = 2 + 9 * 64;
  return {
    ...reply,
    createArg: (createArg.slice(0, offset) + word.padStart(64, "0") + createArg.slice(offset + 64)) as Hex,
  };
}
const taxedReply = withTemplate(addr.slice(2) + "004150028550020100002400");
describe("Classic template and tax rules", () => {
  it("requires BNB for gas and distinguishes fee changes from graduation target updates", () => {
    expect(needsFunding(undefined, "0")).toBe(false);
    expect(needsFunding(0n, "0")).toBe(true);
    expect(needsFunding(parseEther("0.01"), "0.01")).toBe(true);
    expect(needsFunding(parseEther("0.02"), "0.01")).toBe(false);
    expect(needsFunding(0n, "invalid")).toBe(false);
    expect(sameFees(undefined, terms)).toBe(false);
    expect(sameFees(terms, { ...terms, target: "99" })).toBe(true);
    expect(sameFees(terms, { ...terms, feeBuy: "0.02" })).toBe(false);
    expect(() => creationCall(draft, { ...terms, target: "99" }, reply)).toThrow();
  });
  it("checks the creator type, anti-sniper, founder, thresholds and both rates before signing", () => {
    expect(creationCall(taxable, terms, taxedReply).requestId).toBe("55");
    expect(() => creationCall(draft, terms, taxedReply)).toThrow();
    expect(() => creationCall(taxable, terms, reply)).toThrow();
    expect(() => creationCall({ ...taxable, feePlan: false }, terms, taxedReply)).toThrow();
    for (const patch of [
      { recipientAddress: pair },
      { minSharing: 10000 },
      { feeRate: 3 },
      { feeRateSell: 5 },
      { divideRate: 20, burnRate: 0 },
    ]) {
      expect(() =>
        creationCall({ ...taxable, tax: { ...taxable.tax, ...patch } }, terms, taxedReply),
      ).toThrow();
    }
    expect(() => creationCall(draft, terms, withTemplate("26"))).toThrow();
    expect(() => creationCall(draft, terms, withTemplate("4000000000000000000000"))).toThrow();
  });
  it("matches live TaxToken9 allocation layouts and cleans unused values", () => {
    for (const [values, word] of [
      [[0, 0, 0, 0, 100], "10101902400"],
      [[0, 100, 0, 0, 0], "150003200010100002400"],
    ] as const) {
      const tax = { ...defaultTax, ...split(values), recipientAddress: addr, minSharing: 100000 };
      expect(expectedTemplate({ tax, feePlan: false })).toBe(BigInt("0x" + word));
      expect(taxPayload(tax).recipientAddress).toBe("");
      if (!tax.divideRate) expect(taxPayload(tax).minSharing).toBe(0);
    }
    const mixed = { ...defaultTax, ...split([20, 10, 50, 20, 0]), recipientAddress: addr, feeRateSell: 3 };
    expect(expectedTemplate({ tax: mixed, feePlan: false })).toBe(BigInt(addr + "0001428c8514030100002400"));
    for (const [, values] of allocations)
      expect(() =>
        validateDraft({ ...draft, tax: { ...defaultTax, ...split(values), recipientAddress: addr } }),
      ).not.toThrow();
  });
  it("rejects malformed settings and unsafe links before login", () => {
    for (const patch of [
      { feeRate: 0 },
      { feeRate: 1.5 },
      { feeRateSell: 11 },
      { divideRate: 101 },
      { divideRate: 99 },
      { minSharing: 12345 },
      { recipientRate: 100, divideRate: 0, recipientAddress: "0x" + "0".repeat(40) },
    ])
      expect(() => validateDraft({ ...draft, tax: { ...defaultTax, ...patch } })).toThrow();
    for (const patch of [
      { deboxUrl: "https://fake.debox.pro/group" },
      { twitterUrl: "https://x.com.other.test" },
      { telegramUrl: "javascript:void(0)" },
      { webUrl: "http://foo.test" },
    ])
      expect(() => validateDraft({ ...draft, ...patch })).toThrow();
  });
});
describe("Four.meme issuance", () => {
  it("fetches only the public template in preview and rejects changed terms", async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ code: 0, data: [plan] }))
      .mockResolvedValueOnce(Response.json({ code: 0, data: [{ ...plan, saleRate: "0.7" }] }));
    vi.stubGlobal("fetch", read);
    const signal = new AbortController().signal;
    await expect(previewTerms(signal)).resolves.toEqual(terms);
    expect(read.mock.calls[0]).toEqual([
      "https://four.meme/meme-api/v1/public/config",
      {
        method: "GET",
        credentials: "omit",
        referrerPolicy: "no-referrer",
        redirect: "error",
        cache: "no-store",
        signal: expect.any(AbortSignal),
      },
    ]);
    await expect(previewTerms(signal)).rejects.toThrow();
  });
  it("rejects altered templates, fees, unknown layouts and mismatched pre-buys", () => {
    expect(creationCall(draft, terms, reply)).toMatchObject({ value: 0n, requestId: "55" });
    for (const change of [
      { status: "DRAFT" },
      { deployCost: "0.01" },
      { symbolAddress: addr },
      { saleRate: "0.7" },
    ])
      expect(() => publishedPlan([{ ...plan, ...change }])).toThrow();
    for (const change of [{ preSale: "0.1" }, { name: "other" }, { symbol: "OTHER" }])
      expect(() => creationCall({ ...draft, ...change }, terms, reply)).toThrow();
    expect(() => creationCall(draft, terms, { ...reply, createArg: (createArg + "00") as Hex })).toThrow();
    expect(() => loginMessage("a\nmore")).toThrow();
    expect(() => validateDraft({ ...draft, logo: "https://other.test/x" })).toThrow();
  });
  it.each([false, true])(
    "keeps the official payload consistent with the selected mode (taxed=%s)",
    async (taxed) => {
      const selected = taxed ? taxable : draft;
      const expected = taxed ? taxedReply : reply;
      const server = createServer((req, res) => void marketApi(req, res, () => res.end()));
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const remote = fetch;
      const port = (server.address() as { port: number }).port;
      const origin = "http://127.0.0.1:" + port;
      const account = privateKeyToAccount(generatePrivateKey());
      const nonce = "test_abc";
      const signature = await account.signMessage({ message: loginMessage(nonce) });
      const access = "mock-ephemeral";
      const upstream = vi.fn(async (url: string, init: RequestInit) => {
        expect(url.startsWith("https://four.meme/meme-api/v1/")).toBe(true);
        expect(init.redirect).toBe("error");
        expect(new Headers(init.headers).get("meme-network-code")).toBe("0");
        if (url.endsWith("/nonce/generate")) {
          expect(JSON.parse(String(init.body))).toEqual({
            accountAddress: account.address,
            networkCode: 0,
            verifyType: "LOGIN",
          });
          return Response.json({ code: 0, data: nonce });
        }
        if (url.endsWith("/login/dex")) {
          expect(JSON.parse(String(init.body)).verifyInfo).toEqual({
            address: account.address,
            networkCode: 0,
            signature,
            verifyType: "LOGIN",
          });
        }
        if (url.endsWith("/create")) {
          const body = JSON.parse(String(init.body));
          expect(body.raisedToken).toEqual(plan);
          expect(body).toMatchObject({
            symbol: "BNB",
            raisedAmount: Number(terms.target),
            totalSupply: 1000000000,
            saleRate: 0.8,
            reserveRate: 0,
            dexType: "PANCAKE_SWAP",
            lpTradingFee: 0.0025,
          });
          expect(body.imgUrl).toBe("https://static.four.meme/market/a.png");
          expect(body.feePlan).toBe(taxed);
          expect(body.label).toBe(selected.label);
          if (taxed) {
            expect(body.tokenTaxInfo).toEqual({ ...taxable.tax, binanceCharityRate: 0 });
            for (const k of ["twitterUrl", "telegramUrl", "webUrl", "deboxUrl"] as const)
              expect(body[k]).toBe(selected[k]);
          } else {
            expect(body).not.toHaveProperty("tokenTaxInfo");
            for (const k of ["twitterUrl", "telegramUrl", "webUrl", "deboxUrl"] as const)
              expect(body).not.toHaveProperty(k);
          }
          expect(body.preSale).toBe("0");
        }
        if (url.endsWith("/upload")) {
          expect((init.body as FormData).get("file")).toBeInstanceOf(Blob);
          expect(new Headers(init.headers).get("meme-web-access")).toBe(access);
        }
        return Response.json({
          code: 0,
          data: url.endsWith("/config")
            ? [plan]
            : url.endsWith("/dex")
              ? access
              : url.endsWith("/upload")
                ? "https://static.four.meme/market/a.png"
                : expected,
        });
      });
      vi.stubGlobal("fetch", upstream);
      try {
        const send = (account: string, from = origin, selectedTerms = terms) =>
          remote(origin + "/api/spot/issue/prepare", {
            method: "POST",
            headers: { "Content-Type": "application/json", origin: from },
            body: JSON.stringify({ account, nonce, signature, draft: selected, terms: selectedTerms }),
          });
        const requested = await remote(origin + "/api/spot/issue/nonce", {
          method: "POST",
          headers: { "Content-Type": "application/json", origin },
          body: JSON.stringify({ account: account.address }),
        });
        expect(await requested.json()).toEqual({ nonce });
        upstream.mockClear();
        expect((await send(account.address, "https://foreign.invalid")).status).toBe(403);
        expect((await send(account.address, "null")).status).toBe(403);
        expect((await send(addr)).status).toBe(422);
        expect(upstream).not.toHaveBeenCalled();
        expect((await send(account.address, origin, { ...terms, feeBuy: "0.02" })).status).toBe(422);
        expect(upstream).toHaveBeenCalledTimes(1);
        upstream.mockClear();
        const r = await send(account.address, origin, { ...terms, target: "99" });
        expect(await r.json()).toEqual({ ...expected, terms });
        expect(upstream).toHaveBeenCalledTimes(4);
      } finally {
        server.closeAllConnections();
        server.close();
      }
    },
  );
});
