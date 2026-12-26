import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import zlib from "node:zlib";
import { type Address, type Hex, type PublicClient } from "viem";
import {
  DEFAULT_PLANS,
  TESTNET_PLANS,
  encodeLaunchConfigParams,
} from "@0xfour/sdk";
import {
  CreationSignerService,
  DurableJobStore,
  MarketIndexer,
  MediaStore,
  RelayerService,
  SlidingWindowLimiter,
  createServiceHttpServer,
  deriveAesKey,
  extractMultipartFile,
  validateAndSanitizeImage,
} from "../src/index.js";

const tempDirs: string[] = [];
function makeTmpDir(): string {
  const d = mkdtempSync(resolve(tmpdir(), "0xfour-media-idx-"));
  tempDirs.push(d);
  return d;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function makeTestPng(width: number, height: number, extraText?: string): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const rawScanlines = Buffer.alloc(height * (1 + width * 3), 0x80);
  for (let y = 0; y < height; y++) rawScanlines[y * (1 + width * 3)] = 0;
  const idat = zlib.deflateSync(rawScanlines);
  const parts = [sig, pngChunk("IHDR", ihdr)];
  if (extraText) {
    parts.push(pngChunk("tEXt", Buffer.from(`Comment\0${extraText}`, "utf8")));
    parts.push(pngChunk("eXIf", Buffer.from("MM\0*GPS_LAT_SECRET", "utf8")));
  }
  parts.push(pngChunk("IDAT", idat));
  parts.push(pngChunk("IEND", Buffer.alloc(0)));
  return Buffer.concat(parts);
}

function makeTestJpeg(width: number, height: number, withExif = true): Buffer {
  const soi = Buffer.from([0xff, 0xd8]);
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]);
  const exifPayload = Buffer.from("Exif\0\0GPS_SECRET_COORDS", "ascii");
  const app1Len = Buffer.alloc(2);
  app1Len.writeUInt16BE(exifPayload.length + 2, 0);
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1]), app1Len, exifPayload]);
  const sof0 = Buffer.alloc(13);
  sof0[0] = 0xff;
  sof0[1] = 0xc0;
  sof0.writeUInt16BE(11, 2);
  sof0[4] = 8;
  sof0.writeUInt16BE(height, 5);
  sof0.writeUInt16BE(width, 7);
  sof0[9] = 1;
  sof0[10] = 1;
  sof0[11] = 0x11;
  sof0[12] = 0;
  const sos = Buffer.from([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x12, 0x34]);
  const eoi = Buffer.from([0xff, 0xd9]);
  return Buffer.concat(withExif ? [soi, app0, app1, sof0, sos, eoi] : [soi, app0, sof0, sos, eoi]);
}

describe("PR #22: MediaStore (EXIF stripping), CreationSigner 6-slot verification & MarketIndexer", () => {
  it("strips PNG tEXt/eXIf and JPEG APP1 EXIF metadata while enforcing dimension & format bounds", () => {
    const dirtyPng = makeTestPng(64, 64, "GPS_SECRET_LOCATION");
    expect(dirtyPng.toString("latin1")).toContain("GPS_SECRET_LOCATION");
    const cleanPng = validateAndSanitizeImage(dirtyPng);
    expect(cleanPng.ext).toBe(".png");
    expect(cleanPng.width).toBe(64);
    expect(cleanPng.height).toBe(64);
    expect(cleanPng.bytes.toString("latin1")).not.toContain("GPS_SECRET_LOCATION");
    expect(cleanPng.bytes.toString("latin1")).not.toContain("GPS_LAT_SECRET");

    const dirtyJpg = makeTestJpeg(128, 128, true);
    expect(dirtyJpg.toString("latin1")).toContain("GPS_SECRET_COORDS");
    const cleanJpg = validateAndSanitizeImage(dirtyJpg);
    expect(cleanJpg.ext).toBe(".jpg");
    expect(cleanJpg.width).toBe(128);
    expect(cleanJpg.bytes.toString("latin1")).not.toContain("GPS_SECRET_COORDS");

    // Trailing data appended after JPEG EOI must be stripped; truncated JPEG without EOI must be rejected
    const trailingJpg = Buffer.concat([makeTestJpeg(64, 64, false), Buffer.from("TRAILING_SECRET_PAYLOAD", "ascii")]);
    const strippedTrailing = validateAndSanitizeImage(trailingJpg);
    expect(strippedTrailing.bytes.toString("latin1")).not.toContain("TRAILING_SECRET_PAYLOAD");
    const truncatedJpg = makeTestJpeg(64, 64, false).subarray(0, -2);
    expect(() => validateAndSanitizeImage(truncatedJpg)).toThrow("truncated_jpeg_missing_eoi");

    // APP1 EXIF placed AFTER SOS and BEFORE EOI must ALSO be stripped!
    const baseJpg = makeTestJpeg(64, 64, false);
    const exifPayload = Buffer.from("Exif\0\0GPS_POST_SCAN_SECRET", "ascii");
    const app1Len = Buffer.alloc(2);
    app1Len.writeUInt16BE(exifPayload.length + 2, 0);
    const postScanApp1 = Buffer.concat([Buffer.from([0xff, 0xe1]), app1Len, exifPayload]);
    const postScanJpg = Buffer.concat([baseJpg.subarray(0, -2), postScanApp1, Buffer.from([0xff, 0xd9])]);
    expect(postScanJpg.toString("latin1")).toContain("GPS_POST_SCAN_SECRET");
    const cleanedPostScan = validateAndSanitizeImage(postScanJpg);
    expect(cleanedPostScan.bytes.toString("latin1")).not.toContain("GPS_POST_SCAN_SECRET");

    // Truncated WebP rejected; trailing bytes past RIFF stripped
    const vp8Body = Buffer.alloc(14, 0);
    vp8Body[3] = 0x9d;
    vp8Body[4] = 0x01;
    vp8Body[5] = 0x2a;
    vp8Body.writeUInt16LE(64, 6);
    vp8Body.writeUInt16LE(64, 8);
    const vp8Chunk = Buffer.concat([Buffer.from("VP8 ", "ascii"), Buffer.from([14, 0, 0, 0]), vp8Body]);
    const riffHeader = Buffer.alloc(12);
    riffHeader.write("RIFF", 0, "ascii");
    riffHeader.writeUInt32LE(4 + vp8Chunk.length, 4);
    riffHeader.write("WEBP", 8, "ascii");
    const cleanWebpInput = Buffer.concat([riffHeader, vp8Chunk, Buffer.from("TRAILING_WEBP_JUNK", "ascii")]);
    const sanitizedWebp = validateAndSanitizeImage(cleanWebpInput);
    expect(sanitizedWebp.ext).toBe(".webp");
    expect(sanitizedWebp.bytes.toString("latin1")).not.toContain("TRAILING_WEBP_JUNK");
    expect(() => validateAndSanitizeImage(Buffer.concat([riffHeader, vp8Chunk]).subarray(0, -2))).toThrow(
      "truncated_webp_riff"
    );

    expect(() => validateAndSanitizeImage(makeTestPng(8, 8))).toThrow("invalid_image_dimensions");
    expect(() => validateAndSanitizeImage(Buffer.from("not-an-image"))).toThrow("unsupported_image_format");
  });

  it("extracts multipart upload, persists content-addressed image & metadata, and rejects unhosted images or http links", () => {
    const dir = makeTmpDir();
    const store = new MediaStore({
      dataDir: dir,
      publicBase: "https://preview.0xfour.test",
      strictUploadOrigin: true,
    });

    const png = makeTestPng(64, 64, "STRIP_ME");
    const boundary = "----0xFourTestBoundary";
    const multipart = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="logo.png"\r\nContent-Type: image/png\r\n\r\n`),
      png,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const extracted = extractMultipartFile(multipart, `multipart/form-data; boundary=${boundary}`);
    expect(extracted).not.toBeNull();

    const saved = store.saveImage(extracted!);
    expect(saved.url).toMatch(/^https:\/\/preview\.0xfour\.test\/uploads\/[a-f0-9]{24}\.png$/);
    const readBack = store.readUpload(saved.filename);
    expect(readBack?.mime).toBe("image/png");
    expect(readBack?.bytes.toString("latin1")).not.toContain("STRIP_ME");

    // Reject unhosted external image
    const badImg = store.saveMetadata({
      name: "Bad",
      symbol: "BAD",
      image: "https://evil.example/logo.png",
    });
    expect(badImg.status).toBe(400);

    // Reject non-HTTPS social link
    const badLink = store.saveMetadata({
      name: "Good",
      symbol: "GOOD",
      image: saved.url,
      website: "http://insecure.example",
    });
    expect(badLink.status).toBe(400);

    // Accept valid uploaded image + HTTPS links
    const okMeta = store.saveMetadata({
      name: "Four Alpha",
      symbol: "falpha",
      description: "Privacy launch",
      image: saved.url,
      website: "https://0xfour.test",
      twitter: "https://x.com/0xfour",
    });
    expect(okMeta.status).toBe(200);
    if (okMeta.status === 200) {
      expect(okMeta.body.metadata.symbol).toBe("FALPHA");
      expect(okMeta.body.tokenUri).toMatch(/^https:\/\/preview\.0xfour\.test\/api\/metadata\/[a-f0-9]{24}\.json$/);
      expect(store.resolveLocalMetadataByUri(okMeta.body.tokenUri)?.image).toBe(saved.url);
      // Reject extra path segment and foreign origin with identical basename
      const fname = okMeta.body.tokenUri.split("/").pop()!;
      expect(store.resolveLocalMetadataByUri(`https://preview.0xfour.test/api/metadata/extra/${fname}`)).toBeNull();
      expect(store.resolveLocalMetadataByUri(`https://other.example/api/metadata/${fname}`)).toBeNull();
    }
  });

  it("enforces 6-slot initParams validation in CreationSignerService and supports testnet plans", async () => {
    const dir = makeTmpDir();
    const media = new MediaStore({
      dataDir: dir,
      publicBase: "https://preview.0xfour.test",
      strictUploadOrigin: true,
    });
    const uploaded = media.saveImage(makeTestPng(64, 64));
    const metaRes = media.saveMetadata({
      name: "Grad Test",
      symbol: "GRAD",
      description: "Hosted metadata",
      image: uploaded.url,
    });
    if (metaRes.status !== 200) throw new Error("meta save failed");

    const pool = "0xd20ae26A39193cCBD3dB18965Af596D1a72C66b1" as Address;
    const wbnb = "0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd" as Address;
    const caller = "0x1111111111111111111111111111111111111111" as Address;
    const issuer = new CreationSignerService({
      presetId: 9004001n,
      wrappedNative: wbnb,
      poolAddress: pool,
      media,
      signer: {
        signCreateTokenPayload: async () => ("0x" + "ab".repeat(65)) as Hex,
      },
    });

    const gradPlan = TESTNET_PLANS.find((p) => p.planId === "testnet-grad-001")!;
    const goodCustomData = encodeLaunchConfigParams({
      pool,
      denomination: gradPlan.d,
      capWei: 30_000_000_000_000_000n,
      maxParticipants: gradPlan.maxParticipants,
      startDelay: 0n,
      windowSeconds: gradPlan.windowSeconds,
      graceSeconds: gradPlan.graceSeconds,
      maxPriceWeiPerToken: gradPlan.maxPriceWeiPerToken,
      maxFeeBps: gradPlan.maxFeeBps,
    });

    // Reject arbitrary external HTTPS metadata URI and extra path segment when MediaStore is bound
    const extMeta = await issuer.issue({
      caller,
      request: {
        name: "Grad Test",
        symbol: "GRAD",
        iconURI: "https://evil.example/meta.json",
        planId: gradPlan.planId,
        capWei: "30000000000000000",
      },
      initParams: ["0x", "0x", "0x", "0x", "0x", goodCustomData],
    });
    expect(extMeta.status).toBe(400);

    const extraPathFname = metaRes.body.tokenUri.split("/").pop()!;
    const extraPathMeta = await issuer.issue({
      caller,
      request: {
        name: "Grad Test",
        symbol: "GRAD",
        iconURI: `https://preview.0xfour.test/api/metadata/extra/${extraPathFname}`,
        planId: gradPlan.planId,
        capWei: "30000000000000000",
      },
      initParams: ["0x", "0x", "0x", "0x", "0x", goodCustomData],
    });
    expect(extraPathMeta.status).toBe(400);

    // Reject non-zero startDelay in customDataParams
    const delayedCustomData = encodeLaunchConfigParams({
      pool,
      denomination: gradPlan.d,
      capWei: 30_000_000_000_000_000n,
      maxParticipants: gradPlan.maxParticipants,
      startDelay: 600n,
      windowSeconds: gradPlan.windowSeconds,
      graceSeconds: gradPlan.graceSeconds,
      maxPriceWeiPerToken: gradPlan.maxPriceWeiPerToken,
      maxFeeBps: gradPlan.maxFeeBps,
    });
    const badDelay = await issuer.issue({
      caller,
      request: {
        name: "Grad Test",
        symbol: "GRAD",
        iconURI: metaRes.body.tokenUri,
        planId: gradPlan.planId,
        capWei: "30000000000000000",
      },
      initParams: ["0x", "0x", "0x", "0x", "0x", delayedCustomData],
    });
    expect(badDelay.status).toBe(400);

    // Reject non-empty tradeParams (slot 3)
    const badSlot = await issuer.issue({
      caller,
      request: {
        name: "Grad Test",
        symbol: "GRAD",
        iconURI: metaRes.body.tokenUri,
        planId: gradPlan.planId,
        capWei: "30000000000000000",
      },
      initParams: ["0x", "0x", "0x", "0x1234", "0x", goodCustomData],
    });
    expect(badSlot.status).toBe(400);

    // Reject mismatched customData plan (using micro-001 customData with testnet-grad-001 planId)
    const micro = DEFAULT_PLANS[0]!;
    const wrongCustomData = encodeLaunchConfigParams({
      pool,
      denomination: micro.d,
      capWei: 30_000_000_000_000_000n,
      maxParticipants: micro.maxParticipants,
      startDelay: 0n,
      windowSeconds: micro.windowSeconds, // 300n != 180n
      graceSeconds: micro.graceSeconds,
      maxPriceWeiPerToken: micro.maxPriceWeiPerToken,
      maxFeeBps: micro.maxFeeBps,
    });
    const badPlan = await issuer.issue({
      caller,
      request: {
        name: "Grad Test",
        symbol: "GRAD",
        iconURI: metaRes.body.tokenUri,
        planId: gradPlan.planId,
        capWei: "30000000000000000",
      },
      initParams: ["0x", "0x", "0x", "0x", "0x", wrongCustomData],
    });
    expect(badPlan.status).toBe(400);

    // Valid hosted metadata + valid 6 slots passes
    const ok = await issuer.issue({
      caller,
      request: {
        name: "Grad Test",
        symbol: "GRAD",
        iconURI: metaRes.body.tokenUri,
        planId: gradPlan.planId,
        capWei: "30000000000000000",
      },
      initParams: ["0x", "0x", "0x", "0x", "0x", goodCustomData],
    });
    expect(ok.status).toBe(200);
  });

  it("indexes TokenCreated and TradeExecuted into SQLite and serves /api/tokens and /api/tokens/:addr over HTTP", async () => {
    const dir = makeTmpDir();
    const media = new MediaStore({
      dataDir: dir,
      publicBase: "https://preview.0xfour.test",
      strictUploadOrigin: true,
    });
    const img = media.saveImage(makeTestPng(64, 64));
    const meta = media.saveMetadata({
      name: "Indexed Alpha",
      symbol: "IALPHA",
      description: "Live indexed token",
      image: img.url,
    });
    if (meta.status !== 200) throw new Error("meta save failed");

    const core = "0x08f22A54069e3ec7B5AC97490295c8CEf4BA2f31" as Address;
    const pool = "0xd20ae26A39193cCBD3dB18965Af596D1a72C66b1" as Address;
    const wbnb = "0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd" as Address;
    const token = "0x4a74a60d7A3aC5fA80646C704C89D0982B41FD50" as Address;
    const vault = "0x2222222222222222222222222222222222222222" as Address;
    const customData = "0x3333333333333333333333333333333333333333" as Address;
    const creator = "0x4444444444444444444444444444444444444444" as Address;
    const nowSec = Math.floor(Date.now() / 1000);

    const mockClient = {
      getBlockNumber: async () => 1010n,
      getBlock: async ({ blockNumber }: { blockNumber: bigint }) => ({
        number: blockNumber,
        timestamp: BigInt(nowSec - 120 + Number(blockNumber - 1000n) * 3),
      }),
      getLogs: async ({ event }: { event: { name: string } }) => {
        if (event.name === "TokenCreated") {
          return [
            {
              blockNumber: 1001n,
              args: {
                requestId: 1n,
                presetId: 9004001n,
                creator,
                token,
                name: "Indexed Alpha",
                symbol: "IALPHA",
                maxSupply: 1_000_000_000n * 10n ** 18n,
                saleAmount: 800_000_000n * 10n ** 18n,
                raiseAmount: 50_000_000_000_000_000n,
                initialPrice: 62_500_000n,
                quoteAsset: wbnb,
                vault,
                customData,
                tokenMetaUri: meta.body.tokenUri,
              },
            },
          ];
        }
        if (event.name === "TradeExecuted") {
          return [
            {
              transactionHash: ("0x" + "aa".repeat(32)) as Hex,
              logIndex: 0,
              blockNumber: 1005n,
              args: {
                token,
                trader: pool,
                presetId: 9004001n,
                isBuy: true,
                tokenAmount: 400_000_000n * 10n ** 18n,
                curveQuoteAmount: 11_900_000_000_000_000n,
                traderQuoteAmount: 12_000_000_000_000_000n,
                lastPrice: 90_000_000n,
              },
            },
          ];
        }
        return [];
      },
      readContract: async ({ functionName }: { functionName: string }) => {
        if (functionName === "getLaunch") {
          return {
            status: 2,
            denomination: 10_000_000_000_000_000n,
            capWei: 12_000_000_000_000_000n,
            maxParticipants: 256,
            startTime: BigInt(nowSec - 500),
            endTime: BigInt(nowSec - 100),
            deadline: BigInt(nowSec + 3500),
            participantCount: 3,
            totalDeposited: 30_000_000_000_000_000n,
            netSpent: 12_000_000_000_000_000n,
            tokensAcquired: 400_000_000n * 10n ** 18n,
            tokenPerTicket: 133_333_333n * 10n ** 18n,
            refundPerTicket: 6_000_000_000_000_000n,
            claimedTokens: 0n,
            unclaimedTokens: 400_000_000n * 10n ** 18n,
            paidRefunds: 18_000_000_000_000_000n,
            dueRefunds: 0n,
            settledBlock: 1005n,
            finalRoot: 123456n,
          };
        }
        if (functionName === "isSettling") return false;
        if (functionName === "phase") return 1; // Trading
        if (functionName === "totalRaised") return 11_900_000_000_000_000n;
        if (functionName === "remainingForSale") return 400_000_000n * 10n ** 18n;
        return 0n;
      },
    } as unknown as PublicClient;

    const indexer = new MarketIndexer({
      dbPath: resolve(dir, "market.sqlite"),
      client: mockClient,
      core,
      pool,
      wbnb,
      presetId: 9004001n,
      deployBlock: 1000n,
      confirmations: 3n,
      media,
    });

    const syncRes = await indexer.syncOnce();
    expect(syncRes.tokenCount).toBe(1);
    expect(syncRes.indexedBlock).toBe(1007);

    const store = new DurableJobStore({
      dbPath: resolve(dir, "jobs.sqlite"),
      encryptionKey: deriveAesKey("test-key-0xfour"),
    });
    const relayer = new RelayerService({
      chainId: 97,
      pool,
      store,
      limiter: new SlidingWindowLimiter(),
      instanceId: "test",
      chain: {} as never,
    });
    const issuer = new CreationSignerService({
      presetId: 9004001n,
      wrappedNative: wbnb,
      poolAddress: pool,
      signer: { signCreateTokenPayload: async () => ("0x" + "11".repeat(65)) as Hex },
    });

    const srv = createServiceHttpServer({ store, relayer, issuer, media, indexer });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const addr = srv.address() as { port: number };
    const base = `http://127.0.0.1:${addr.port}`;

    try {
      const listRes = await fetch(`${base}/api/tokens`);
      expect(listRes.status).toBe(200);
      const listJson = (await listRes.json()) as { tokens: { symbol: string; metadata?: { image: string }; launch: { status: string } }[] };
      expect(listJson.tokens.length).toBe(1);
      expect(listJson.tokens[0]?.symbol).toBe("IALPHA");
      expect(listJson.tokens[0]?.metadata?.image).toBe(img.url);
      expect(listJson.tokens[0]?.launch.status).toBe("Settled");

      const detailRes = await fetch(`${base}/api/tokens/${token}`);
      expect(detailRes.status).toBe(200);
      const detailJson = (await detailRes.json()) as { candles: unknown[]; trades: unknown[] };
      expect(detailJson.candles.length).toBe(1);
      expect(detailJson.trades.length).toBe(1);
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
      indexer.close();
      store.close();
    }
  });

  it("does not skip failed block ranges during RPC outage, retries gaps cleanly, and blocks unconfirmed ensureTokenIndexed", async () => {
    const dir = makeTmpDir();
    const core = "0x08f22A54069e3ec7B5AC97490295c8CEf4BA2f31" as Address;
    const pool = "0xd20ae26A39193cCBD3dB18965Af596D1a72C66b1" as Address;
    const wbnb = "0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd" as Address;
    const token = "0x4a74a60d7A3aC5fA80646C704C89D0982B41FD50" as Address;
    const vault = "0x2222222222222222222222222222222222222222" as Address;
    const customData = "0x3333333333333333333333333333333333333333" as Address;
    const creator = "0x4444444444444444444444444444444444444444" as Address;

    let outage = true;
    const mockClient = {
      getBlockNumber: async () => 105n,
      getBlock: async ({ blockNumber }: { blockNumber: bigint }) => ({
        number: blockNumber,
        timestamp: 1700000000n + blockNumber * 3n,
      }),
      getLogs: async ({ event }: { event: { name: string } }) => {
        if (outage) throw new Error("rpc_transient_outage");
        if (event.name === "TokenCreated") {
          return [
            {
              blockNumber: 100n,
              args: {
                requestId: 7n,
                presetId: 9004001n,
                creator,
                token,
                name: "Recovered Token",
                symbol: "RECOV",
                maxSupply: 1_000_000_000n * 10n ** 18n,
                saleAmount: 800_000_000n * 10n ** 18n,
                raiseAmount: 50_000_000_000_000_000n,
                initialPrice: 62_500_000n,
                quoteAsset: wbnb,
                vault,
                customData,
                tokenMetaUri: "https://preview.0xfour.test/api/metadata/cccccccccccccccccccccccc.json",
              },
            },
          ];
        }
        return [];
      },
      readContract: async ({ functionName }: { functionName: string }) => {
        if (functionName === "tokens") {
          // createBlock = 104n > safeHead (102n) -> unconfirmed!
          return [1, creator, 9004001n, token, "Unconfirmed", "UNCF", 0n, 0n, 0n, wbnb, vault, wbnb, wbnb, wbnb, wbnb, customData, 104n, true, false, false];
        }
        return 0n;
      },
    } as unknown as PublicClient;

    const indexer = new MarketIndexer({
      dbPath: resolve(dir, "gap.sqlite"),
      client: mockClient,
      core,
      pool,
      wbnb,
      presetId: 9004001n,
      deployBlock: 100n,
      confirmations: 3n,
    });

    try {
      // Unconfirmed token (< 3 confirmations) MUST NOT be persisted by ensureTokenIndexed
      const unconf = await indexer.ensureTokenIndexed(token);
      expect(unconf).toBe(false);
      expect(indexer.countTokens()).toBe(0);

      // Tick 1 under RPC outage: cursor MUST NOT advance past block 100!
      const res1 = await indexer.syncOnce();
      expect(res1.indexedBlock).toBe(99);
      expect(indexer.getGaps().length).toBeGreaterThan(0);

      // Tick 2 after RPC recovers: gap retried and cleared, block 100 recovered!
      outage = false;
      const res2 = await indexer.syncOnce();
      expect(res2.tokenCount).toBe(1);
      expect(res2.indexedBlock).toBe(102);
      expect(indexer.getGaps().length).toBe(0);
    } finally {
      indexer.close();
    }
  });

  it("holds cursor and retries graduated Pair Swap failures on block 100 until Swap is recovered", async () => {
    const dir = makeTmpDir();
    const core = "0x08f22A54069e3ec7B5AC97490295c8CEf4BA2f31" as Address;
    const pool = "0xd20ae26A39193cCBD3dB18965Af596D1a72C66b1" as Address;
    const wbnb = "0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd" as Address;
    const token = "0x4a74a60d7A3aC5fA80646C704C89D0982B41FD50" as Address;
    const pair = "0x5555555555555555555555555555555555555555" as Address;
    const vault = "0x2222222222222222222222222222222222222222" as Address;
    const customData = "0x3333333333333333333333333333333333333333" as Address;
    const creator = "0x4444444444444444444444444444444444444444" as Address;

    let pairOutage = true;
    const mockClient = {
      getBlockNumber: async () => 103n,
      getBlock: async ({ blockNumber }: { blockNumber: bigint }) => ({
        number: blockNumber,
        timestamp: 1700000000n + blockNumber * 3n,
      }),
      getLogs: async ({ address, event, fromBlock, toBlock }: { address: Address; event: { name: string }; fromBlock: bigint; toBlock: bigint }) => {
        if (address.toLowerCase() === core.toLowerCase()) {
          if (fromBlock <= 100n && toBlock >= 100n) {
            if (event.name === "TokenCreated") {
              return [{
                blockNumber: 100n,
                args: {
                  requestId: 1n, presetId: 9004001n, creator, token,
                  name: "Grad Pair Token", symbol: "GPAIR",
                  maxSupply: 1_000_000_000n * 10n ** 18n, saleAmount: 800_000_000n * 10n ** 18n,
                  raiseAmount: 15_000_000_000_000_000n, initialPrice: 62_500_000n,
                  quoteAsset: wbnb, vault, customData, tokenMetaUri: "",
                },
              }];
            }
            if (event.name === "MigrateExecuted") {
              return [{ blockNumber: 100n, args: { presetId: 9004001n, token } }];
            }
          }
          return [];
        }
        if (address.toLowerCase() === pair.toLowerCase()) {
          if (pairOutage) throw new Error("pair_swap_rpc_outage");
          if (fromBlock <= 100n && toBlock >= 100n) {
            return [{
              transactionHash: ("0x" + "cc".repeat(32)) as Hex,
              logIndex: 1,
              blockNumber: 100n,
              args: {
                sender: creator,
                amount0In: 0n,
                amount1In: 10_000_000_000_000_000n,
                amount0Out: 100_000_000n * 10n ** 18n,
                amount1Out: 0n,
                to: creator,
              },
            }];
          }
        }
        return [];
      },
      readContract: async ({ functionName }: { functionName: string }) => {
        if (functionName === "getPair") return pair;
        if (functionName === "token0") return token;
        if (functionName === "getReserves") return [500_000_000n * 10n ** 18n, 15_000_000_000_000_000n, 1700000300];
        if (functionName === "phase") return 4; // Migrated
        if (functionName === "getLaunch") return { status: 2, denomination: 10_000_000_000_000_000n, capWei: 30_000_000_000_000_000n, maxParticipants: 256, participantCount: 3, startTime: 1n, endTime: 2n, deadline: 3n };
        if (functionName === "isSettling") return false;
        return 0n;
      },
    } as unknown as PublicClient;

    const indexer = new MarketIndexer({
      dbPath: resolve(dir, "pair-gap.sqlite"),
      client: mockClient,
      core,
      pool,
      wbnb,
      presetId: 9004001n,
      deployBlock: 100n,
      confirmations: 3n,
    });

    try {
      // Tick 1: Core succeeds on block 100, Pair Swap fails -> cursor MUST NOT advance to 100!
      const r1 = await indexer.syncOnce();
      expect(r1.indexedBlock).toBe(99);
      expect(indexer.getGaps().length).toBeGreaterThan(0);

      // Tick 2: Pair RPC recovers -> block 100 Swap is indexed, gap cleared, cursor advances to 100!
      pairOutage = false;
      const r2 = await indexer.syncOnce();
      expect(r2.indexedBlock).toBe(100);
      expect(indexer.getGaps().length).toBe(0);
      const detail = await indexer.getTokenDetail(token);
      expect(detail?.trades.length).toBe(1);
      expect(detail?.trades[0]?.venue).toBe("pcs");
    } finally {
      indexer.close();
    }
  });

  it("holds cursor and retries when factory.getPair fails on graduation block 100 until Pair and Swap are both recovered", async () => {
    const dir = makeTmpDir();
    const core = "0x08f22A54069e3ec7B5AC97490295c8CEf4BA2f31" as Address;
    const pool = "0xd20ae26A39193cCBD3dB18965Af596D1a72C66b1" as Address;
    const wbnb = "0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd" as Address;
    const token = "0x4a74a60d7A3aC5fA80646C704C89D0982B41FD50" as Address;
    const pair = "0x6666666666666666666666666666666666666666" as Address;
    const vault = "0x2222222222222222222222222222222222222222" as Address;
    const customData = "0x3333333333333333333333333333333333333333" as Address;
    const creator = "0x4444444444444444444444444444444444444444" as Address;

    let failGetPair = true;
    const mockClient = {
      getBlockNumber: async () => 103n,
      getBlock: async ({ blockNumber }: { blockNumber: bigint }) => ({
        number: blockNumber,
        timestamp: 1700000000n + blockNumber * 3n,
      }),
      getLogs: async ({ address, event, fromBlock, toBlock }: { address: Address; event: { name: string }; fromBlock: bigint; toBlock: bigint }) => {
        if (address.toLowerCase() === core.toLowerCase()) {
          if (fromBlock <= 100n && toBlock >= 100n) {
            if (event.name === "TokenCreated") {
              return [{
                blockNumber: 100n,
                args: {
                  requestId: 1n, presetId: 9004001n, creator, token,
                  name: "GetPair Retry Token", symbol: "GPRT",
                  maxSupply: 1_000_000_000n * 10n ** 18n, saleAmount: 800_000_000n * 10n ** 18n,
                  raiseAmount: 15_000_000_000_000_000n, initialPrice: 62_500_000n,
                  quoteAsset: wbnb, vault, customData, tokenMetaUri: "",
                },
              }];
            }
            if (event.name === "MigrateExecuted") {
              return [{ blockNumber: 100n, args: { presetId: 9004001n, token } }];
            }
          }
          return [];
        }
        if (address.toLowerCase() === pair.toLowerCase() && fromBlock <= 100n && toBlock >= 100n) {
          return [{
            transactionHash: ("0x" + "dd".repeat(32)) as Hex,
            logIndex: 2,
            blockNumber: 100n,
            args: {
              sender: creator,
              amount0In: 0n,
              amount1In: 10_000_000_000_000_000n,
              amount0Out: 100_000_000n * 10n ** 18n,
              amount1Out: 0n,
              to: creator,
            },
          }];
        }
        return [];
      },
      readContract: async ({ functionName }: { functionName: string }) => {
        if (functionName === "getPair") {
          if (failGetPair) throw new Error("factory_rpc_error");
          return pair;
        }
        if (functionName === "token0") return token;
        if (functionName === "getReserves") return [500_000_000n * 10n ** 18n, 15_000_000_000_000_000n, 1700000300];
        if (functionName === "phase") return 4;
        if (functionName === "getLaunch") return { status: 2, denomination: 10_000_000_000_000_000n, capWei: 30_000_000_000_000_000n, maxParticipants: 256, participantCount: 3, startTime: 1n, endTime: 2n, deadline: 3n };
        if (functionName === "isSettling") return false;
        return 0n;
      },
    } as unknown as PublicClient;

    const indexer = new MarketIndexer({
      dbPath: resolve(dir, "getpair-gap.sqlite"),
      client: mockClient,
      core,
      pool,
      wbnb,
      presetId: 9004001n,
      deployBlock: 100n,
      confirmations: 3n,
    });

    try {
      // Tick 1: factory.getPair throws at graduation block 100 -> cursor MUST stay at 99 & gap recorded!
      const r1 = await indexer.syncOnce();
      expect(r1.indexedBlock).toBe(99);
      expect(indexer.getGaps().length).toBeGreaterThan(0);

      // Tick 2: factory.getPair recovers -> graduation pair saved, block 100 Swap indexed, gap cleared, cursor = 100!
      failGetPair = false;
      const r2 = await indexer.syncOnce();
      expect(r2.indexedBlock).toBe(100);
      expect(indexer.getGaps().length).toBe(0);
      const detail = await indexer.getTokenDetail(token);
      expect(detail?.token.pairAddress).toBe(pair);
      expect(detail?.trades.length).toBe(1);
      expect(detail?.trades[0]?.venue).toBe("pcs");
    } finally {
      indexer.close();
    }
  });
});
