import type { Address } from "viem";
import type { LocalHandle } from "./types.js";
import { SdkClientError } from "./errors.js";

export interface SecretTicketRecord {
  seed: Uint8Array;
  secret: bigint;
  depositor: Address;
  token: Address;
  chainId: number;
  launchId: bigint;
  domainLaunch: bigint;
  tier: number;
  commitment: bigint;
  nullifier: bigint;
  index?: number;
  backupConfirmed: boolean;
}

/**
 * Instance-scoped private in-memory vault mapping opaque non-serializable `LocalHandle`
 * tokens to sensitive ticket material. Secrets never touch localStorage, DOM, logs, or errors.
 */
export class TicketVault {
  private readonly records = new WeakMap<LocalHandle, SecretTicketRecord>();

  createHandle(record: SecretTicketRecord): LocalHandle {
    // Empty frozen object has zero enumerable keys -> JSON.stringify(handle) === "{}"
    const token = Object.freeze(Object.create(null)) as LocalHandle;
    this.records.set(token, record);
    return token;
  }

  get(ticket: LocalHandle): SecretTicketRecord {
    if (!ticket || typeof ticket !== "object") {
      throw new SdkClientError("invalidRecovery", { retryable: false });
    }
    const rec = this.records.get(ticket);
    if (!rec) {
      throw new SdkClientError("invalidRecovery", { retryable: false });
    }
    return rec;
  }

  release(ticket: LocalHandle): void {
    if (!ticket || typeof ticket !== "object") return;
    const rec = this.records.get(ticket);
    if (rec) {
      rec.seed.fill(0);
      rec.secret = 0n;
      rec.commitment = 0n;
      rec.nullifier = 0n;
      rec.backupConfirmed = false;
      this.records.delete(ticket);
    }
  }
}

export function constantTimeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i]! ^ b[i]!;
  }
  return diff === 0;
}
