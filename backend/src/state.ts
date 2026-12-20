import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { validateManifest, verifyProofFiles, type Profile } from "./deployment";

// The same deployment and proving artifacts must survive an application upgrade.
export function statePaths(root: string, profile: Profile, volume?: string) {
  const beta = profile === "testnet";
  if (beta && volume && !path.isAbsolute(volume))
    throw Error("Absolute state path required");
  const base = beta && volume ? volume : root;
  return {
    manifest: path.join(
      base,
      "deployments",
      beta ? "bsc-testnet.json" : "local-fork.json",
    ),
    proof: path.join(base, "circuits/build"),
    data: path.join(base, "backend/data", beta ? "testnet" : ""),
  };
}

// Local disk only. SQLite releases the exclusive lock on process death,
// even after SIGKILL. Never unlink the file while the volume is in service.
export function lockTestnet(data: string) {
  fs.mkdirSync(data, { recursive: true, mode: 0o700 });
  const file = path.join(data, ".instance.sqlite");
  const existing = fs.lstatSync(file, { throwIfNoEntry: false });
  if (existing && (!existing.isFile() || existing.nlink !== 1))
    throw Error("Unsafe instance lock");
  const db = new DatabaseSync(file);
  try {
    db.exec("PRAGMA busy_timeout=0; BEGIN EXCLUSIVE");
  } catch {
    db.close();
    throw Error("Cannot exclusively lock testnet data");
  }
  return () => db.close();
}

export function atomicWrite(file: string, data: string | Buffer) {
  // No partial JSON, allowlist or image is served if the process exits mid-write.
  const tmp = path.join(path.dirname(file), "." + randomUUID() + ".tmp");
  try {
    fs.writeFileSync(tmp, data, { mode: 0o600, flag: "wx", flush: true });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

const fixed = [
  "deployments/bsc-testnet.json",
  "circuits/build/eligibility_js/eligibility.wasm",
  "circuits/build/eligibility_final.zkey",
];
const folders: Record<string, RegExp> = {
  uploads: /^[a-f0-9]{20}\.(png|jpg|webp)$/,
  metadata: /^[a-f0-9]{16}\.json$/,
  allowlists: /^0x[a-f0-9]{64}\.json$/,
  "relay/bsc-testnet": /^97-0x[0-9a-fA-F]{40}\.json$/,
};
function digest(buf: Buffer) {
  return createHash("sha256").update(buf).digest("hex");
}
function regular(root: string, rel: string) {
  const file = path.join(root, rel);
  if (fs.realpathSync(file) !== file || !fs.lstatSync(file).isFile())
    throw Error("Expected a regular state file");
  return fs.readFileSync(file);
}
function inventory(root: string, origin: string, copyTo?: string) {
  const paths = statePaths(root, "testnet");
  const list = [...fixed];
  for (const [name, pattern] of Object.entries(folders)) {
    const dir = path.join(paths.data, name);
    if (!fs.existsSync(dir)) continue;
    if (fs.realpathSync(dir) !== dir) throw Error("Linked data directory");
    for (const item of fs.readdirSync(dir).sort()) {
      if (!pattern.test(item)) throw Error("Unexpected beta data file");
      list.push(path.relative(root, path.join(dir, item)));
    }
  }
  const hashes: Record<string, string> = {};
  for (const rel of list) {
    const contents = regular(root, rel);
    if (rel.endsWith(".json")) {
      const value = JSON.parse(contents.toString("utf8"));
      if (rel === fixed[0]) validateManifest(value, "testnet");
      if (rel.includes("/metadata/")) {
        for (const image of [value.image, value.cover].filter(Boolean)) {
          const key = image.slice((origin + "/uploads/").length);
          if (
            !image.startsWith(origin + "/uploads/") ||
            !folders.uploads.test(key) ||
            !hashes["backend/data/testnet/uploads/" + key]
          )
            throw Error("Missing or foreign project media");
        }
      }
      if (
        rel.includes("/allowlists/") &&
        (!Array.isArray(value.leaves) ||
          value.merkleRoot?.toLowerCase() + ".json" !== path.basename(rel))
      )
        throw Error("Invalid allowlist");
      if (
        rel.includes("/relay/") &&
        (!/^0x[0-9a-f]{64}$/i.test(value.hash) ||
          !Number.isSafeInteger(value.nonce) ||
          value.nonce < 0 ||
          Object.keys(value).length !== 2)
      )
        throw Error("Invalid relay journal");
    }
    hashes[rel] = digest(contents);
    if (copyTo) {
      const target = path.join(copyTo, rel);
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
      atomicWrite(target, contents);
    }
  }
  const m = JSON.parse(regular(root, fixed[0]).toString("utf8"));
  verifyProofFiles(paths.proof, m.proof);
  return JSON.stringify({ version: 1, origin, hashes });
}

export function checkSnapshot(dir: string, origin: string) {
  const base = fs.realpathSync(dir);
  const record = regular(base, "snapshot.json").toString("utf8");
  if (record !== inventory(base, origin)) throw Error("Snapshot mismatch");
  return digest(Buffer.from(record));
}

export function copyState(
  source: string,
  destination: string,
  origin: string,
  restore: boolean,
) {
  const base = fs.realpathSync(source);
  const parent = fs.realpathSync(path.dirname(destination));
  const dest = path.join(parent, path.basename(destination));
  if (fs.existsSync(dest) || dest === base || dest.startsWith(base + path.sep))
    throw Error("Use a new directory outside the source");
  if (!restore && fs.existsSync(path.join(base, "origin.txt")))
    checkVolume(base, origin);
  const checked = restore ? checkSnapshot(base, origin) : undefined;
  const tmp = fs.mkdtempSync(path.join(parent, ".beta-"));
  try {
    const record = inventory(base, origin, tmp);
    if (record !== inventory(tmp, origin) || record !== inventory(base, origin))
      throw Error("Data changed during copy");
    const hash = digest(Buffer.from(record));
    if (restore && checked !== hash)
      throw Error("Snapshot changed during restore");
    atomicWrite(
      path.join(tmp, restore ? "origin.txt" : "snapshot.json"),
      restore ? origin : record,
    );
    if (fs.existsSync(dest)) throw Error("Target already exists");
    fs.renameSync(tmp, dest);
    return hash;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

export function checkVolume(volume: string, origin: string) {
  if (
    regular(fs.realpathSync(volume), "origin.txt").toString("utf8") !== origin
  )
    throw Error("State origin mismatch");
}
