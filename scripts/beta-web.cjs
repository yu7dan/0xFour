// Only static assets can cross the boundary between the builder and the
// authenticated beta. The deployment manifest and server never ship to clients.
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const http = require("node:http");
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const root = path.resolve(__dirname, "..");
const source = path.join(root, "web");
const mime = new Map(
  Object.entries({
    ".js": "text/javascript",
    ".css": "text/css",
    ".html": "text/html",
    ".txt": "text/plain",
    ".json": "application/json",
    ".woff2": "font/woff2",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
    ".webp": "image/webp",
    ".jpg": "image/jpeg",
    ".wasm": "application/wasm",
  }),
);
const digest = (data) => createHash("sha256").update(data).digest("hex");

function stageWeb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "four-beta-web-"));
  try {
    for (const name of [
      "src",
      "public",
      "preview",
      "package.json",
      "package-lock.json",
      "next.config.ts",
      "tsconfig.json",
    ]) {
      fs.cpSync(path.join(source, name), path.join(dir, name), {
        recursive: true,
      });
    }
    fs.symlinkSync(
      path.join(source, "node_modules"),
      path.join(dir, "node_modules"),
      "dir",
    );
    return dir;
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw e;
  }
}

function binding(origin, addresses) {
  return {
    chainId: 97,
    origin,
    core: addresses.core,
    router: addresses.router,
  };
}

function inventory(dir) {
  const assets = new Map();
  let total = 0;
  function walk(folder) {
    if (!fs.lstatSync(folder).isDirectory())
      throw Error("Expected a directory");
    for (const name of fs.readdirSync(folder).sort()) {
      const file = path.join(folder, name);
      const info = fs.lstatSync(file);
      const url = "/" + path.relative(dir, file).split(path.sep).join("/");
      if (name.startsWith(".") || /[\\?#%]/.test(name))
        throw Error("Unexpected file name");
      if (info.isDirectory()) {
        walk(file);
        continue;
      }
      const type = mime.get(path.extname(file));
      if (
        !info.isFile() ||
        info.nlink !== 1 ||
        !type ||
        (total += info.size) > 64 * 1024 * 1024
      )
        throw Error("Unexpected asset in beta bundle");
      const bytes = fs.readFileSync(file);
      assets.set(url, { type, bytes, sha256: digest(bytes) });
    }
  }
  walk(dir);
  if (
    !assets.get("/index.html")?.bytes.length ||
    ![...assets.keys()].some(
      (url) => url.startsWith("/_next/static/") && url.endsWith(".js"),
    )
  )
    throw Error("Missing browser bundle");
  return assets;
}
function descriptor(settings, assets) {
  return (
    JSON.stringify(
      {
        ...settings,
        files: Object.fromEntries(
          [...assets].map(([url, x]) => [url, x.sha256]),
        ),
      },
      null,
      2,
    ) + "\n"
  );
}
function loadRelease(dir, expected, settings) {
  if (!path.isAbsolute(dir) || !expected?.match(/^[a-f0-9]{64}$/))
    throw Error("Need absolute release path and SHA-256");
  const record = fs.readFileSync(path.join(dir, "release.json"), "utf8");
  if (digest(record) !== expected) throw Error("Wrong release digest");
  const assets = inventory(path.join(dir, "public"));
  if (record !== descriptor(settings, assets))
    throw Error("Mismatched release or content");
  return assets;
}
function serveStatic(assets) {
  // Serve only the exact verified bytes. No runtime file lookup or URL decoding.
  return http.createServer((req, res) => {
    const name = req.url.split("?")[0];
    const item = assets.get(name === "/" ? "/index.html" : name);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, no-store");
    if (!["GET", "HEAD"].includes(req.method)) return res.writeHead(405).end();
    if (!item) return res.writeHead(404).end();
    res.writeHead(200, {
      "Content-Type": item.type,
      "Content-Length": item.bytes.length,
    });
    res.end(req.method === "HEAD" ? undefined : item.bytes);
  });
}
function build(destination, settings) {
  if (!path.isAbsolute(destination) || fs.existsSync(destination))
    throw Error("Choose a new absolute directory");
  const stage = stageWeb();
  let tmp;
  try {
    execFileSync(
      process.execPath,
      [path.join(stage, "node_modules/next/dist/bin/next"), "build"],
      {
        cwd: stage,
        stdio: "inherit",
        timeout: 360000,
        env: {
          PATH: process.env.PATH,
          HOME: stage,
          NODE_ENV: "production",
          NEXT_TELEMETRY_DISABLED: "1",
          ZEROXFOUR_STATIC_BUILD: "1",
          NEXT_PUBLIC_ZEROXFOUR_PROFILE: "testnet",
          NEXT_PUBLIC_API_BASE: settings.origin,
          NEXT_PUBLIC_ZEROXFOUR_CORE: settings.core,
          NEXT_PUBLIC_ZEROXFOUR_ROUTER: settings.router,
        },
      },
    );
    tmp = fs.mkdtempSync(
      path.join(path.dirname(destination), ".four-release-"),
    );
    const site = path.join(tmp, "public");
    fs.cpSync(path.join(stage, "out"), site, { recursive: true });
    const record = descriptor(settings, inventory(site));
    fs.writeFileSync(path.join(tmp, "release.json"), record, {
      flag: "wx",
      mode: 0o600,
    });
    if (fs.existsSync(destination)) throw Error("Destination already exists");
    fs.renameSync(tmp, destination);
    tmp = undefined;
    return digest(record);
  } finally {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(stage, { recursive: true, force: true });
  }
}
if (require.main === module) {
  try {
    const [op, dir, sha] = process.argv.slice(2);
    if (op === "serve" && process.argv.length === 5) {
      const settings = binding(process.env.NEXT_PUBLIC_API_BASE, {
        core: process.env.NEXT_PUBLIC_ZEROXFOUR_CORE,
        router: process.env.NEXT_PUBLIC_ZEROXFOUR_ROUTER,
      });
      serveStatic(loadRelease(dir, sha, settings)).listen(3100, "127.0.0.1");
    } else {
      if (
        !["build", "check"].includes(op) ||
        process.argv.length !== (op === "build" ? 4 : 5)
      )
        throw Error("Usage");
      const env = process.env;
      if (
        Object.keys(env).some(
          (k) =>
            /^(ZEROXFOUR_TESTNET_.*_KEY|ZEROXFOUR_ACCESS_HASH|DEPLOYER_PRIVATE_KEY|RELAYER_PRIVATE_KEY|CORE_SIGNER_PRIVATE_KEY)$/.test(
              k,
            ) && env[k],
        )
      )
        throw Error("Remove secrets");
      require("node:module").createRequire(
        require.resolve("../backend/package.json"),
      )("tsx/cjs");
      const { configuration } = require("../backend/src/runtime.ts");
      const { statePaths, checkVolume } = require("../backend/src/state.ts");
      const { validateManifest } = require("../backend/src/deployment.ts");
      const origin = env.ZEROXFOUR_WEB_ORIGIN;
      configuration({
        ZEROXFOUR_WEB_ORIGIN: origin,
        ZEROXFOUR_PROFILE: "testnet",
        PUBLIC_BASE_URL: origin,
      });
      const volume = env.ZEROXFOUR_STATE_DIR;
      if (volume) checkVolume(volume, origin);
      const file = statePaths(root, "testnet", volume).manifest;
      const settings = binding(
        origin,
        validateManifest(JSON.parse(fs.readFileSync(file, "utf8")), "testnet"),
      );
      if (op === "build") console.log("Beta web SHA-256", build(dir, settings));
      else
        console.log(
          "Verified beta files",
          loadRelease(dir, sha, settings).size,
        );
    }
  } catch (e) {
    console.error(
      "Beta web stopped. Check the command, deployment, origin, credentials and release files.",
    );
    process.exitCode = 1;
  }
}
module.exports = {
  binding,
  inventory,
  descriptor,
  loadRelease,
  serveStatic,
  stageWeb,
};
