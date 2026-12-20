import { ethers } from "ethers";
import type { LocalReceipt, StealthPosition, ZkIdentityPass } from "./api";

export const maxBackupBytes = 4 * 1024 * 1024;
export const vaultKeys = {
  orders: "zeroxfour_receipts_v2",
  positions: "zeroxfour_stealth_vault_v2",
  identity: "zeroxfour_zk_pass_v2",
};
export interface Scope {
  chain: number;
  deployment: string;
  router: string;
  wallet: string;
}
export interface VaultData {
  scope: Scope;
  orders: LocalReceipt[];
  positions: StealthPosition[];
  identity: ZkIdentityPass;
}
type Commit = (...values: bigint[]) => Promise<string>;
export interface OrderWitness {
  secretDec: string;
  rootDec: string;
  pathElements: string[];
  pathIndices: number[];
}
export const fieldModulus =
  21888242871839275222246405745257275088548364400416034343698204186575808495617n;
export async function validateWitness(
  w: OrderWitness,
  hash: Commit,
  expectedRoot?: string,
) {
  check(decimal(w.secretDec) && BigInt(w.secretDec) < 1n << 248n);
  check(decimal(w.rootDec) && BigInt(w.rootDec) < fieldModulus);
  if (expectedRoot !== undefined)
    check(BigInt(expectedRoot) === BigInt(w.rootDec));
  check(Array.isArray(w.pathElements) && w.pathElements.length === 12);
  check(Array.isArray(w.pathIndices) && w.pathIndices.length === 12);
  let node = BigInt(await hash(BigInt(w.secretDec)));
  for (let i = 0; i < 12; i++) {
    const element = w.pathElements[i],
      side = w.pathIndices[i];
    check(
      decimal(element) &&
        BigInt(element) < fieldModulus &&
        (side === 0 || side === 1),
    );
    const sibling = BigInt(element);
    node = BigInt(await (side ? hash(sibling, node) : hash(node, sibling)));
  }
  check(node.toString() === w.rootDec);
}
const format = "0xFour-vault-v1";
const encoder = new TextEncoder();
const random = (size: number) => crypto.getRandomValues(new Uint8Array(size));
function check(value: unknown): asserts value {
  if (!value) throw Error("Invalid backup");
}
function bytes(s: string, length?: number) {
  check(typeof s === "string" && ethers.isHexString(s, length ?? true));
  return Uint8Array.from(ethers.getBytes(s));
}
export async function deriveVaultKey(
  password: string,
  salt: Uint8Array<ArrayBuffer>,
) {
  check(password.trim().length >= 12 && password.length <= 1024);
  const raw = await crypto.subtle.importKey(
    "raw",
    encoder.encode(password),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: 600000 },
    raw,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}
function params(iv: Uint8Array<ArrayBuffer>) {
  return { name: "AES-GCM", iv, additionalData: encoder.encode(format) };
}
export async function encryptVault(data: VaultData, password: string) {
  const salt = random(16),
    iv = random(12);
  const encrypted = await crypto.subtle.encrypt(
    params(iv),
    await deriveVaultKey(password, salt),
    encoder.encode(JSON.stringify(data)),
  );
  const file = JSON.stringify({
    format,
    salt: ethers.hexlify(salt),
    iv: ethers.hexlify(iv),
    data: ethers.encodeBase64(new Uint8Array(encrypted)),
  });
  check(file.length <= maxBackupBytes);
  return file;
}
export async function decryptVault(
  file: string,
  password: string,
  scope: Scope,
  commit: Commit,
): Promise<VaultData> {
  check(file.length <= maxBackupBytes);
  const envelope = JSON.parse(file);
  check(envelope.format === format && typeof envelope.data === "string");
  const decrypted = await crypto.subtle.decrypt(
    params(bytes(envelope.iv, 12)),
    await deriveVaultKey(password, bytes(envelope.salt, 16)),
    Uint8Array.from(ethers.decodeBase64(envelope.data)),
  );
  const data: VaultData = JSON.parse(new TextDecoder().decode(decrypted));
  await validateVault(data, scope, commit);
  return data;
}

const decimal = (x: string) => typeof x === "string" && /^\d{1,78}$/.test(x);
const validTime = (n: number) => Number.isSafeInteger(n) && n > 0;
const same = (a: string, b: string) =>
  ethers.getAddress(a) === ethers.getAddress(b);
function unique(list: string[]) {
  check(new Set(list).size === list.length);
}
function requireScope(s: Scope, scope: Scope) {
  if (
    s.chain !== scope.chain ||
    s.deployment !== scope.deployment ||
    !same(s.router, scope.router) ||
    !same(s.wallet, scope.wallet)
  )
    throw Error("Scope mismatch");
}
export async function validateVault(
  data: VaultData,
  scope: Scope,
  commit: Commit,
) {
  const { identity, orders, positions } = data;
  requireScope(data.scope, scope);
  check(Array.isArray(orders) && Array.isArray(positions));
  check(
    decimal(identity.secretDec) &&
      BigInt(identity.secretDec) < 1n << 248n &&
      decimal(identity.commitmentDec),
  );
  check(validTime(identity.createdAt) && typeof identity.label === "string");
  check((await commit(BigInt(identity.secretDec))) === identity.commitmentDec);
  const start = scope.chain === 31337 ? Date.parse(scope.deployment) : 0;
  function destination(p: LocalReceipt | StealthPosition) {
    check(
      validTime(p.createdAt) &&
        p.createdAt >= start &&
        ethers.isAddress(p.tokenAddress),
    );
    check(
      typeof p.tokenSymbol === "string" && ethers.isHexString(p.viewTag, 1),
    );
    if (p.stealthPrivateKey === "") {
      check(
        "commitHash" in p &&
          same(p.stealthAddress, scope.wallet) &&
          p.ephemeralPubKey === "0x02",
      );
    } else {
      check(
        ethers.isHexString(p.stealthPrivateKey, 32) &&
          ethers.isHexString(p.ephemeralPubKey, 33),
      );
      check(
        same(
          ethers.computeAddress(new ethers.SigningKey(p.stealthPrivateKey)),
          p.stealthAddress,
        ),
      );
    }
  }
  for (const p of positions) {
    destination(p);
    check(
      p.owner &&
        same(p.owner, scope.wallet) &&
        (p.source === "stealth_buy" || p.source === "reveal"),
    );
    check(p.id === [p.tokenAddress, p.stealthAddress].join("-").toLowerCase());
  }
  for (const r of orders) {
    destination(r);
    if (r.witness !== undefined) await validateWitness(r.witness, commit);
    check(
      same(r.committer, scope.wallet) &&
        ethers.isHexString(r.commitId, 32) &&
        ethers.isHexString(r.salt, 32),
    );
    check(
      typeof r.revealed === "boolean" &&
        (r.refunded === undefined || typeof r.refunded === "boolean"),
    );
    check(
      (r.depositTx === undefined || ethers.isHexString(r.depositTx, 32)) &&
        (r.declined === undefined || typeof r.declined === "boolean") &&
        !(r.declined && (r.depositTx || r.commitId !== r.commitHash)),
    );
    check(decimal(r.minTokensOutWei) && BigInt(r.minTokensOutWei) > 0n);
    const spend = ethers.parseEther(r.actualSpendBnb);
    check(spend > 0n && spend <= ethers.parseEther(r.bucketBnb));
    check(
      r.commitHash ===
        ethers.keccak256(
          ethers.AbiCoder.defaultAbiCoder().encode(
            ["address", "address", "uint256", "uint256", "bytes32"],
            [
              r.tokenAddress,
              r.stealthAddress,
              spend,
              r.minTokensOutWei,
              r.salt,
            ],
          ),
        ),
    );
  }
  unique(orders.map((r) => r.commitHash));
  unique(orders.map((r) => r.commitId.toLowerCase()));
  unique(positions.map((p) => p.id));
}

// Both inputs have been checked locally. Compare the contents, not just
// counts. Never return private fields in a UI summary.
export function backupCoverage(current: VaultData, file: VaultData) {
  requireScope(file.scope, current.scope);
  const orders = new Map(file.orders.map((r) => [r.commitHash, r]));
  const positions = new Map(file.positions.map((p) => [p.id, p]));
  let newOrders = orders.size,
    newAccounts = positions.size;
  let receipts = 0,
    paths = 0,
    requiredPaths = 0,
    keys = 0;
  for (const r of current.orders) {
    const other = orders.get(r.commitHash);
    if (other) newOrders--;
    if (
      other &&
      other.bucketBnb === r.bucketBnb &&
      (r.commitId === r.commitHash || other.commitId === r.commitId) &&
      (!r.depositTx ||
        r.depositTx.toLowerCase() === other.depositTx?.toLowerCase()) &&
      !!r.declined === !!other.declined &&
      other.stealthPrivateKey.toLowerCase() ===
        r.stealthPrivateKey?.toLowerCase()
    )
      receipts++;
    if (r.witness) {
      requiredPaths++;
      if (
        other?.witness?.secretDec === r.witness.secretDec &&
        other.witness.rootDec === r.witness.rootDec
      )
        paths++;
    }
  }
  for (const p of current.positions) {
    if (positions.has(p.id)) newAccounts--;
    if (
      positions.get(p.id)?.stealthPrivateKey.toLowerCase() ===
      p.stealthPrivateKey.toLowerCase()
    )
      keys++;
  }
  const identity =
    current.identity.commitmentDec === file.identity.commitmentDec;
  return {
    identity,
    receipts,
    paths,
    requiredPaths,
    keys,
    complete:
      identity &&
      receipts === current.orders.length &&
      paths === requiredPaths &&
      keys === current.positions.length,
    newOrders,
    newAccounts,
  };
}

export type VaultContents = Pick<
  VaultData,
  "identity" | "orders" | "positions"
>;

// Pure merge. The caller persists the entire encrypted result in a single write.
export function mergeVault(
  current: VaultContents,
  data: VaultData,
  expectedIdentity: string,
  replace: boolean,
): VaultContents {
  const { identity: previous } = current;
  check(previous.commitmentDec === expectedIdentity);
  const receipts = [...current.orders];
  const accounts = [...current.positions];
  for (const r of data.orders) {
    const found = receipts.findIndex(
      (x) => x.commitHash === r.commitHash && same(x.committer, r.committer),
    );
    check(
      !receipts.some(
        (x, i) =>
          i !== found && x.commitId.toLowerCase() === r.commitId.toLowerCase(),
      ),
    );
    if (found < 0) receipts.unshift(r);
    else {
      const local = receipts[found];
      check(
        local.commitId === local.commitHash ||
          r.commitId === r.commitHash ||
          local.commitId === r.commitId,
      );
      check(
        ethers.parseEther(r.bucketBnb) === ethers.parseEther(local.bucketBnb),
      );
      const merged =
        local.commitId === r.commitHash && r.commitId !== r.commitHash
          ? r
          : local;
      const tx = merged.depositTx ?? local.depositTx ?? r.depositTx;
      const combined = tx
        ? { ...merged, depositTx: tx, declined: false }
        : merged.commitId === merged.commitHash &&
            (local.declined || r.declined)
          ? { ...merged, declined: true }
          : merged;
      const witness = local.witness ?? r.witness;
      receipts[found] = witness ? { ...combined, witness } : combined;
    }
  }
  for (const p of data.positions) {
    const found = accounts.find((x) => x.id === p.id);
    if (!found) accounts.unshift(p);
    else
      check(
        found.stealthPrivateKey === p.stealthPrivateKey &&
          (!found.owner || same(found.owner, data.scope.wallet)),
      );
  }
  return {
    orders: receipts,
    positions: accounts,
    identity: replace ? data.identity : previous,
  };
}
