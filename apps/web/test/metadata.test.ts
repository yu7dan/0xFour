// Import after each module reset so process-wide cooldowns, signatures and caches are isolated.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getAddress, type Address } from "viem";

const address = getAddress("0xabcdefabcdefabcdefabcdefabcdefabcdef4444");
const creator = "0x2222222222222222222222222222222222222222";
const image = "https://static.four.meme/market/12307xbqOMdfBQ.webp";
const launchTime = 1798638552000;
const info = { networkCode: "BSC", address, image, launchTime, userAddress: creator };
const token = (id: number) => `0x${id.toString(16).padStart(40, "0")}` as Address;
let now = launchTime + 1000;

beforeEach(() => {
  vi.resetModules();
  now = launchTime + 1000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("verified Four metadata", () => {
  it("coalesces by token, filters fields, and signs cached images with the current key", async () => {
    const { metadata, peekMetadata } = await import("../server/metadata.ts");
    const upstream = vi.fn(async () => Response.json({ code: 0, data: {
      ...info, descr: "  示例\n\u202e代币\u0000 ", webUrl: "https://example.org/site",
      twitterUrl: "https://x.com/example", telegramUrl: "https://t.me/example",
      deboxUrl: "HTTPS://M.DEBOX.PRO/group?id=42",
      price: "0", wallet: creator, name: "spoof", launchTx: "0xbad",
    } }));
    vi.stubGlobal("fetch", upstream);
    vi.stubEnv("CAT_ICON_SIGNING_KEY", "first");
    expect(peekMetadata(address)).toEqual({});
    expect(upstream).not.toHaveBeenCalled();
    const [a, b] = await Promise.all([metadata(address), metadata(address.toLowerCase() as Address)]);
    expect(upstream).toHaveBeenCalledTimes(1);
    expect(upstream).toHaveBeenCalledWith(
      "https://four.meme/meme-api/v1/private/token/get/v2?address=" + address.toLowerCase(),
      expect.objectContaining({ redirect: "error", headers: { Accept: "application/json", "meme-network-code": "0" } }),
    );
    expect(a).toEqual(b);
    expect(a).toEqual({
      description: "示例 代币", launchedAt: 1798638552, creator, website: "https://example.org/site",
      twitter: "https://x.com/example", telegram: "https://t.me/example",
      debox: "https://m.debox.pro/group?id=42",
      image: expect.stringMatching(/^\/api\/spot\/icon\/[a-z0-9_-]{8,100}\?sig=[a-z0-9_-]{43}$/i),
    });
    vi.stubEnv("CAT_ICON_SIGNING_KEY", "rotated");
    expect(peekMetadata(address).image).not.toEqual(a.image);
    now += 1_800_000;
    expect(peekMetadata(address)).toEqual({});
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it.each([
    { code: 1, data: info }, { code: 0, data: { ...info, networkCode: "ETH" } },
    { code: 0, data: { ...info, address: creator } }, { code: 0, data: null },
  ])("ignores mismatched or failed responses and limits retries", async (body) => {
    const { metadata } = await import("../server/metadata.ts");
    const upstream = vi.fn(async () => Response.json(body));
    vi.stubGlobal("fetch", upstream);
    expect(await metadata(address)).toEqual({});
    expect(await metadata(address)).toEqual({});
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it("bounds text and discards invalid optional fields without losing the description", async () => {
    const { metadata } = await import("../server/metadata.ts");
    vi.stubGlobal("fetch", async () => Response.json({ code: 0, data: {
      ...info, descr: "猫".repeat(600), image: "https://evil.test/a.webp", launchTime: 100,
      userAddress: "invalid", webUrl: "https://a@evil.test", telegramUrl: "javascript:alert(1)",
      twitterUrl: "https://x.com.evil.test/name", deboxUrl: "https://debox.pro@evil.test/group",
    } }));
    expect(await metadata(address)).toEqual({ description: "猫".repeat(500) });
  });

  it("backs off globally on throttling and recovers after the negative TTL", async () => {
    const { metadata } = await import("../server/metadata.ts");
    const upstream = vi.fn(async () => Response.json({ code: 0, data: info }))
      .mockResolvedValueOnce(new Response(null, { status: 429 }));
    vi.stubGlobal("fetch", upstream);
    expect(await metadata(address)).toEqual({});
    expect(await metadata(creator)).toEqual({});
    expect(upstream).toHaveBeenCalledTimes(1);
    now += 61_000;
    expect((await metadata(address)).creator).toBe(creator);
  });

  it("evicts old metadata before expiry under a sustained stream of new listings", async () => {
    const { metadata, peekMetadata } = await import("../server/metadata.ts");
    vi.stubGlobal("fetch", async (url: string) => Response.json({
      code: 0, data: { networkCode: "BSC", address: new URL(url).searchParams.get("address"), descr: "猫" },
    }));
    for (let i = 1; i <= 513; i++) {
      now += 500;
      await metadata(token(i));
    }
    expect(peekMetadata(token(1))).toEqual({});
    expect(peekMetadata(token(2)).description).toBe("猫");
    expect(peekMetadata(token(513)).description).toBe("猫");
  });
});

describe("signed Four icons", () => {
  it("rejects untrusted origins, paths, formats and tampering before connecting", async () => {
    const { fourIconPath, getIcon } = await import("../server/icons.ts");
    const upstream = vi.fn();
    vi.stubGlobal("fetch", upstream);
    for (const url of [image + "?track=1", image.replace(".webp", ".svg"), image.replace("market/", "market/../"),
      image.replace(".meme/", ".meme.evil.test/"), image.replace("market/", "market/%2f"), image.replace("https:", "http:")])
      expect(fourIconPath(url)).toBeUndefined();
    const url = new URL(fourIconPath(image)!, "https://example.test");
    const key = url.pathname.split("/").at(-1)!;
    expect(await getIcon(key + "x", url.searchParams.get("sig"))).toBeUndefined();
    expect(await getIcon(key, "x".repeat(43))).toBeUndefined();
    expect(upstream).not.toHaveBeenCalled();
  });

  it("verifies signatures across instances and checks the raster header even if the MIME is wrong", async () => {
    vi.stubEnv("CAT_ICON_SIGNING_KEY", "fixture-four");
    const { fourIconPath } = await import("../server/icons.ts");
    const url = new URL(fourIconPath(image)!, "https://example.test");
    const key = url.pathname.split("/").at(-1)!;
    const sig = url.searchParams.get("sig");
    vi.resetModules();
    const { getIcon } = await import("../server/icons.ts");
    const webp = Buffer.from("524946468000000057454250", "hex");
    const upstream = vi.fn(async () => new Response(webp, { headers: { "content-type": "image/png" } }));
    vi.stubGlobal("fetch", upstream);
    expect(await getIcon(key, sig)).toEqual({ type: "image/webp", bytes: webp });
    vi.stubEnv("CAT_ICON_SIGNING_KEY", "rotated");
    expect(await getIcon(key, sig)).toBeUndefined();
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it("serves a re-encoded raster with a different extension and rejects SVG and oversized bodies", async () => {
    const { fourIconPath, getIcon } = await import("../server/icons.ts");
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
    const headers = { "content-type": "image/png" };
    const upstream = vi.fn().mockResolvedValueOnce(new Response(png, { headers }))
      .mockResolvedValueOnce(new Response("<svg/>", { headers }))
      .mockResolvedValueOnce(new Response(Buffer.concat([png, Buffer.alloc(256000)]), { headers }));
    vi.stubGlobal("fetch", upstream);
    const icon = (source: string) => {
      const url = new URL(fourIconPath(source)!, "https://example.test");
      return getIcon(url.pathname.split("/").at(-1)!, url.searchParams.get("sig"));
    };
    expect(await icon(image)).toEqual({ type: "image/png", bytes: png });
    expect(upstream).toHaveBeenCalledWith(image, expect.objectContaining({ redirect: "error" }));
    expect(await icon(image.replace("123", "124"))).toBeUndefined();
    expect(await icon(image.replace("123", "125"))).toBeUndefined();
  });
});
