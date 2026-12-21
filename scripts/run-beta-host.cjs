// Systemd entrypoint for the two non-root beta services. The process receives
// only that service's mounted credentials, and forwards an explicit allowlist.
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const root = path.resolve(__dirname, "..");

function publicOrigin(value) {
  const u = new URL(value);
  if (
    u.protocol !== "https:" ||
    u.origin !== value ||
    u.port ||
    !u.hostname.includes(".") ||
    /(?:^|\.)(?:localhost|local|test|invalid|example)$/.test(u.hostname) ||
    /^[\d.]+$/.test(u.hostname)
  )
    throw Error("Use a bare public HTTPS DNS origin");
  return u.origin;
}

function credential(dir, name, pattern) {
  if (!dir || !path.isAbsolute(dir)) throw Error("Missing credential directory");
  const fd = fs.openSync(path.join(dir, name), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const info = fs.fstatSync(fd);
    if (!info.isFile() || info.size < 1 || info.size > 128) throw Error("Invalid credential file");
    const value = fs.readFileSync(fd, "utf8").trim();
    if (!pattern.test(value)) throw Error("Invalid credential format");
    return value;
  } finally {
    fs.closeSync(fd);
  }
}

function configuration(mode, input, read = credential) {
  if (mode !== "app" && mode !== "gateway") throw Error("Expected app or gateway");
  const origin = publicOrigin(input.ZEROXFOUR_WEB_ORIGIN);
  const base = {
    PATH: "/usr/local/bin:/usr/bin:/bin",
    HOME: input.HOME || "/",
    ZEROXFOUR_WEB_ORIGIN: origin,
  };
  const dir = input.CREDENTIALS_DIRECTORY;
  if (mode === "gateway") {
    const state = input.STATE_DIRECTORY;
    if (!state || !path.isAbsolute(state)) throw Error("Missing gateway state directory");
    return {
      ...base,
      XDG_DATA_HOME: path.join(state, "data"),
      XDG_CONFIG_HOME: path.join(state, "config"),
      ZEROXFOUR_ACCESS_HASH: read(dir, "access-hash", /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/),
    };
  }
  const state = input.STATE_DIRECTORY;
  const digest = input.ZEROXFOUR_WEB_SHA256;
  if (!state || !path.isAbsolute(state) || !/^[a-f0-9]{64}$/.test(digest || ""))
    throw Error("Missing app state or release digest");
  const key = /^(?:0x)?[a-f0-9]{64}$/i;
  return {
    ...base,
    ZEROXFOUR_STATE_DIR: state,
    ZEROXFOUR_WEB_RELEASE: path.join(root, "release"),
    ZEROXFOUR_WEB_SHA256: digest,
    ZEROXFOUR_TESTNET_SIGNER_KEY: read(dir, "testnet-signer", key),
    ZEROXFOUR_TESTNET_RELAYER_KEY: read(dir, "testnet-relayer", key),
  };
}

if (require.main === module) {
  try {
    if (process.argv.length !== 3) throw Error("Expected one service");
    const mode = process.argv[2];
    const env = configuration(mode, process.env);
    const app = mode === "app";
    const command = app ? process.execPath : "/usr/bin/caddy";
    const args = app
      ? [path.join(root, "scripts/start-testnet.cjs")]
      : ["run", "--config", path.join(root, "ops/Caddyfile"), "--adapter", "caddyfile"];
    const child = spawn(command, args, { cwd: root, env, stdio: "inherit" });
    for (const signal of ["SIGINT", "SIGTERM"]) {
      process.once(signal, () => child.kill(signal));
    }
    child.once("error", () => {
      console.error("Cannot start 0xFour service executable.");
      process.exitCode = 1;
    });
    child.once("exit", (code, signal) => {
      process.exitCode = code ?? (signal === "SIGTERM" ? 0 : 1);
    });
  } catch {
    console.error("0xFour host startup refused: check public origin, release, state and mounted credentials.");
    process.exitCode = 1;
  }
}

module.exports = { configuration, credential };
