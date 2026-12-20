// Offline backup and restore of the beta's public chain artifacts and private service data.
// Never includes the signer, relayer, deployer, circuit witness or a browser vault.
const path = require("node:path");
const root = path.resolve(__dirname, "..");
require("node:module").createRequire(
  require.resolve("../backend/package.json"),
)("tsx/cjs");
const {
  lockTestnet,
  statePaths,
  checkSnapshot,
  copyState,
  checkVolume,
} = require("../backend/src/state.ts");
const { configuration } = require("../backend/src/runtime.ts");
try {
  const [op, dir, out] = process.argv.slice(2);
  const volume = process.env.ZEROXFOUR_STATE_DIR;
  const origin = process.env.ZEROXFOUR_WEB_ORIGIN;
  configuration({
    ZEROXFOUR_PROFILE: "testnet",
    ZEROXFOUR_WEB_ORIGIN: origin,
    PUBLIC_BASE_URL: origin,
  });
  if (
    !dir ||
    !path.isAbsolute(dir) ||
    process.argv.length !== (op === "restore" ? 5 : 4) ||
    !["backup", "check", "restore"].includes(op) ||
    (op === "restore" && (!out || !path.isAbsolute(out)))
  )
    throw Error("Usage");
  if (volume && op === "backup") {
    if (!path.isAbsolute(volume)) throw Error("Path");
    checkVolume(volume, origin);
  }
  if (op === "backup") process.once("exit", lockTestnet(statePaths(root, "testnet", volume).data));
  const result =
    op === "check"
      ? checkSnapshot(dir, origin)
      : op === "backup"
        ? copyState(volume || root, dir, origin, false)
        : copyState(dir, out, origin, true);
  console.log(op + " verified · SHA-256 " + result);
} catch {
  console.error(
    "State operation stopped. Check the HTTPS origin, source, hashes and new destination. Usage: node scripts/beta-state.cjs backup|check /absolute/snapshot OR restore /absolute/snapshot /absolute/new-volume",
  );
  process.exitCode = 1;
}
