// Run from apps/web locally or with a separate Vercel-linked staging directory.
// Only the static client and a GET-only BSC read function are deployed.
import { build } from "vite";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

let out = resolve("node_modules/.cache/0xcat-review");
if (process.argv[2]) {
  const dir = resolve(process.argv[2]);
  if (dir === process.cwd()) throw Error("Specify a separate preview directory");
  const project = JSON.parse(await readFile(join(dir, ".vercel/project.json"), "utf8"));
  if (project.projectName !== "0xcat-stage-a") throw Error("Expected 0xcat-stage-a preview project");
  out = join(dir, ".vercel/output");
}
const fn = join(out, "functions/api/spot.func");
await mkdir(fn, { recursive: true });
await build({ mode: "review", build: { outDir: join(out, "static"), emptyOutDir: true } });
await build({
  configFile: false,
  publicDir: false,
  ssr: { noExternal: true },
  build: {
    ssr: "server/review.ts",
    target: "node24",
    outDir: fn,
    emptyOutDir: true,
    rollupOptions: { output: { entryFileNames: "index.mjs", inlineDynamicImports: true } },
  },
});
await writeFile(
  join(fn, ".vc-config.json"),
  JSON.stringify({
    runtime: "nodejs24.x",
    handler: "index.mjs",
    launcherType: "Nodejs",
  }),
);
await writeFile(
  join(out, "config.json"),
  JSON.stringify({
    version: 3,
    routes: [
      {
        src: "/(.*)",
        headers: {
          "X-Robots-Tag": "noindex, nofollow",
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "no-referrer",
        },
        continue: true,
      },
      { src: "/api/spot/(.*)", dest: "/api/spot?route=$1" },
      { handle: "filesystem" },
    ],
  }),
);
