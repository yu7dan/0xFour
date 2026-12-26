/**
 * Content-addressed Logo upload (PNG / JPEG / WebP with EXIF/metadata stripping)
 * and immutable token metadata JSON hosting for 0xFour Launch Studio.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
export const MIN_IMAGE_DIM = 16;
export const MAX_IMAGE_DIM = 4096;

export interface SanitizedImage {
  ext: ".png" | ".jpg" | ".webp";
  mime: "image/png" | "image/jpeg" | "image/webp";
  width: number;
  height: number;
  bytes: Buffer;
}

export interface TokenMetadataPayload {
  name: string;
  symbol: string;
  description: string;
  image: string;
  links: {
    website: string;
    twitter: string;
    telegram: string;
  };
  updated_at: string;
}

function atomicWriteIfAbsent(targetPath: string, data: Buffer | string): void {
  if (fs.existsSync(targetPath)) return;
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${targetPath}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, data);
  try {
    fs.renameSync(tmp, targetPath);
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      // ignore cleanup error
    }
    if (!fs.existsSync(targetPath)) throw err;
  }
}

/**
 * Strip all ancillary/metadata chunks from PNG, keeping ONLY critical image chunks
 * (IHDR, PLTE, tRNS, IDAT, IEND) and verifying IHDR dimensions.
 */
function sanitizePng(buf: Buffer): SanitizedImage {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buf.length < 33 || !buf.subarray(0, 8).equals(sig)) {
    throw new Error("invalid_png_signature");
  }
  const keepTypes = new Set(["IHDR", "PLTE", "tRNS", "IDAT", "IEND"]);
  const chunks: Buffer[] = [sig];
  const idatParts: Buffer[] = [];
  let offset = 8;
  let width = 0;
  let height = 0;
  let sawIhdr = false;
  let sawIdat = false;
  let sawIend = false;

  while (offset + 12 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString("ascii");
    const total = 12 + len;
    if (offset + total > buf.length) {
      throw new Error("truncated_png_chunk");
    }
    if (type === "IHDR") {
      if (len !== 13) throw new Error("invalid_png_ihdr");
      width = buf.readUInt32BE(offset + 8);
      height = buf.readUInt32BE(offset + 12);
      sawIhdr = true;
    }
    if (type === "IDAT") {
      sawIdat = true;
      idatParts.push(buf.subarray(offset + 8, offset + 8 + len));
    }
    if (type === "IEND") {
      if (len !== 0) throw new Error("invalid_png_iend");
      sawIend = true;
    }
    if (keepTypes.has(type)) {
      chunks.push(buf.subarray(offset, offset + total));
    }
    offset += total;
    if (sawIend) break;
  }

  if (!sawIhdr || !sawIdat || !sawIend) {
    throw new Error("incomplete_png");
  }
  if (width < MIN_IMAGE_DIM || height < MIN_IMAGE_DIM || width > MAX_IMAGE_DIM || height > MAX_IMAGE_DIM) {
    throw new Error("invalid_image_dimensions");
  }
  // Bounded inflate validation of IDAT payload to reject truncated/corrupted pixel streams
  try {
    zlib.inflateSync(Buffer.concat(idatParts), { maxOutputLength: 64 * 1024 * 1024 });
  } catch {
    throw new Error("invalid_png_idat");
  }
  return {
    ext: ".png",
    mime: "image/png",
    width,
    height,
    bytes: Buffer.concat(chunks),
  };
}

/**
 * Strip EXIF/XMP/IPTC/Comment segments (APP1..APP15, COM) from JPEG and verify SOF dimensions.
 */
function sanitizeJpeg(buf: Buffer): SanitizedImage {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) {
    throw new Error("invalid_jpeg_signature");
  }
  const out: Buffer[] = [Buffer.from([0xff, 0xd8])];
  let offset = 2;
  let width = 0;
  let height = 0;
  let sawSos = false;

  const sofMarkers = new Set([
    0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
  ]);

  while (offset < buf.length) {
    if (buf[offset] !== 0xff) {
      throw new Error("invalid_jpeg_marker");
    }
    while (offset < buf.length && buf[offset] === 0xff) offset++;
    if (offset >= buf.length) break;
    const marker = buf[offset]!;
    offset++;

    if (marker === 0xd9) {
      out.push(Buffer.from([0xff, 0xd9]));
      break;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      out.push(Buffer.from([0xff, marker]));
      continue;
    }
    if (offset + 2 > buf.length) throw new Error("truncated_jpeg_segment");
    const segLen = buf.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > buf.length) throw new Error("invalid_jpeg_segment_length");

    if (sofMarkers.has(marker)) {
      if (segLen < 7) throw new Error("invalid_jpeg_sof");
      height = buf.readUInt16BE(offset + 3);
      width = buf.readUInt16BE(offset + 5);
    }

    if (marker === 0xda) {
      // Start of Scan: stream-copy SOS + entropy data, stripping any APP1..APP15 / COM markers
      // placed between scans or before EOI, and rejecting truncated streams missing EOI (FF D9).
      const scanHeaderEnd = offset + segLen;
      out.push(Buffer.from([0xff, 0xda]));
      out.push(buf.subarray(offset, scanHeaderEnd));

      let segStart = scanHeaderEnd;
      let p = scanHeaderEnd;
      let sawEoi = false;

      while (p + 1 < buf.length) {
        if (buf[p] === 0xff) {
          const next = buf[p + 1]!;
          if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) {
            p += 2;
            continue;
          }
          if (next === 0xff) {
            p += 1;
            continue;
          }
          // Flush accumulated entropy-coded bytes before this marker
          if (p > segStart) {
            out.push(buf.subarray(segStart, p));
          }
          if (next === 0xd9) {
            out.push(Buffer.from([0xff, 0xd9]));
            sawEoi = true;
            break;
          }
          if (p + 3 >= buf.length) break;
          const innerLen = buf.readUInt16BE(p + 2);
          if (innerLen < 2 || p + 2 + innerLen > buf.length) break;

          const isMetaBetweenScans = (next >= 0xe1 && next <= 0xef) || next === 0xfe;
          if (!isMetaBetweenScans) {
            out.push(buf.subarray(p, p + 2 + innerLen));
          }
          p += 2 + innerLen;
          segStart = p;
          continue;
        }
        p++;
      }

      if (!sawEoi) {
        throw new Error("truncated_jpeg_missing_eoi");
      }
      sawSos = true;
      break;
    }

    // Strip APP1..APP15 (EXIF, XMP, ICC, Adobe, GPS) and COM (0xFE)
    const isStrippedMeta = (marker >= 0xe1 && marker <= 0xef) || marker === 0xfe;
    if (!isStrippedMeta) {
      out.push(Buffer.from([0xff, marker]));
      out.push(buf.subarray(offset, offset + segLen));
    }
    offset += segLen;
  }

  if (!sawSos || width < MIN_IMAGE_DIM || height < MIN_IMAGE_DIM || width > MAX_IMAGE_DIM || height > MAX_IMAGE_DIM) {
    throw new Error("invalid_jpeg_image");
  }
  return {
    ext: ".jpg",
    mime: "image/jpeg",
    width,
    height,
    bytes: Buffer.concat(out),
  };
}

/**
 * Strip EXIF/XMP metadata chunks from WebP and verify dimensions.
 */
function sanitizeWebp(buf: Buffer): SanitizedImage {
  if (
    buf.length < 30 ||
    buf.subarray(0, 4).toString("ascii") !== "RIFF" ||
    buf.subarray(8, 12).toString("ascii") !== "WEBP"
  ) {
    throw new Error("invalid_webp_signature");
  }
  const riffSize = buf.readUInt32LE(4);
  if (riffSize < 12 || 8 + riffSize > buf.length) {
    throw new Error("truncated_webp_riff");
  }
  const riffEnd = 8 + riffSize;
  const chunkFourCC = buf.subarray(12, 16).toString("ascii");
  let width = 0;
  let height = 0;

  if (chunkFourCC === "VP8 ") {
    if (riffEnd < 30 || buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) {
      throw new Error("invalid_webp_vp8");
    }
    width = buf.readUInt16LE(26) & 0x3fff;
    height = buf.readUInt16LE(28) & 0x3fff;
  } else if (chunkFourCC === "VP8L") {
    if (riffEnd < 25 || buf[20] !== 0x2f) throw new Error("invalid_webp_vp8l");
    const bits = buf.readUInt32LE(21);
    width = (bits & 0x3fff) + 1;
    height = ((bits >> 14) & 0x3fff) + 1;
  } else if (chunkFourCC === "VP8X") {
    if (riffEnd < 30) throw new Error("invalid_webp_vp8x");
    width = 1 + (buf[24]! | (buf[25]! << 8) | (buf[26]! << 16));
    height = 1 + (buf[27]! | (buf[28]! << 8) | (buf[29]! << 16));
  } else {
    throw new Error("unsupported_webp_chunk");
  }

  if (width < MIN_IMAGE_DIM || height < MIN_IMAGE_DIM || width > MAX_IMAGE_DIM || height > MAX_IMAGE_DIM) {
    throw new Error("invalid_image_dimensions");
  }

  // Strictly walk all RIFF chunks inside riffEnd, reject truncated chunks, strip EXIF/XMP/ICCP
  // and any trailing bytes past RIFF, and re-emit a clean framed RIFF/WEBP container.
  const allowedChunks = new Set(["VP8 ", "VP8L", "VP8X", "ALPH", "ANIM", "ANMF"]);
  const keptChunks: Buffer[] = [];
  let offset = 12;
  let sawFrameChunk = false;
  while (offset < riffEnd) {
    if (offset + 8 > riffEnd) throw new Error("truncated_webp_chunk_header");
    const id = buf.subarray(offset, offset + 4).toString("ascii");
    const size = buf.readUInt32LE(offset + 4);
    const padded = size + (size % 2);
    if (offset + 8 + padded > riffEnd) throw new Error("truncated_webp_chunk_body");
    if (allowedChunks.has(id)) {
      const chunk = Buffer.from(buf.subarray(offset, offset + 8 + padded));
      if (id === "VP8X") {
        // Clear ICCP (0x20), EXIF (0x08), XMP (0x04) flags
        chunk[8] = chunk[8]! & ~0x2c;
      } else if (id === "VP8 " || id === "VP8L" || id === "ANMF") {
        sawFrameChunk = true;
      }
      keptChunks.push(chunk);
    }
    offset += 8 + padded;
  }

  if (!sawFrameChunk) {
    throw new Error("incomplete_webp");
  }

  const payload = Buffer.concat([Buffer.from("WEBP", "ascii"), ...keptChunks]);
  const header = Buffer.alloc(8);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(payload.length, 4);
  return {
    ext: ".webp",
    mime: "image/webp",
    width,
    height,
    bytes: Buffer.concat([header, payload]),
  };
}

export function validateAndSanitizeImage(raw: Buffer): SanitizedImage {
  if (!raw || raw.length === 0) throw new Error("empty_image");
  if (raw.length > MAX_IMAGE_BYTES) throw new Error("image_too_large");

  if (raw.length >= 8 && raw[0] === 0x89 && raw[1] === 0x50 && raw[2] === 0x4e && raw[3] === 0x47) {
    return sanitizePng(raw);
  }
  if (raw.length >= 4 && raw[0] === 0xff && raw[1] === 0xd8) {
    return sanitizeJpeg(raw);
  }
  if (
    raw.length >= 12 &&
    raw.subarray(0, 4).toString("ascii") === "RIFF" &&
    raw.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return sanitizeWebp(raw);
  }
  throw new Error("unsupported_image_format");
}

export function extractMultipartFile(body: Buffer, contentType: string): Buffer | null {
  const m = contentType.match(/boundary=(?:"([^"]+)"|([^\s;]+))/i);
  if (!m) return null;
  const boundary = `--${m[1] || m[2]}`;
  const delim = Buffer.from(boundary, "utf8");
  const headerSep = Buffer.from("\r\n\r\n", "utf8");

  let pos = body.indexOf(delim);
  while (pos !== -1) {
    pos += delim.length;
    if (body.subarray(pos, pos + 2).toString("utf8") === "--") break;
    if (body[pos] === 0x0d && body[pos + 1] === 0x0a) pos += 2;

    const headerEnd = body.indexOf(headerSep, pos);
    if (headerEnd === -1) break;
    const headers = body.subarray(pos, headerEnd).toString("utf8");
    const dataStart = headerEnd + 4;
    const nextDelim = body.indexOf(delim, dataStart);
    if (nextDelim === -1) break;

    let dataEnd = nextDelim;
    if (dataEnd >= 2 && body[dataEnd - 2] === 0x0d && body[dataEnd - 1] === 0x0a) {
      dataEnd -= 2;
    }

    if (/name="file"/i.test(headers) || /filename="/i.test(headers)) {
      return body.subarray(dataStart, dataEnd);
    }
    pos = nextDelim;
  }
  return null;
}

function isSafeHttpsLink(raw: string): boolean {
  const s = raw.trim();
  if (!s) return true;
  return /^https:\/\/[^\s/$.?#].[^\s]*$/i.test(s);
}

export class MediaStore {
  readonly uploadsDir: string;
  readonly metadataDir: string;
  readonly publicBase: string;
  readonly strictUploadOrigin: boolean;

  constructor(opts: {
    dataDir: string;
    publicBase: string;
    strictUploadOrigin?: boolean;
  }) {
    this.uploadsDir = path.join(opts.dataDir, "uploads");
    this.metadataDir = path.join(opts.dataDir, "metadata");
    this.publicBase = opts.publicBase.replace(/\/+$/, "");
    this.strictUploadOrigin = opts.strictUploadOrigin ?? true;
    fs.mkdirSync(this.uploadsDir, { recursive: true });
    fs.mkdirSync(this.metadataDir, { recursive: true });
  }

  saveImage(raw: Buffer): {
    url: string;
    filename: string;
    sha256: string;
    width: number;
    height: number;
    mime: string;
  } {
    const clean = validateAndSanitizeImage(raw);
    const sha256 = crypto.createHash("sha256").update(clean.bytes).digest("hex");
    const filename = `${sha256.slice(0, 24)}${clean.ext}`;
    const fullPath = path.join(this.uploadsDir, filename);
    atomicWriteIfAbsent(fullPath, clean.bytes);
    return {
      url: `${this.publicBase}/uploads/${filename}`,
      filename,
      sha256,
      width: clean.width,
      height: clean.height,
      mime: clean.mime,
    };
  }

  readUpload(filenameRaw: string): { bytes: Buffer; mime: string } | null {
    if (!/^[a-f0-9]{24}\.(png|jpg|webp)$/.test(filenameRaw)) return null;
    const fullPath = path.join(this.uploadsDir, filenameRaw);
    if (!fs.existsSync(fullPath)) return null;
    const ext = path.extname(filenameRaw);
    const mime = ext === ".png" ? "image/png" : ext === ".jpg" ? "image/jpeg" : "image/webp";
    return { bytes: fs.readFileSync(fullPath), mime };
  }

  saveMetadata(input: {
    name?: string;
    symbol?: string;
    description?: string;
    image?: string;
    website?: string;
    twitter?: string;
    telegram?: string;
  }): { status: 200; body: { tokenUri: string; metadata: TokenMetadataPayload } } | { status: 400; body: { error: string } } {
    const name = String(input.name ?? "").trim();
    const symbol = String(input.symbol ?? "").trim().toUpperCase();
    const description = String(input.description ?? "").trim();
    const image = String(input.image ?? "").trim();
    const website = String(input.website ?? "").trim();
    const twitter = String(input.twitter ?? "").trim();
    const telegram = String(input.telegram ?? "").trim();

    if (!name || name.length > 64 || !symbol || symbol.length > 16) {
      return { status: 400, body: { error: "invalid_name_or_symbol" } };
    }
    if (description.length > 500) {
      return { status: 400, body: { error: "description_too_long" } };
    }
    if (!image) {
      return { status: 400, body: { error: "missing_image" } };
    }

    const expectedPrefix = `${this.publicBase}/uploads/`;
    if (this.strictUploadOrigin) {
      if (!image.startsWith(expectedPrefix)) {
        return { status: 400, body: { error: "image_must_be_uploaded" } };
      }
      const fname = image.slice(expectedPrefix.length);
      if (!/^[a-f0-9]{24}\.(png|jpg|webp)$/.test(fname) || !fs.existsSync(path.join(this.uploadsDir, fname))) {
        return { status: 400, body: { error: "uploaded_image_not_found" } };
      }
    } else if (!/^https?:\/\/.+/.test(image) && !/^ipfs:\/\/.+/.test(image)) {
      return { status: 400, body: { error: "invalid_image_uri" } };
    }

    if (!isSafeHttpsLink(website) || !isSafeHttpsLink(twitter) || !isSafeHttpsLink(telegram)) {
      return { status: 400, body: { error: "links_must_use_https" } };
    }

    const canonicalForHash = JSON.stringify({
      name,
      symbol,
      description,
      image,
      links: { website, twitter, telegram },
    });
    const hash = crypto.createHash("sha256").update(canonicalForHash).digest("hex");
    const filename = `${hash.slice(0, 24)}.json`;
    const fullPath = path.join(this.metadataDir, filename);

    let metadata: TokenMetadataPayload;
    if (fs.existsSync(fullPath)) {
      metadata = JSON.parse(fs.readFileSync(fullPath, "utf8")) as TokenMetadataPayload;
    } else {
      metadata = {
        name,
        symbol,
        description,
        image,
        links: { website, twitter, telegram },
        updated_at: new Date().toISOString(),
      };
      atomicWriteIfAbsent(fullPath, JSON.stringify(metadata, null, 2));
    }

    return {
      status: 200,
      body: {
        tokenUri: `${this.publicBase}/api/metadata/${filename}`,
        metadata,
      },
    };
  }

  readMetadata(filenameRaw: string): TokenMetadataPayload | null {
    if (!/^[a-f0-9]{24}\.json$/.test(filenameRaw)) return null;
    const fullPath = path.join(this.metadataDir, filenameRaw);
    if (!fs.existsSync(fullPath)) return null;
    return JSON.parse(fs.readFileSync(fullPath, "utf8")) as TokenMetadataPayload;
  }

  /**
   * Strictly verifies that `uri` matches `${publicBase}/api/metadata/<24hex>.json` with
   * zero extra path segments, query strings, fragments, or foreign origins.
   */
  parseCanonicalMetadataFilename(uri: string): string | null {
    const prefix = `${this.publicBase}/api/metadata/`;
    if (!uri.startsWith(prefix)) return null;
    const rest = uri.slice(prefix.length);
    if (!/^[a-f0-9]{24}\.json$/.test(rest)) return null;
    return rest;
  }

  resolveLocalMetadataByUri(uri: string): TokenMetadataPayload | null {
    const fname = this.parseCanonicalMetadataFilename(uri);
    if (!fname) return null;
    return this.readMetadata(fname);
  }
}
