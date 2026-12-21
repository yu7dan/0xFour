// Make a portable runtime. Only explicitly named sources from a committed
// revision and verified static bytes enter the package. The state volume,
// gateway credentials and both signing keys travel separately.
const path = require("node:path");
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { binding, loadRelease } = require("./beta-web.cjs");
const root = path.resolve(__dirname, "..");
const sources = [
  "backend/package.json",
  "backend/package-lock.json",
  "backend/tsconfig.json",
  ...[
    "deployment",
    "history",
    "index",
    "markets",
    "relay",
    "relayJournal",
    "runtime",
    "state",
    "types.d",
  ].map((n) => "backend/src/" + n + ".ts"),
  ...[
    "beta-state",
    "beta-web",
    "check-deployment",
    "monitor-beta",
    "start-testnet",
    "run-beta-host",
  ].map((n) => "scripts/" + n + ".cjs"),
  "ops/Caddyfile",
  "ops/systemd/0xfour-app.service",
  "ops/systemd/0xfour-gateway.service",
  "NOTICE.md",
];
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
function packageBeta(destination, release, sha, settings, revision) {
  if (
    !path.isAbsolute(destination) ||
    fs.existsSync(destination) ||
    !/^[a-f0-9]{40}$/.test(revision)
  )
    throw Error("Expected new output directory and full commit");
  const files = loadRelease(release, sha, settings);
  const stage = fs.mkdtempSync(
    path.join(path.dirname(destination), ".beta-runtime-"),
  );
  const sums = [];
  function add(name, contents) {
    const target = path.join(stage, name);
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    fs.writeFileSync(target, contents, { flag: "wx", mode: 0o600 });
    sums.push(hash(contents) + "  " + name);
  }
  try {
    for (const file of sources) {
      const bytes = execFileSync("git", ["show", revision + ":" + file], {
        cwd: root,
      });
      if (!fs.readFileSync(path.join(root, file)).equals(bytes))
        throw Error("Uncommitted beta source");
      add(file, bytes);
    }
    add("REVISION", revision + "\n");
    for (const [url, file] of files) add("release/public" + url, file.bytes);
    const descriptor = fs.readFileSync(path.join(release, "release.json"));
    if (hash(descriptor) !== sha) throw Error("Release changed");
    add("release/release.json", descriptor);
    const list = sums.sort().join("\n") + "\n";
    add("SHA256SUMS", list);
    if (fs.existsSync(destination)) throw Error("Output already exists");
    fs.renameSync(stage, destination);
    return hash(list);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

if (require.main === module) {
  try {
    const [folder, release, sha] = process.argv.slice(2);
    if (process.argv.length !== 5) throw Error("Usage");
    const revision = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: root,
      encoding: "utf8",
    }).trim();
    execFileSync(
      process.execPath,
      [path.join(root, "scripts/beta-web.cjs"), "check", release, sha],
      { cwd: root, stdio: "inherit" },
    );
    const record = JSON.parse(
      fs.readFileSync(path.join(release, "release.json"), "utf8"),
    );
    console.log(
      "Runtime SHA256SUMS digest",
      packageBeta(
        folder,
        release,
        sha,
        binding(record.origin, record),
        revision,
      ),
    );
  } catch {
    console.error(
      "Cannot package beta. Check committed sources, origin, release digest and output path.",
    );
    process.exitCode = 1;
  }
}
