const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const { execFileSync } = require("node:child_process");
const backend = require("node:module").createRequire(
  require.resolve("../backend/package.json"),
);
backend("tsx/cjs");
const {
  statePaths,
  atomicWrite,
  copyState,
  checkSnapshot,
  checkVolume,
} = require("../backend/src/state.ts");
const { proofFiles } = require("../backend/src/deployment.ts");
const origin = "https://demo.example.org";
function sample(t) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "beta-test-"));
  t.after(() => fs.rmSync(work, { force: true, recursive: true }));
  const source = path.join(work, "initial"),
    dest = path.join(work, "snapshot"),
    restored = path.join(work, "volume");
  const { manifest, proof, data } = statePaths(source, "testnet");
  function put(name, contents) {
    fs.mkdirSync(path.dirname(name), { recursive: true });
    atomicWrite(
      name,
      typeof contents === "string" ? contents : JSON.stringify(contents),
    );
  }
  const addr = (n) => "0x" + n.toString(16).padStart(40, "0");
  const fields =
    "registry core router tools feeRouter wrappedNative validator zkVerifier curveImpl tradeImpl customDataImpl migrateImpl".split(
      " ",
    );
  put(path.join(proof, "eligibility_js/eligibility.wasm"), "wasm-sample");
  put(path.join(proof, "eligibility_final.zkey"), "key-sample");
  put(path.join(proof, "private.wtns"), "never copy");
  put(path.join(source, ".env"), "never copy");
  put(manifest, {
    chainId: 97,
    deployBlock: 1,
    presetId: "900040001",
    rpcUrl: "https://bsc-testnet.publicnode.com",
    signerAddress: addr(15),
    addresses: Object.fromEntries(fields.map((k, i) => [k, addr(i + 1)])),
    proof: proofFiles(proof).hashes,
  });
  const image = "a".repeat(20) + ".png",
    root = "0x" + "a".repeat(64);
  const picture = path.join(data, "uploads", image);
  put(picture, "placeholder");
  put(path.join(data, "metadata", "b".repeat(16) + ".json"), {
    name: "Moon",
    image: origin + "/uploads/" + image,
  });
  put(path.join(data, "allowlists", root + ".json"), {
    merkleRoot: root,
    leaves: ["1"],
  });
  put(path.join(data, "relay/bsc-testnet/97-" + addr(7) + ".json"), {
    hash: root,
    nonce: 0,
  });
  return { source, dest, restored, data, proof, picture };
}
test("backup preserves launch media, proving pair, allowlists and outstanding relay records without unrelated files", (t) => {
  const { source, dest, restored } = sample(t);
  const hash = copyState(source, dest, origin, false);
  assert.equal(hash, checkSnapshot(dest, origin));
  assert.equal(copyState(dest, restored, origin, true), hash);
  checkVolume(restored, origin);
  const files = fs.readdirSync(restored, { recursive: true }).join(" ");
  for (const want of [
    "allowlists",
    "relay",
    "metadata",
    "uploads",
    "eligibility_final.zkey",
    "eligibility.wasm",
    "bsc-testnet.json",
  ])
    assert.ok(files.includes(want));
  assert.doesNotMatch(files, /\.env|wtns|snapshot.json/);
  assert.equal(fs.statSync(restored).mode & 0o777, 0o700);
  assert.throws(() => checkVolume(restored, "https://other.example.org"));
  assert.throws(() => copyState(dest, restored, origin, true));
  assert.throws(() => copyState(source, dest, origin, false));
  assert.throws(() =>
    copyState(source, path.join(source, "uploads"), origin, false),
  );
});
test("corrupt or partial snapshot never becomes a live volume", (t) => {
  const { source, dest, restored, picture } = sample(t);
  copyState(source, dest, origin, false);
  const copied = path.join(dest, path.relative(source, picture));
  fs.writeFileSync(copied, "changed");
  assert.throws(() => copyState(dest, restored, origin, true));
  assert.equal(fs.existsSync(restored), false);
  fs.unlinkSync(copied);
  assert.throws(() => checkSnapshot(dest, origin));
});
test("foreign files, symlinks and different proving material fail before publication", (t) => {
  const { source, dest, picture, proof, data } = sample(t);
  const run = () => copyState(source, dest, origin, false);
  const unsafe = path.join(data, "metadata", "unknown.json");
  fs.writeFileSync(unsafe, "{}");
  assert.throws(run);
  fs.unlinkSync(unsafe);
  fs.unlinkSync(picture);
  fs.symlinkSync(path.join(source, ".env"), picture);
  assert.throws(run);
  fs.unlinkSync(picture);
  fs.writeFileSync(picture, "placeholder");
  fs.writeFileSync(path.join(proof, "eligibility_final.zkey"), "wrong");
  assert.throws(run);
  assert.ok(!fs.existsSync(dest));
});
test("CLI backup, check and restore select the explicit beta volume, never the local fork", (t) => {
  const { source, dest, restored } = sample(t);
  fs.writeFileSync(path.join(source, "origin.txt"), origin);
  const run = (...args) =>
    execFileSync(
      process.execPath,
      [require.resolve("./beta-state.cjs"), ...args],
      {
        env: {
          ZEROXFOUR_WEB_ORIGIN: origin,
          ZEROXFOUR_STATE_DIR: source,
          PATH: process.env.PATH,
        },
        stdio: "pipe",
      },
    )
      .toString()
      .trim()
      .split(" ")
      .at(-1);
  assert.equal(run("backup", dest), run("check", dest));
  assert.equal(run("restore", dest, restored), checkSnapshot(dest, origin));
  assert.equal(
    statePaths(source, "local", restored).data,
    path.join(source, "backend/data"),
  );
  assert.throws(() => statePaths(source, "testnet", "relative"));
});

test("testnet volume rejects another process and recovers after SIGKILL", { timeout: 10000 }, async t => {
  const { spawn } = require("node:child_process");
  const { once } = require("node:events");
  const { lockTestnet } = require("../backend/src/state.ts");
  const { data, source, dest } = sample(t);
  const child = spawn(process.execPath, ["-e", `
    require(${JSON.stringify(backend.resolve("tsx/cjs"))});
    const { lockTestnet } = require(${JSON.stringify(require.resolve("../backend/src/state.ts"))});
    process.once("exit", lockTestnet(process.argv[1]));
    process.stdout.write("locked");
    setInterval(() => {}, 1000);
  `, data], { stdio: ["ignore", "pipe", "ignore"] });
  t.after(() => child.kill("SIGKILL"));
  const exited = once(child, "exit");
  const ready = await Promise.race([once(child.stdout, "data"), exited]);
  assert.equal(String(ready[0]), "locked");
  assert.throws(() => lockTestnet(data), /exclusively/);
  fs.writeFileSync(path.join(source, "origin.txt"), origin);
  assert.throws(() => execFileSync(process.execPath, [require.resolve("./beta-state.cjs"), "backup", dest], {
    env: { ZEROXFOUR_WEB_ORIGIN: origin, ZEROXFOUR_STATE_DIR: source },
    stdio: "pipe",
  }));
  assert.equal(fs.existsSync(dest), false);
  child.kill("SIGKILL");
  await exited;
  const release = lockTestnet(data);
  release();
  copyState(source, dest, origin, false);
  assert.ok(!fs.readdirSync(dest, { recursive: true }).some(f => f.includes(".instance")));
});
