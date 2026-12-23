import { ethers } from "ethers";
import {
  deriveVaultKey,
  vaultKeys,
  mergeVault,
  type VaultContents,
  type VaultData,
} from "./vaultBackup";
import type { LocalReceipt, StealthPosition, ZkIdentityPass } from "./api";

export const deviceKey = "zeroxfour_device_v1";
export const privateKeys = [deviceKey, ...Object.values(vaultKeys)];
export const idleMs = 15 * 60 * 1000;
// A lock broadcast between tabs of the same browser. Only a change matters;
// the value never describes accounts, orders or keys.
export const lockKey = "zeroxfour_lock_v1";
export function broadcastLock(store: Storage) {
  try {
    store.setItem(lockKey, `${Date.now()}-${Math.random()}`);
  } catch {
    // Storage may be unavailable; this tab still locks locally.
  }
}
const encoder = new TextEncoder();
const aad = encoder.encode("0xFour-device-v1");
const legacy = (store: Storage) =>
  Object.values(vaultKeys).map((k) => store.getItem(k));
export function deviceMode(store: Storage) {
  if (store.getItem(deviceKey) !== null) return "unlock";
  return legacy(store).some((v) => v !== null) ? "migrate" : "create";
}
type Mode = ReturnType<typeof deviceMode>;
function requireValid(condition: unknown): asserts condition {
  if (!condition) throw Error("Invalid vault data");
}
function validate(data: VaultContents) {
  requireValid(Array.isArray(data.orders) && Array.isArray(data.positions));
  requireValid(
    data.orders.every(
      (r) =>
        ethers.isAddress(r.committer) &&
        ethers.isAddress(r.tokenAddress) &&
        ethers.isHexString(r.commitHash, 32) &&
        ethers.isHexString(r.commitId, 32),
    ),
  );
  requireValid(
    data.positions.every(
      (p) =>
        ethers.isAddress(p.tokenAddress) &&
        ethers.isAddress(p.stealthAddress) &&
        ethers.isHexString(p.stealthPrivateKey, 32),
    ),
  );
  requireValid(
    typeof data.identity?.commitmentDec === "string" &&
      typeof data.identity.secretDec === "string",
  );
}
async function seal(data: VaultContents, key: CryptoKey, salt: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const result = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: aad },
    key,
    encoder.encode(JSON.stringify(data)),
  );
  return JSON.stringify({
    v: 1,
    salt,
    iv: ethers.hexlify(iv),
    ciphertext: ethers.encodeBase64(new Uint8Array(result)),
  });
}
async function unseal(text: string, key: CryptoKey) {
  const e = JSON.parse(text);
  requireValid(
    e.v === 1 &&
      ethers.isHexString(e.iv, 12) &&
      typeof e.ciphertext === "string",
  );
  const clear = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: Uint8Array.from(ethers.getBytes(e.iv)),
      additionalData: aad,
    },
    key,
    Uint8Array.from(ethers.decodeBase64(e.ciphertext)),
  );
  const data: VaultContents = JSON.parse(new TextDecoder().decode(clear));
  validate(data);
  return data;
}

async function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  // Web Locks serializes tabs. Also compare the exact stored revision before
  // each synchronous write so an older unlocked tab cannot overwrite changes.
  if (typeof navigator !== "undefined" && navigator.locks)
    return navigator.locks.request(deviceKey, fn);
  return fn();
}

export class DeviceVault {
  private listeners = new Set<() => void>();
  private queue = Promise.resolve();
  private constructor(
    private store: Storage,
    private revision: string,
    private salt: string,
    private key: CryptoKey | null,
    private data: VaultContents | null,
  ) {}
  static async open(
    store: Storage,
    mode: Mode,
    password: string,
    create: () => Promise<ZkIdentityPass>,
    signal?: AbortSignal,
  ) {
    return exclusive(async () => {
      const original = store.getItem(deviceKey);
      const raw = legacy(store);
      const assertCurrent = () => {
        signal?.throwIfAborted();
        if (
          store.getItem(deviceKey) !== original ||
          !legacy(store).every((v, i) => v === raw[i]) ||
          deviceMode(store) !== mode
        )
          throw Error("Vault changed");
      };
      assertCurrent();
      const salt =
        original === null
          ? ethers.hexlify(crypto.getRandomValues(new Uint8Array(16)))
          : JSON.parse(original).salt;
      requireValid(ethers.isHexString(salt, 16));
      const key = await deriveVaultKey(
        password,
        Uint8Array.from(ethers.getBytes(salt)),
      );
      let data: VaultContents, revision: string;
      if (original !== null) {
        data = await unseal(original, key);
        revision = original;
      } else {
        data = {
          orders: JSON.parse(raw[0] ?? "[]"),
          positions: JSON.parse(raw[1] ?? "[]"),
          identity: raw[2] === null ? await create() : JSON.parse(raw[2]),
        };
        validate(data);
        revision = await seal(data, key, salt);
        assertCurrent();
        store.setItem(deviceKey, revision);
        // Leave the old records intact on quota failure, failed read-back or
        // interrupted migration. On the next unlock cleanup resumes below.
        const written = store.getItem(deviceKey);
        requireValid(
          written === revision &&
            JSON.stringify(await unseal(written, key)) === JSON.stringify(data),
        );
      }
      signal?.throwIfAborted();
      requireValid(store.getItem(deviceKey) === revision);
      const keys = Object.keys(vaultKeys) as (keyof typeof vaultKeys)[];
      const remaining = legacy(store);
      if (
        !remaining.every(
          (v, i) =>
            v === null ||
            JSON.stringify(JSON.parse(v)) === JSON.stringify(data[keys[i]]),
        )
      )
        throw Error("Legacy conflict");
      keys.forEach((k, i) => {
        if (remaining[i] !== null) store.removeItem(vaultKeys[k]);
      });
      return new DeviceVault(store, revision, salt, key, data);
    });
  }
  snapshot = () => this.data;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private notify() {
    this.listeners.forEach((fn) => fn());
  }
  lock = () => {
    this.key = null;
    this.data = null;
    this.notify();
  };
  assertOpen() {
    if (!this.key || !this.data) throw Error("Vault locked");
    if (
      this.store.getItem(deviceKey) !== this.revision ||
      legacy(this.store).some((v) => v !== null)
    ) {
      this.lock();
      throw Error("Vault changed");
    }
  }
  private update(fn: (current: VaultContents) => VaultContents) {
    const next = this.queue.then(() =>
      exclusive(async () => {
        this.assertOpen();
        const nextData = fn(this.data!);
        const text = await seal(nextData, this.key!, this.salt);
        this.assertOpen();
        this.store.setItem(deviceKey, text);
        this.revision = text;
        this.data = nextData;
        this.notify();
      }),
    );
    this.queue = next.catch(() => {});
    return next;
  }
  setIdentity(identity: ZkIdentityPass) {
    return this.update((data) => ({ ...data, identity }));
  }
  restore(backup: VaultData, expected: string, replace: boolean) {
    return this.update((data) => mergeVault(data, backup, expected, replace));
  }
  savePosition(position: StealthPosition) {
    return this.update((data) => ({
      ...data,
      positions: addPosition(data.positions, position),
    }));
  }
  // A chain read can promote the draft while a wallet response is in flight.
  // A late wallet response must never regress the order or overwrite its key.
  recordSubmission(
    draft: LocalReceipt,
    result: { depositTx: string } | { declined: true },
  ) {
    return this.update((data) => {
      const orders = data.orders.map((r) => {
        if (
          r.commitHash !== draft.commitHash ||
          r.committer.toLowerCase() !== draft.committer.toLowerCase()
        )
          return r;
        if ("depositTx" in result) {
          requireValid(ethers.isHexString(result.depositTx, 32));
          requireValid(!r.depositTx || r.depositTx === result.depositTx);
          return { ...r, depositTx: result.depositTx, declined: false };
        }
        return r.commitId === r.commitHash && !r.depositTx
          ? { ...r, declined: true }
          : r;
      });
      return { ...data, orders };
    });
  }
  saveReceipt(r: LocalReceipt, position?: StealthPosition) {
    return this.update((data) => {
      const orders = [...data.orders];
      const i = orders.findIndex(
        (x) =>
          x.commitHash === r.commitHash &&
          x.committer.toLowerCase() === r.committer.toLowerCase(),
      );
      if (i === -1) orders.unshift(r);
      else {
        const old = orders[i];
        requireValid(
          old.commitId === r.commitHash || old.commitId === r.commitId,
        );
        orders[i] = {
          ...old,
          ...r,
          ...(r.commitId !== r.commitHash && old.declined
            ? { declined: false }
            : {}),
          revealed: old.revealed || r.revealed,
          refunded: old.refunded || r.refunded,
        };
      }
      return {
        ...data,
        orders,
        positions: position
          ? addPosition(data.positions, position)
          : data.positions,
      };
    });
  }
}
function addPosition(list: StealthPosition[], p: StealthPosition) {
  const prior = list.find((x) => x.id === p.id);
  if (!prior) return [p, ...list];
  requireValid(
    prior.stealthPrivateKey === p.stealthPrivateKey && prior.owner === p.owner,
  );
  return list;
}
