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

const ITERATIONS = 150_000;

function toB64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin);
}

function fromB64(b64: string): Uint8Array {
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
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(passphrase, salt, ITERATIONS);
  const plain = new TextEncoder().encode(voucherCode.trim());
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain));
  plain.fill(0);
  const payload: EncryptedVoucherFile = {
    format: "0xfour-voucher-v1",
    kdf: "PBKDF2-SHA256",
    iterations: ITERATIONS,
    saltB64: toB64(salt),
    ivB64: toB64(iv),
    ciphertextB64: toB64(ct),
    ...(tokenHint ? { tokenHint } : {}),
  };
  return JSON.stringify(payload, null, 2);
}

export async function decryptVoucherFile(jsonText: string, passphrase: string): Promise<string> {
  const parsed = JSON.parse(jsonText) as Partial<EncryptedVoucherFile>;
  if (
    parsed.format !== "0xfour-voucher-v1" ||
    parsed.kdf !== "PBKDF2-SHA256" ||
    !parsed.saltB64 ||
    !parsed.ivB64 ||
    !parsed.ciphertextB64
  ) {
    throw new Error("invalid_voucher_file");
  }
  const salt = fromB64(parsed.saltB64);
  const iv = fromB64(parsed.ivB64);
  const ct = fromB64(parsed.ciphertextB64);
  const iterations = Number(parsed.iterations ?? ITERATIONS);
  const key = await deriveAesKey(passphrase, salt, iterations);
  const plain = new Uint8Array(
    await crypto.subtle.decrypt({ name: "AES-GCM", iv: iv as BufferSource }, key, ct as BufferSource)
  );
  const code = new TextDecoder().decode(plain).trim();
  plain.fill(0);
  if (!code.startsWith("0x4-v1-")) {
    throw new Error("invalid_decrypted_voucher");
  }
  return code;
}
