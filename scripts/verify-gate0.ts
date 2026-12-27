import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const FORBIDDEN_TERMS = [
  "Poseidon",
  "PoseidonT3",
  "Groth16",
  "R1CS",
  "uint64",
  "bytes32",
  "ABI",
  "Commit ID",
  "Nullifier",
  "Merkle Root",
  "PresetValidator",
  "CustomDataModule",
  "Tamper +1",
  "0-block",
  "relayerPacked",
];

function fail(msg: string): never {
  console.error(`[GATE-0 FAIL] ${msg}`);
  process.exit(1);
}

function countBusinessLines(src: string): number {
  let inBlockComment = false;
  let count = 0;
  for (const rawLine of src.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line) continue;
    if (inBlockComment) {
      const endIdx = line.indexOf("*/");
      if (endIdx >= 0) {
        inBlockComment = false;
        line = line.slice(endIdx + 2).trim();
      } else {
        continue;
      }
    }
    if (line.startsWith("/*")) {
      const endIdx = line.indexOf("*/", 2);
      if (endIdx < 0) {
        inBlockComment = true;
        continue;
      }
      line = line.slice(endIdx + 2).trim();
    }
    if (!line || line.startsWith("//")) continue;
    count++;
  }
  return count;
}

function main() {
  // 1. ENG-01: Check workspace dependency graph for circular deps
  const pkgPaths = [
    "packages/circuits/package.json",
    "packages/contracts/package.json",
    "packages/sdk/package.json",
    "packages/openfour-widget/package.json",
    "examples/four-meme-host-demo/package.json",
    "apps/keeper-relayer/package.json",
    "apps/web/package.json",
  ];
  const graph = new Map<string, string[]>();
  for (const rel of pkgPaths) {
    const pkg = JSON.parse(readFileSync(resolve(ROOT, rel), "utf8"));
    const allDeps = {
      ...(pkg.dependencies ?? {}),
      ...(pkg.peerDependencies ?? {}),
      ...(pkg.devDependencies ?? {}),
    };
    graph.set(
      pkg.name,
      Object.keys(allDeps).filter((d) => d.startsWith("@0xfour/"))
    );
  }
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const dfs = (node: string) => {
    if (visiting.has(node)) fail(`Circular dependency detected involving ${node}`);
    if (visited.has(node)) return;
    visiting.add(node);
    for (const dep of graph.get(node) ?? []) dfs(dep);
    visiting.delete(node);
    visited.add(node);
  };
  for (const name of graph.keys()) dfs(name);
  console.log("[ENG-01] Workspace dependency DAG verified (0 cycles).");

  // 2. ENG-02: Built widget bundle must contain zero direct chain writes, ABI parsing, or prover code
  const widgetBundlePath = resolve(ROOT, "packages/openfour-widget/dist/index.js");
  if (!existsSync(widgetBundlePath)) fail("Missing built packages/openfour-widget/dist/index.js");
  const widgetBundle = readFileSync(widgetBundlePath, "utf8");
  for (const banned of ["viem", "snarkjs", "circomlibjs", "parseAbi", "writeContract"]) {
    if (widgetBundle.includes(banned)) {
      fail(`[ENG-02] Built widget bundle contains disallowed reference: ${banned}`);
    }
  }
  console.log("[ENG-02] Widget bundle audit passed (0 direct viem/ABI/prover references).");

  // 3. UX-05: Built widget bundles must not contain PRD §5.4 forbidden developer terms.
  // Both entry points are scanned: the React bundle and the framework-agnostic
  // `@0xfour/openfour-widget/copy` subpath used by consumer hosts.
  const widgetBundles = [
    { path: widgetBundlePath, label: "widget bundle" },
    { path: resolve(ROOT, "packages/openfour-widget/dist/copy.js"), label: "widget copy subpath" },
  ];
  for (const bundle of widgetBundles) {
    if (!existsSync(bundle.path)) fail(`Missing built ${bundle.path}`);
    const source = readFileSync(bundle.path, "utf8");
    for (const term of FORBIDDEN_TERMS) {
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, "i");
      if (re.test(source)) {
        fail(`[UX-05] Forbidden consumer term "${term}" found in built ${bundle.label}`);
      }
    }
  }
  console.log("[UX-05] Built widget bundles passed 15/15 forbidden-term scan (0 hits).");

  // 4. ENG-04: Built worker & scoped CSS verification
  const sdkWorkerPath = resolve(ROOT, "packages/sdk/dist/worker.js");
  const widgetCssPath = resolve(ROOT, "packages/openfour-widget/dist/styles.css");
  if (!existsSync(sdkWorkerPath)) fail("[ENG-04] Missing built packages/sdk/dist/worker.js");
  if (!existsSync(widgetCssPath)) fail("[ENG-04] Missing built packages/openfour-widget/dist/styles.css");
  const css = readFileSync(widgetCssPath, "utf8");
  for (const requiredToken of [
    "--of-brand: #6cff32;",
    "--of-bg: #000000;",
    "--of-surface: #141414;",
    "--of-text: #ffffff;",
    "--of-radius: 8px;",
  ]) {
    if (!css.includes(requiredToken)) {
      fail(`[ENG-04] Missing required four theme token in dist/styles.css: ${requiredToken}`);
    }
  }
  console.log("[ENG-04] Built worker + 5/5 four theme tokens + scoped CSS verified.");

  // 5. ENG-03: Host demo line count (<= 20 formatted non-empty non-comment lines) + isolated tarball pack-install test
  const appPath = resolve(ROOT, "examples/four-meme-host-demo/src/App.tsx");
  const envPath = resolve(ROOT, "examples/four-meme-host-demo/src/env.ts");
  const appSrc = readFileSync(appPath, "utf8");
  const envSrc = readFileSync(envPath, "utf8");
  if (
    envSrc.includes("@0xfour/") ||
    envSrc.includes("react") ||
    envSrc.includes("viem") ||
    envSrc.includes("createClient")
  ) {
    fail("[ENG-03] env.ts must only contain static env constants, not hidden wrapper logic");
  }
  const hostLines = countBusinessLines(appSrc);
  if (hostLines > 20) {
    fail(`[ENG-03] Host demo App.tsx has ${hostLines} business lines (limit <= 20)`);
  }
  if (
    !appSrc.includes("ZeroXFourCreatePanel") ||
    !appSrc.includes("ZeroXFourLaunchCard") ||
    !appSrc.includes("createClient")
  ) {
    fail("[ENG-03] Host demo App.tsx must directly mount createClient + both widgets");
  }
  console.log(`[ENG-03] Host demo App.tsx verified (${hostLines}/20 formatted business lines).`);

  // Pack @0xfour/sdk and @0xfour/openfour-widget tarballs and verify isolated installation outside workspace!
  const sandbox = mkdtempSync(resolve(tmpdir(), "0xfour-gate0-pack-"));
  try {
    execFileSync("pnpm", ["pack", "--pack-destination", sandbox], {
      cwd: resolve(ROOT, "packages/sdk"),
      stdio: "pipe",
    });
    execFileSync("pnpm", ["pack", "--pack-destination", sandbox], {
      cwd: resolve(ROOT, "packages/openfour-widget"),
      stdio: "pipe",
    });

    const sdkTgz = resolve(sandbox, "0xfour-sdk-0.1.0.tgz");
    const widgetTgz = resolve(sandbox, "0xfour-openfour-widget-0.1.0.tgz");
    if (!existsSync(sdkTgz) || !existsSync(widgetTgz)) {
      fail("[ENG-03] Expected packed tarballs were not produced");
    }

    const hostDir = resolve(sandbox, "isolated-host");
    execFileSync("mkdir", ["-p", hostDir]);
    writeFileSync(
      resolve(hostDir, "package.json"),
      JSON.stringify(
        {
          name: "isolated-pack-smoke",
          private: true,
          type: "module",
          dependencies: {
            "@0xfour/sdk": `file:${sdkTgz}`,
            "@0xfour/openfour-widget": `file:${widgetTgz}`,
            react: "^19.0.0",
            "react-dom": "^19.0.0",
          },
          devDependencies: {
            "@types/react": "^19.0.10",
          },
        },
        null,
        2
      )
    );
    execFileSync("pnpm", ["install", "--prefer-offline", "--ignore-scripts"], {
      cwd: hostDir,
      stdio: "pipe",
    });

    writeFileSync(
      resolve(hostDir, "smoke.mjs"),
      `import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createClient } from "@0xfour/sdk";
import { ZeroXFourCreatePanel, ZeroXFourLaunchCard } from "@0xfour/openfour-widget";
if (typeof createClient !== "function") throw new Error("createClient missing");
const noopSdk = {
  schema: async () => ({ base: [], slots: [], plans: [] }),
  list: async () => [],
  read: async () => { throw new Error("noop"); },
  watch: () => () => {},
  create: async () => { throw new Error("noop"); },
  prepare: async () => { throw new Error("noop"); },
  confirmBackup: () => {},
  join: async () => { throw new Error("noop"); },
  tickets: async () => [],
  recover: async () => { throw new Error("noop"); },
  isSpent: async () => false,
  release: () => {},
  hygiene: async () => { throw new Error("noop"); },
  prove: async () => { throw new Error("noop"); },
  submit: async () => { throw new Error("noop"); },
  act: async () => { throw new Error("noop"); },
  verify: async () => ({ block: 0n, coverage: [], checks: [] }),
};
const html1 = renderToStaticMarkup(React.createElement(ZeroXFourCreatePanel, { sdk: noopSdk, theme: "four", onCreated: () => {} }));
const html2 = renderToStaticMarkup(React.createElement(ZeroXFourLaunchCard, { sdk: noopSdk, token: "0x0000000000000000000000000000000000002001", theme: "four" }));
if (!html1.includes('data-of-theme="four"') || !html2.includes('data-of-theme="four"')) {
  throw new Error("SSR render from packed tarballs failed");
}
console.log("ISOLATED_TARBALL_SSR_OK");
`
    );

    const out = execFileSync("node", ["smoke.mjs"], { cwd: hostDir, encoding: "utf8" });
    if (!out.includes("ISOLATED_TARBALL_SSR_OK")) {
      fail("[ENG-03] Isolated packed tarball smoke test did not succeed");
    }

    // Verify published .d.ts declarations & styles.css export resolve cleanly without workspace paths
    const cssExportPath = resolve(hostDir, "node_modules/@0xfour/openfour-widget/dist/styles.css");
    if (!existsSync(cssExportPath)) {
      fail("[ENG-03] Packed @0xfour/openfour-widget tarball is missing dist/styles.css");
    }
    const sdkDtsPath = resolve(hostDir, "node_modules/@0xfour/sdk/dist/index.d.ts");
    const widgetDtsPath = resolve(hostDir, "node_modules/@0xfour/openfour-widget/dist/index.d.ts");
    if (!existsSync(sdkDtsPath) || !existsSync(widgetDtsPath)) {
      fail("[ENG-03] Packed tarballs are missing dist/index.d.ts declarations");
    }
    writeFileSync(
      resolve(hostDir, "types-check.ts"),
      `import React from "react";
import { createClient, type SDK, type Config } from "@0xfour/sdk";
import { ZeroXFourCreatePanel, ZeroXFourLaunchCard, type Props } from "@0xfour/openfour-widget";
export const check = (cfg: Config, sdk: SDK): [typeof createClient, Props, React.ReactElement, React.ReactElement] => [
  createClient,
  { sdk, theme: "four", locale: "zh-CN" },
  React.createElement(ZeroXFourCreatePanel, { sdk, theme: "four", onCreated: (_t) => {} }),
  React.createElement(ZeroXFourLaunchCard, { sdk, token: "0x0000000000000000000000000000000000002001", theme: "four" }),
];
`
    );
    writeFileSync(
      resolve(hostDir, "tsconfig.json"),
      JSON.stringify(
        {
          compilerOptions: {
            target: "ES2022",
            module: "ESNext",
            moduleResolution: "Bundler",
            strict: true,
            noEmit: true,
            skipLibCheck: true,
          },
          include: ["types-check.ts"],
        },
        null,
        2
      )
    );
    const tscBin = resolve(ROOT, "packages/sdk/node_modules/.bin/tsc");
    execFileSync(tscBin, ["-p", resolve(hostDir, "tsconfig.json")], {
      cwd: hostDir,
      stdio: "pipe",
    });
    console.log("[ENG-03] Isolated tarball pack + install + Node SSR + external tsc .d.ts smoke test PASSED.");
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}

main();
