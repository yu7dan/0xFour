import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { SingleFlightCache } from "./cache.ts";

// Sign only validated Four filenames. Instances share the signing key in production.
const localKey = randomBytes(32);
function iconSignature(key: string) {
  return createHmac("sha256", process.env.CAT_ICON_SIGNING_KEY || localKey)
    .update("0xcat:four-icon:v1:" + key)
    .digest("base64url");
}

const marketOrigin = "https://static.four.meme/market/";
const marketFile = /^([a-z0-9_-]{1,89})\.(webp|png|jpe?g|gif|avif)$/i;
export function fourIconPath(url: string) {
  if (!url.startsWith(marketOrigin)) return;
  const file = marketFile.exec(url.slice(marketOrigin.length));
  if (!file) return;
  const key = `four_${file[1]}_${file[2]}`;
  return "/api/spot/icon/" + key + "?sig=" + iconSignature(key);
}

// Also bound the decoded stream when upstream omits Content-Length or compresses it.
export async function readBounded(response: Response, limit: number) {
  if (!response.body || Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel();
    throw Error("invalid_body");
  }
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      throw Error("invalid_body");
    }
    parts.push(value);
  }
  if (!size) throw Error("empty_body");
  return Buffer.concat(parts, size);
}

// Four may re-encode an upload without changing its filename. Check the served
// media type against the file header, independent of the extension.
function raster(bytes: Buffer): string | undefined {
  if (bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.toString("latin1", 0, 8) === "\x89PNG\r\n\x1a\n") return "image/png";
  if (/^GIF8[79]a$/.test(bytes.toString("latin1", 0, 6))) return "image/gif";
  if (/^ftypavi[fs]$/.test(bytes.toString("latin1", 4, 12))) return "image/avif";
  return undefined;
}

const icons = new SingleFlightCache<{ type: string; bytes: Uint8Array } | null>({
  maxEntries: 120,
  ttlMs: 3_600_000,
});
export async function getIcon(key: string, sig?: string | null) {
  if (!key.startsWith("four_") || !sig || !/^[a-zA-Z0-9_-]{43}$/.test(sig)) return;
  const file = key.slice(5).replace(/_([^_]+)$/, ".$1");
  if (!marketFile.test(file) || !timingSafeEqual(Buffer.from(sig), Buffer.from(iconSignature(key)))) return;
  const url = marketOrigin + file;
  const result = await icons.getOrLoad(url, async () => {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(5000), redirect: "error" });
      const declared = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
      if (!response.ok || !declared || !/^image\/(png|webp|jpeg|avif|gif)$/.test(declared)) {
        await response.body?.cancel();
        throw Error("invalid_icon");
      }
      const bytes = await readBounded(response, 256000);
      const type = raster(bytes);
      if (!type) throw Error("invalid_raster");
      const icon = { type, bytes };
      icons.set(url, icon);
      return icon;
    } catch {
      icons.set(url, null, 30_000);
      return null;
    }
  }, 0);
  return result ?? undefined;
}
