import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

export interface EncryptedBlob {
  v: 1;
  iv: string;
  tag: string;
  ct: string;
}

export function deriveAesKey(rawKeyHex?: string): Buffer {
  if (rawKeyHex && /^0x?[0-9a-fA-F]{64}$/.test(rawKeyHex)) {
    return Buffer.from(rawKeyHex.replace(/^0x/, ""), "hex");
  }
  if (rawKeyHex && rawKeyHex.length > 0) {
    return createHash("sha256").update(rawKeyHex).digest();
  }
  // Ephemeral 256-bit key for isolated tests when no persistent key is configured.
  return randomBytes(32);
}

export function encryptJson(key: Buffer, value: unknown): string {
  if (key.length !== 32) throw new Error("AES-256-GCM key must be 32 bytes");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const plaintext = Buffer.from(JSON.stringify(value), "utf8");
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  const blob: EncryptedBlob = {
    v: 1,
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    ct: ct.toString("base64"),
  };
  return JSON.stringify(blob);
}

export function decryptJson<T>(key: Buffer, encoded: string): T {
  const blob = JSON.parse(encoded) as EncryptedBlob;
  if (blob.v !== 1) throw new Error("Unsupported encrypted blob version");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(blob.iv, "base64"));
  decipher.setAuthTag(Buffer.from(blob.tag, "base64"));
  const pt = Buffer.concat([
    decipher.update(Buffer.from(blob.ct, "base64")),
    decipher.final(),
  ]);
  return JSON.parse(pt.toString("utf8")) as T;
}

export function sha256HexString(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}
