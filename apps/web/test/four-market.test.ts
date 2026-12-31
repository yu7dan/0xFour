import { afterEach, describe, expect, it, vi } from "vitest";
import { getAddress } from "viem";

const address = getAddress("0xabcdefabcdefabcdefabcdefabcdefabcdef4444");

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("Four public market discovery", () => {
  it("accepts verified token rows and signs only approved market images", async () => {
    const { parseFourRows } = await import("../server/fourMarket.ts");
    expect(parseFourRows({ data: [
      {
        tokenAddress: address,
        name: "  Token\u0000 Name ",
        shortName: " TKN ",
        img: "/market/example.webp",
        createDate: "1798678885000",
      },
      { tokenAddress: "not-an-address", name: "bad", shortName: "BAD" },
      { tokenAddress: address, name: "missing symbol", shortName: "" },
      { tokenAddress: address, name: "bad image", shortName: "BAD", img: "https://evil.test/x.svg" },
    ] })).toEqual([
      {
        address,
        name: "Token Name",
        symbol: "TKN",
        image: expect.stringMatching(/^\/api\/spot\/icon\/four_example_webp\?sig=/),
        launchedAt: 1798678885,
      },
      {
        address,
        name: "bad image",
        symbol: "BAD",
      },
    ]);
  });

  it("coalesces search and ranking requests and marks a partial response", async () => {
    vi.resetModules();
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith("ranking")) return Response.json({ code: 0, data: [] });
      return Response.json({ code: 0, data: [{ tokenAddress: address, name: "Token", shortName: "TKN" }] });
    });
    vi.stubGlobal("fetch", fetchMock);
    const { discoverFour, resetFourDiscovery } = await import("../server/fourMarket.ts");
    const [first, second] = await Promise.all([discoverFour(), discoverFour()]);
    expect(second).toBe(first);
    expect(first).toMatchObject({ partial: false, candidates: [{ address, symbol: "TKN" }] });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    resetFourDiscovery();
  });

  it("falls back to available pages when one official request fails", async () => {
    vi.resetModules();
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.endsWith("ranking")) return new Response(null, { status: 503 });
      return Response.json({ code: 0, data: [{ tokenAddress: address, name: "Token", shortName: "TKN" }] });
    }));
    const { discoverFour } = await import("../server/fourMarket.ts");
    await expect(discoverFour()).resolves.toMatchObject({ partial: true, candidates: [{ address }] });
  });
});
