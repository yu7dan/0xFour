// Build the static market explorer from the actual React components.
// Backend's pinned tsx toolchain supplies esbuild. No runtime service required.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { build } = require("../backend/node_modules/esbuild");
const sharp = require("../web/node_modules/sharp");
const repo = path.resolve(__dirname, "..");
const web = path.join(repo, "web");
const out = path.join(repo, "docs/markets");
const read = (file) => fs.readFileSync(path.join(web, file), "utf8");
const write = (file, value) => fs.writeFileSync(path.join(out, file), value);
(async () => {
  execFileSync(process.execPath, [path.join(__dirname, "export-markets.cjs")], {
    stdio: "inherit",
  });
  const result = await build({
    absWorkingDir: web,
    entryPoints: ["preview/main.tsx"],
    tsconfig: "tsconfig.json",
    outfile: "market.js",
    bundle: true,
    external: ["circomlibjs", "snarkjs"],
    minify: true,
    platform: "browser",
    target: "es2022",
    jsx: "automatic",
    write: false,
    metafile: true,
    define: {
      "process.env.NODE_ENV": '"production"',
      "process.env.NEXT_PUBLIC_API_BASE": '""',
    },
    legalComments: "inline",
  });
  const js = result.outputFiles[0].text.replaceAll(
    "url(/examples.png)",
    "url(./examples.webp)",
  );
  assert.ok(js.includes("examples.webp"));
  assert.doesNotMatch(
    js,
    /127\.0\.0\.1|circomlibjs|snarkjs|localStorage|eth_requestAccounts|localhost|stealthPrivateKey|eth_sendTransaction|window\.ethereum/,
  );
  write("market.js", js);
  write(
    "market.css",
    read("src/app/globals.css").replace("/inter.woff2", "./inter.woff2") +
      "\n" +
      read("preview/preview.css"),
  );
  for (const file of ["inter.woff2", "seal.svg"])
    fs.copyFileSync(path.join(web, "public", file), path.join(out, file));
  await sharp(path.join(web, "public/examples.png"))
    .resize(512, 512, { fit: "inside" })
    .webp({ quality: 85 })
    .toFile(path.join(out, "examples.webp"));
  const licenses = [
    "react/LICENSE",
    "react-dom/LICENSE",
    "scheduler/LICENSE",
    "lightweight-charts/LICENSE",
    "ethers/LICENSE.md",
    "@noble/hashes/LICENSE",
  ];
  const credits = licenses.map(
    (name) =>
      name.slice(0, name.lastIndexOf("/")) +
      "\n" +
      read("node_modules/" + name),
  );
  write(
    "credits.txt",
    [
      read("public/credits.txt"),
      "TradingView Lightweight Charts™ v4.2.3 · Copyright (c) 2025 TradingView, Inc. · https://www.tradingview.com/",
      "fancy-canvas 2.1.0 · https://github.com/tradingview/fancy-canvas\n" +
        read("preview/fancy-canvas-LICENSE.txt"),
      ...credits,
    ]
      .join("\n\n")
      .replace(/[ \t]+$/gm, "")
      .trim() + "\n",
  );
  const html = fs.readFileSync(path.join(out, "index.html"), "utf8");
  write(
    "index.html",
    html.replace(/market\.(js|css)(?:\?v=[a-f0-9]+)?/g, (_, ext) => {
      const asset = "market." + ext;
      const digest = require("node:crypto")
        .createHash("sha256")
        .update(fs.readFileSync(path.join(out, asset)))
        .digest("hex");
      return asset + "?v=" + digest.slice(0, 12);
    }),
  );
  const packages = new Set(
    Object.keys(result.metafile.outputs["market.js"].inputs).map(
      (f) => f.split("node_modules/").pop().split("/")[0],
    ),
  );
  console.log(
    "Built static market bundle",
    js.length,
    [...packages].join(", "),
  );
})().catch((e) => {
  console.error(e.message.slice(0, 250));
  process.exitCode = 1;
});
