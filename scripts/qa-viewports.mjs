#!/usr/bin/env node
/**
 * Browser QA matrix for the 0xFour web app (Gate 2 / UX-04).
 *
 * Covers 5 routes x 2 viewports x 2 themes x 2 locales = 40 combinations and
 * writes `evidence/gate2/matrix.json` plus full-page screenshots.
 *
 * Requires a running web app (`QA_BASE_URL`, default http://127.0.0.1:3100) and
 * the `ego-browser` CLI on PATH. Results are only meaningful for the commit
 * recorded in the output; `generate-acceptance-report.ts` marks the matrix STALE
 * when `generatedFromCommit` no longer matches HEAD.
 *
 * Usage:
 *   QA_BASE_URL=http://127.0.0.1:3100 node scripts/qa-viewports.mjs
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BASE = (process.env.QA_BASE_URL ?? "http://127.0.0.1:3100").replace(/\/+$/, "");
const TOKEN = process.env.QA_TOKEN ?? "0x4a74a60d7A3aC5fA80646C704C89D0982B41FD50";
const OUT_DIR = path.join(ROOT, "evidence/gate2");
const SCREEN_DIR = path.join(OUT_DIR, "screens");

/**
 * Consumer-journey routes. The verify page is intentionally excluded from the
 * forbidden-term scan: PRD allows cryptographic vocabulary there.
 */
const ROUTES = [
  { id: "/", hash: "#/", scanForbidden: true },
  { id: "/create", hash: "#/launch", scanForbidden: true },
  { id: "/my", hash: "#/portfolio", scanForbidden: true },
  { id: `/launch/${TOKEN}`, hash: `#/token/${TOKEN}`, scanForbidden: true },
  { id: `/verify/${TOKEN}`, hash: `#/verify/${TOKEN}`, scanForbidden: false },
];

const VIEWPORTS = [
  { id: "desktop", width: 1440, height: 900, mobile: false, dpr: 1 },
  { id: "mobile", width: 390, height: 844, mobile: true, dpr: 2 },
];

const THEMES = ["dark", "light"];
const LOCALES = ["zh-CN", "en"];

/** PRD §5.4 forbidden developer vocabulary for the main consumer journey. */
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

const SPACE = "0xfour-qa-matrix";

mkdirSync(SCREEN_DIR, { recursive: true });

const commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
  cwd: ROOT,
  encoding: "utf8",
}).trim();

const driver = `
const task = await createTaskSpace(${JSON.stringify(SPACE)});
const page = task.page("p1");
const BASE = ${JSON.stringify(BASE)};
const ROUTES = ${JSON.stringify(ROUTES)};
const VIEWPORTS = ${JSON.stringify(VIEWPORTS)};
const THEMES = ${JSON.stringify(THEMES)};
const LOCALES = ${JSON.stringify(LOCALES)};
const FORBIDDEN = ${JSON.stringify(FORBIDDEN_TERMS)};
const SCREEN_DIR = ${JSON.stringify(SCREEN_DIR)};
const results = [];
let idx = 0;

for (const vp of VIEWPORTS) {
  await page.cdp("Emulation.setDeviceMetricsOverride", {
    width: vp.width, height: vp.height, deviceScaleFactor: vp.dpr, mobile: vp.mobile,
  });
  for (const route of ROUTES) {
    for (const theme of THEMES) {
      for (const locale of LOCALES) {
        idx += 1;
        const url = BASE + "/?theme=" + theme + "&lang=" + locale + route.hash;
        await page.goto(url);
        await page.waitForTimeout(2500);
        const metrics = await page.evaluate((forbidden, scanForbidden) => {
          const de = document.documentElement;
          const text = document.body ? document.body.innerText : "";
          const imgs = [...document.querySelectorAll("img")];
          const broken = imgs.filter((i) => i.src && i.complete && i.naturalWidth === 0).length;
          const hits = scanForbidden
            ? forbidden.filter((t) => text.toLowerCase().includes(t.toLowerCase()))
            : [];
          const primary = [...document.querySelectorAll("button, a")].filter((el) => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && !el.hasAttribute("disabled");
          }).length;
          return {
            themeAttr: de.getAttribute("data-theme"),
            langAttr: de.getAttribute("lang"),
            scrollW: de.scrollWidth,
            innerW: window.innerWidth,
            overflowPx: Math.max(0, de.scrollWidth - window.innerWidth),
            brokenImages: broken,
            forbiddenHits: hits,
            textLen: text.length,
            interactiveControls: primary,
          };
        }, FORBIDDEN, route.scanForbidden);
        const name = [
          vp.id,
          route.id.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "") || "root",
          theme,
          locale,
        ].join("__") + ".png";
        await page.screenshot({ path: SCREEN_DIR + "/" + name });
        results.push({
          idx,
          vp: vp.id,
          route: route.id,
          theme,
          locale,
          screenshot: "screens/" + name,
          ...metrics,
        });
      }
    }
  }
}

await task.finish({ keep: [] });
console.log("QA_JSON_BEGIN" + JSON.stringify(results) + "QA_JSON_END");
`;

// ego-browser writes the script's console output to stderr, so both streams are needed.
const run = spawnSync("ego-browser", ["nodejs"], {
  input: driver,
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
});
if (run.error) throw run.error;
const raw = `${run.stdout ?? ""}\n${run.stderr ?? ""}`;

// The driver brackets its payload with explicit markers because the CLI writes
// notices and a trailing task-space status line around it.
const begin = raw.indexOf("QA_JSON_BEGIN");
const end = raw.indexOf("QA_JSON_END");
if (begin < 0 || end < 0 || end < begin) {
  console.error(raw);
  throw new Error("QA driver did not return results");
}
const results = JSON.parse(raw.slice(begin + "QA_JSON_BEGIN".length, end));

const fails = results.filter(
  (r) =>
    r.overflowPx > 0 ||
    r.brokenImages > 0 ||
    r.forbiddenHits.length > 0 ||
    r.themeAttr !== r.theme ||
    r.interactiveControls === 0
);

const matrix = {
  generatedFromCommit: commit,
  generatedAt: new Date().toISOString(),
  baseUrl: BASE,
  total: results.length,
  passCount: results.length - fails.length,
  fails,
  results,
};

writeFileSync(path.join(OUT_DIR, "matrix.json"), JSON.stringify(matrix, null, 2) + "\n");
console.log(
  `matrix: ${matrix.passCount}/${matrix.total} PASS (commit ${commit}) -> evidence/gate2/matrix.json`
);
if (fails.length) {
  console.error("failures:");
  for (const f of fails) {
    console.error(
      `  #${f.idx} ${f.vp} ${f.route} ${f.theme} ${f.locale}: overflow=${f.overflowPx} broken=${f.brokenImages} forbidden=${f.forbiddenHits.join("|")} themeAttr=${f.themeAttr}`
    );
  }
  process.exitCode = 1;
}
