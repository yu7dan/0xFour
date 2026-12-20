// Run from a dedicated beta checkout behind an authenticated HTTPS proxy.
// The browser build gets an allow-list of public variables, never the API's keys.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync, spawn } = require("node:child_process");
const root = path.resolve(__dirname, "..");
const backend = path.join(root, "backend");
const { binding, loadRelease, stageWeb } = require("./beta-web.cjs");
require("node:module").createRequire(path.join(backend, "package.json"))(
  "tsx/cjs",
);
const { configuration, testnetKeys } = require("../backend/src/runtime.ts");
const { statePaths, checkVolume } = require("../backend/src/state.ts");
const common = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  NODE_ENV: "production",
  NEXT_TELEMETRY_DISABLED: "1",
};
const children = [];
let stopped = false;
function stop(code) {
  if (stopped) return;
  stopped = true;
  process.exitCode = code;
  for (const child of children) child.kill("SIGTERM");
}
process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));

function serve(cwd, args, env) {
  const child = spawn(process.execPath, args, { cwd, env, stdio: "inherit" });
  children.push(child);
  child.on("error", () => stop(1));
  child.on("exit", () => stop(1));
}
async function main() {
  const volume = process.env.ZEROXFOUR_STATE_DIR;
  const { manifest: file } = statePaths(root, "testnet", volume);
  if (!fs.existsSync(file))
    throw Error("Missing verified deployments/bsc-testnet.json");
  const m = JSON.parse(fs.readFileSync(file, "utf8"));
  const origin = process.env.ZEROXFOUR_WEB_ORIGIN;
  const config = configuration({
    ...process.env,
    HOST: "127.0.0.1",
    PORT: "4100",
    PUBLIC_BASE_URL: origin,
    ZEROXFOUR_PROFILE: "testnet",
  });
  if (volume) checkVolume(volume, config.api);
  const keys = testnetKeys(process.env, m.signerAddress);
  execFileSync(process.execPath, ["scripts/check-deployment.cjs", "testnet"], {
    cwd: root,
    env: { ...common, ZEROXFOUR_STATE_DIR: volume },
    stdio: "inherit",
  });
  const publicEnv = {
    ...common,
    NEXT_PUBLIC_ZEROXFOUR_PROFILE: "testnet",
    NEXT_PUBLIC_API_BASE: config.api,
    NEXT_PUBLIC_ZEROXFOUR_CORE: m.addresses.core,
    NEXT_PUBLIC_ZEROXFOUR_ROUTER: m.addresses.router,
  };
  const release = process.env.ZEROXFOUR_WEB_RELEASE;
  const sha = process.env.ZEROXFOUR_WEB_SHA256;
  let startFrontend;
  if (release !== undefined || sha !== undefined) {
    // Fail closed before starting the signer. The web child verifies again
    // and serves only those bytes, even if the release directory changes.
    loadRelease(release, sha, binding(origin, m.addresses));
    startFrontend = () =>
      serve(root, ["scripts/beta-web.cjs", "serve", release, sha], publicEnv);
  } else {
    const web = stageWeb();
    process.on("exit", () => fs.rmSync(web, { recursive: true, force: true }));
    const next = path.join(web, "node_modules/next/dist/bin/next");
    execFileSync(process.execPath, [next, "build"], {
      cwd: web,
      env: publicEnv,
      stdio: "inherit",
    });
    startFrontend = () =>
      serve(web, [next, "start", "-H", "127.0.0.1", "-p", "3100"], publicEnv);
  }
  if (stopped) return;
  serve(backend, ["--import", "tsx", "src/index.ts"], {
    ...common,
    HOST: "127.0.0.1",
    PORT: "4100",
    PUBLIC_BASE_URL: config.api,
    ZEROXFOUR_PROFILE: "testnet",
    ZEROXFOUR_WEB_ORIGIN: origin,
    ZEROXFOUR_STATE_DIR: volume,
    ZEROXFOUR_TESTNET_SIGNER_KEY: keys.core,
    ZEROXFOUR_TESTNET_RELAYER_KEY: keys.relay,
  });
  for (let i = 0; i < 45 && !stopped; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    let h;
    try {
      h = await (
        await fetch("http://127.0.0.1:4100/api/health", {
          signal: AbortSignal.timeout(4000),
        })
      ).json();
    } catch {
      continue;
    }
    if (stopped) return;
    if (
      h.ok &&
      h.chainId === 97 &&
      h.addresses?.core === m.addresses.core &&
      h.addresses.router === m.addresses.router
    ) {
      startFrontend();
      return;
    }
  }
  if (!stopped) throw Error("Unexpected API deployment");
}
main().catch(() => {
  console.error(
    "Beta startup stopped. Verify deployment, HTTPS origin, credentials and ports 3100/4100.",
  );
  stop(1);
});
