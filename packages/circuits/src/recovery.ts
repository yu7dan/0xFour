/**
 * RecoveryCode encoding (RFC 4648 uppercase unpadded Base32, 58-char payload)
 * and HKDF-SHA256 rejection-sampled secret derivation into (0, BN254_FR).
 * Works identically in Node.js and modern browsers via Web Crypto / subtle SHA-256.
 */
import { assertCanonicalField, BN254_FR } from "./constants.js";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const RECOVERY_PREFIX = "0x4-v1-";
const CHECKSUM_DOMAIN = new TextEncoder().encode("0x4-v1");
const HKDF_SALT = new TextEncoder().encode("0xFour/v1/claim");

function getCrypto(): Crypto {
  if (typeof globalThis.crypto !== "undefined" && globalThis.crypto.subtle) {
    return globalThis.crypto;
  }
  throw new Error("Web Crypto API is unavailable in this runtime");
}

function concatBytes(...arrays: Uint8Array[]): Uint8Array {
  const total = arrays.reduce((acc, a) => acc + a.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

export function encodeBase32Unpadded(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let output = "";
  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | bytes[i]!;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31]!;
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31]!;
  }
  return output;
}

export function decodeBase32Unpadded(input: string): Uint8Array {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx < 0) throw new Error("Invalid Base32 character in RecoveryCode");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  // Reject non-zero trailing pad bits for canonical RFC 4648 encoding.
  if (bits > 0 && ((value << (8 - bits)) & 0xff) !== 0) {
    throw new Error("Non-canonical Base32 trailing bits in RecoveryCode");
  }
  return new Uint8Array(out);
}

async function sha256(data: Uint8Array): Promise<Uint8Array> {
  const digest = await getCrypto().subtle.digest("SHA-256", data as BufferSource);
  return new Uint8Array(digest);
}

async function hmacSha256(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const cryptoKey = await getCrypto().subtle.importKey(
    "raw",
    key as BufferSource,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await getCrypto().subtle.sign("HMAC", cryptoKey, data as BufferSource);
  return new Uint8Array(sig);
}

async function hkdfSha256SingleBlock(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array): Promise<Uint8Array> {
  const prk = await hmacSha256(salt, ikm);
  const t1 = await hmacSha256(prk, concatBytes(info, new Uint8Array([1])));
  return t1;
}

export function bigIntToBe32(value: bigint): Uint8Array {
  if (value < 0n || value >= 1n << 256n) {
    throw new RangeError(`Value out of uint256 range: ${value}`);
  }
  const out = new Uint8Array(32);
  let v = value;
  for (let i = 31; i >= 0; i--) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

export function u32ToBe4(value: number): Uint8Array {
  if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
    throw new RangeError(`Value out of uint32 range: ${value}`);
  }
  return new Uint8Array([(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff]);
}

export function be32ToBigInt(bytes: Uint8Array): bigint {
  if (bytes.length !== 32) throw new Error(`Expected 32 bytes, got ${bytes.length}`);
  let v = 0n;
  for (let i = 0; i < 32; i++) {
    v = (v << 8n) | BigInt(bytes[i]!);
  }
  return v;
}

export function generateRandomSeed(): Uint8Array {
  const seed = new Uint8Array(32);
  getCrypto().getRandomValues(seed);
  return seed;
}

export async function encodeRecoveryCode(seed: Uint8Array): Promise<string> {
  if (seed.length !== 32) throw new Error("Recovery seed must be exactly 32 bytes");
  const digest = await sha256(concatBytes(CHECKSUM_DOMAIN, seed));
  const payload = concatBytes(seed, digest.slice(0, 4)); // 36 bytes -> 58 Base32 chars
  const encoded = encodeBase32Unpadded(payload);
  if (encoded.length !== 58) {
    throw new Error(`Unexpected Base32 length: ${encoded.length}`);
  }
  return `${RECOVERY_PREFIX}${encoded}`;
}

export async function decodeRecoveryCode(code: string): Promise<Uint8Array> {
  const trimmed = code.trim();
  if (!trimmed.startsWith(RECOVERY_PREFIX)) {
    throw new Error("Invalid RecoveryCode prefix (expected 0x4-v1-)");
  }
  const body = trimmed.slice(RECOVERY_PREFIX.length);
  if (body.length !== 58) {
    throw new Error(`Invalid RecoveryCode payload length (expected 58, got ${body.length})`);
  }
  const decoded = decodeBase32Unpadded(body);
  if (decoded.length !== 36) {
    throw new Error(`Invalid RecoveryCode decoded length: ${decoded.length}`);
  }
  // Canonical re-encoding check
  if (encodeBase32Unpadded(decoded) !== body) {
    throw new Error("Non-canonical RecoveryCode encoding");
  }
  const seed = decoded.slice(0, 32);
  const checksum = decoded.slice(32, 36);
  const expectedDigest = await sha256(concatBytes(CHECKSUM_DOMAIN, seed));
  for (let i = 0; i < 4; i++) {
    if (checksum[i] !== expectedDigest[i]) {
      throw new Error("Invalid RecoveryCode checksum");
    }
  }
  return seed;
}

/**
 * Derives canonical secret scalar `0 < s < BN254_FR` via HKDF-SHA256 rejection sampling.
 */
export async function deriveClaimSecret(
  seed: Uint8Array,
  domainLaunch: bigint,
  maxAttempts = 1024
): Promise<{ secret: bigint; counter: number }> {
  if (seed.length !== 32) throw new Error("Seed must be 32 bytes");
  assertCanonicalField(domainLaunch, "domainLaunch");
  const dlBytes = bigIntToBe32(domainLaunch);
  for (let counter = 0; counter < maxAttempts; counter++) {
    const info = concatBytes(dlBytes, u32ToBe4(counter));
    const block = await hkdfSha256SingleBlock(seed, HKDF_SALT, info);
    const candidate = be32ToBigInt(block);
    if (candidate > 0n && candidate < BN254_FR) {
      return { secret: candidate, counter };
    }
  }
  throw new Error("HKDF rejection sampling exhausted without finding valid scalar");
}
