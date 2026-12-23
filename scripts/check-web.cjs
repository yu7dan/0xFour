// Verify a local production build without replacing a running application's
// .next directory, cached chunks, tsconfig or environment.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const root = path.resolve(__dirname, "../web");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "four-build-"));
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
    fs.cpSync(path.join(root, name), path.join(temp, name), {
      recursive: true,
    });
  }
  fs.symlinkSync(
    path.join(root, "node_modules"),
    path.join(temp, "node_modules"),
    "dir",
  );
  execFileSync(
    process.execPath,
    [path.join(root, "node_modules/next/dist/bin/next"), "build"],
    {
      cwd: temp,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        NEXT_TELEMETRY_DISABLED: "1",
        NEXT_PUBLIC_ZEROXFOUR_PROFILE: "local",
        NEXT_PUBLIC_API_BASE: "http://127.0.0.1:4000",
      },
      stdio: "inherit",
      timeout: 360000,
    },
  );
  if (!fs.statSync(path.join(temp, ".next/BUILD_ID")).size)
    throw Error("Missing build ID");
  if (process.argv[2] === "--browser")
    execFileSync(
      process.execPath,
      [path.join(__dirname, "check-market-browser.cjs"), temp],
      {
        stdio: "inherit",
        timeout: 90000,
      },
    );
  if (process.argv[2] === "--portfolio-browser")
    execFileSync(
      process.execPath,
      [path.join(__dirname, "check-portfolio-browser.cjs"), temp],
      { stdio: "inherit", timeout: 120000 },
    );
  console.log("Production build passed in an isolated directory.");
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
