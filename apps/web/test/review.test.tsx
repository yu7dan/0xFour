import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "node:http";
import { once } from "node:events";
import { expect, it, vi } from "vitest";
import reviewApi, { reviewPath } from "../server/review.ts";
import { Spot } from "../src/Spot.tsx";

vi.mock("../src/lib/review.js", () => ({ reviewMode: true }));

it.each(["#/", "#/wallet", "#/issue", "#/legacy"])("flags preview and omits submission on %s", (hash) => {
  const html = renderToStaticMarkup(<Spot hash={hash} />);
  expect(html).toContain("请勿充值");
  expect(html).not.toMatch(/href="#\/legacy"|签名并预览费用|去充值 BNB|点击即提交/);
  if (hash === "#/issue") expect(html).toContain("图片不会上传");
});

it("removes only the routing parameter on original and rewritten Vercel requests", () => {
  expect(reviewPath("/api/spot/issue?route=issue")).toBe("/api/spot/issue");
  expect(reviewPath("/api/spot?route=issue")).toBe("/api/spot/issue");
  expect(reviewPath("/api/spot/issue/nonce?route=issue")).toBe("/api/spot/issue/nonce");
  expect(reviewPath("/api/spot?route=issue%2Flaunches")).toBe("/api/spot/issue/launches");
  expect(reviewPath("/api/spot?route=quote%2Ftoken&side=buy&amount=0.01")).toBe(
    "/api/spot/quote/token?side=buy&amount=0.01",
  );
});

it("rejects issuance writes both before and after a preview route rewrite", async () => {
  const server = createServer(reviewApi).listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const addr = server.address();
    if (!addr || typeof addr === "string") throw Error();
    const base = "http://127.0.0.1:" + addr.port + "/api/spot";
    for (const suffix of ["/issue/launches", "?route=issue%2Flaunches"]) {
      const launches = await fetch(base + suffix);
      expect(launches.status).toBe(200);
      expect(await launches.json()).toEqual({ launches: [] });
    }
    for (const suffix of ["/issue/nonce", "/issue/prepare", "?route=issue%2Fnonce"]) {
      const res = await fetch(base + suffix, { method: "POST" });
      expect(res.status).toBe(405);
      expect(await res.json()).toEqual({ error: "read_only" });
    }
    const bad = await fetch(base + "?route=token%2Finvalid");
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: "invalid_token" });
  } finally {
    server.close();
  }
});
