/**
 * Pure WebCrypto PBKDF2-SHA256 + AES-256-GCM voucher file encryption/decryption.
 * Passphrase is never persisted; recovery is impossible if forgotten.
 */
export interface EncryptedVoucherFile {
  format: "0xfour-voucher-v1";
  kdf: "PBKDF2-SHA256";
  iterations: number;
  saltB64: string;
  ivB64: string;
  ciphertextB64: string;
  tokenHint?: string;
}

const DEFAULT_ITERATIONS = 150_000;
export const MIN_KDF_ITERATIONS = 100_000;
export const MAX_KDF_ITERATIONS = 600_000;
export const MAX_VOUCHER_FILE_BYTES = 16_384; // 16 KB hard ceiling against memory/CPU DoS

function toB64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin);
}

function fromB64(b64: string): Uint8Array {
  if (typeof b64 !== "string" || b64.length === 0 || b64.length > 8192) {
    throw new Error("invalid_base64_field");
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function deriveAesKey(passphrase: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const baseKey = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"]
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: salt as BufferSource, iterations, hash: "SHA-256" },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

export async function encryptVoucherFile(
  voucherCode: string,
  passphrase: string,
  tokenHint?: string
): Promise<string> {
  if (passphrase.length < 6) {
    throw new Error("passphrase_too_short");
  }
  const trimmed = voucherCode.trim();
  if (!trimmed.startsWith("0x4-v1-") || trimmed.length > 512) {
    throw new Error("invalid_voucher_code");
  }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(passphrase, salt, DEFAULT_ITERATIONS);
  const plain = new TextEncoder().encode(trimmed);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain));
  plain.fill(0);
  const payload: EncryptedVoucherFile = {
    format: "0xfour-voucher-v1",
    kdf: "PBKDF2-SHA256",
    iterations: DEFAULT_ITERATIONS,
    saltB64: toB64(salt),
    ivB64: toB64(iv),
    ciphertextB64: toB64(ct),
    ...(tokenHint ? { tokenHint: tokenHint.slice(0, 64) } : {}),
  };
  return JSON.stringify(payload, null, 2);
}

export async function decryptVoucherFile(jsonText: string, passphrase: string): Promise<string> {
  if (typeof jsonText !== "string" || new TextEncoder().encode(jsonText).byteLength > MAX_VOUCHER_FILE_BYTES) {
    throw new Error("voucher_file_too_large");
  }
  const parsed = JSON.parse(jsonText) as Partial<EncryptedVoucherFile>;
  if (
    !parsed ||
    typeof parsed !== "object" ||
    parsed.format !== "0xfour-voucher-v1" ||
    parsed.kdf !== "PBKDF2-SHA256" ||
    typeof parsed.saltB64 !== "string" ||
    typeof parsed.ivB64 !== "string" ||
    typeof parsed.ciphertextB64 !== "string"
  ) {
    throw new Error("invalid_voucher_file");
  }
  const iterations = parsed.iterations;
  if (
    typeof iterations !== "number" ||
    !Number.isInteger(iterations) ||
    iterations < MIN_KDF_ITERATIONS ||
    iterations > MAX_KDF_ITERATIONS
  ) {
    throw new Error("invalid_kdf_iterations");
  }
  const salt = fromB64(parsed.saltB64);
  const iv = fromB64(parsed.ivB64);
  const ct = fromB64(parsed.ciphertextB64);
  if (salt.byteLength < 16 || salt.byteLength > 32) {
    throw new Error("invalid_salt_length");
  }
  if (iv.byteLength !== 12) {
    throw new Error("invalid_iv_length");
  }
  if (ct.byteLength < 16 || ct.byteLength > 4096) {
    throw new Error("invalid_ciphertext_length");
  }

  const key = await deriveAesKey(passphrase, salt, iterations);
  const plain = new Uint8Array(
    await crypto.subtle.decrypt({ name: "AES-GCM", iv: iv as BufferSource }, key, ct as BufferSource)
  );
  const code = new TextDecoder().decode(plain).trim();
  plain.fill(0);
  if (!code.startsWith("0x4-v1-") || code.length > 512) {
    throw new Error("invalid_decrypted_voucher");
  }
  return code;
}
