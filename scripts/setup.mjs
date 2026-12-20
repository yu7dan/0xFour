// Run from a clean clone. The upstream checkout is local build input only.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
const root = fileURLToPath(new URL("../", import.meta.url));
// Rebuilding the demo circuit changes the keys paired with the deployed verifier.
const deploymentDir = path.join(root, "deployments");
if (
  !process.argv.includes("--sync") &&
  ["testnet.pending", "testnet-transactions", "bsc-testnet.json"].some((name) =>
    fs.existsSync(path.join(deploymentDir, name)),
  )
)
  throw Error(
    "Preserving BSC testnet proving files. Build demo circuits in a clean checkout.",
  );

const pin = "079a45e9c3358c9f357c84f336c7d915c9f0e9fc";
const upstream = path.join(root, "openfour-docs");
const dev = path.join(upstream, "developer");
const startup = path.join(dev, "startup");
const run = (cwd, cmd, ...args) =>
  execFileSync(cmd, args, { cwd, stdio: "inherit" });
const git = (...args) =>
  execFileSync("git", ["-C", upstream, ...args], { encoding: "utf8" }).trim();
if (!fs.existsSync(upstream)) {
  run(
    root,
    "git",
    "clone",
    "--no-checkout",
    "https://github.com/four-meme-community/openfour-docs.git",
    upstream,
  );
  run(upstream, "git", "checkout", "--detach", pin);
}
if (git("rev-parse", "HEAD") !== pin)
  throw Error("OpenFour revision mismatch. Use a clean checkout.");
// Protect any independent changes in an existing OpenFour working tree.
const stateFile = path.join(upstream, ".0xfour-inputs.json");
const previous = fs.existsSync(stateFile)
  ? JSON.parse(fs.readFileSync(stateFile, "utf8"))
  : {};
const digest = (data) => createHash("sha256").update(data).digest("hex");
function write(file, content, original) {
  const name = path.relative(upstream, file);
  if (fs.existsSync(file)) {
    const current = fs.readFileSync(file);
    if (digest(current) === digest(content)) return;
    if (
      digest(current) !== previous[name] &&
      (original === undefined || digest(current) !== digest(original))
    )
      throw Error(
        "Preserving local changes in " +
          name +
          ". Compare against protocol/ before syncing.",
      );
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  previous[name] = digest(content);
  fs.writeFileSync(stateFile, JSON.stringify(previous));
}
function edit(file, from, to) {
  const original = git("show", pin + ":" + file) + "\n";
  if (!original.includes(from)) throw Error("Missing patch target in " + file);
  write(path.join(upstream, file), original.replace(from, to), original);
}
edit(
  "developer/fork-deploy/fork-from-chain.js",
  "new ethers.JsonRpcProvider(rpc);",
  "new ethers.JsonRpcProvider(rpc, undefined, { cacheTimeout: -1 });",
);
edit(
  "developer/startup/hardhat.config.js",
  "initialBaseFeePerGas: 0,",
  `initialBaseFeePerGas: 0,
      chains: {
        97: {
          hardforkHistory: {
            shanghai: 0,
          },
        },
      },`,
);
const sources = path.join(root, "protocol");
for (const sub of ["contracts", "scripts", "test"]) {
  for (const rel of fs.readdirSync(path.join(sources, sub), {
    recursive: true,
  })) {
    const source = path.join(sources, sub, rel);
    if (fs.statSync(source).isFile() && /\.(sol|js)$/.test(rel))
      write(path.join(startup, sub, rel), fs.readFileSync(source));
  }
}
write(
  path.join(dev, "package-lock.json"),
  fs.readFileSync(path.join(sources, "openfour-lock.json")),
);
if (process.argv.includes("--sync")) process.exit(0);
for (const cwd of [
  dev,
  ...["circuits", "backend", "web"].map((n) => path.join(root, n)),
])
  run(cwd, "npm", "ci", "--no-fund", "--no-audit", "--prefer-offline");
run(path.join(root, "circuits"), process.execPath, "build.mjs");
run(startup, path.join(dev, "node_modules/.bin/hardhat"), "compile");
