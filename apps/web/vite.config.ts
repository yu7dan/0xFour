import { marketApi } from "./server/market.ts";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

const CIRCUITS_ROOT = resolve(__dirname, "../../packages/circuits");
const DIST_CIRCUITS_DIR = resolve(__dirname, "dist/circuits");

interface CircuitArtifactSpec {
  urlName: string;
  srcPath: string;
  contentType: string;
  manifestHashKey?: "wasm" | "zkey" | "verificationKey";
}

const CIRCUIT_ARTIFACTS: readonly CircuitArtifactSpec[] = [
  {
    urlName: "claim-manifest.json",
    srcPath: resolve(CIRCUITS_ROOT, "artifacts/claim-manifest.json"),
    contentType: "application/json; charset=utf-8",
  },
  {
    urlName: "claim_verification_key.json",
    srcPath: resolve(CIRCUITS_ROOT, "artifacts/claim_verification_key.json"),
    contentType: "application/json; charset=utf-8",
    manifestHashKey: "verificationKey",
  },
  {
    urlName: "claim.wasm",
    srcPath: resolve(CIRCUITS_ROOT, "build/claim_js/claim.wasm"),
    contentType: "application/wasm",
    manifestHashKey: "wasm",
  },
  {
    urlName: "claim_final.zkey",
    srcPath: resolve(CIRCUITS_ROOT, "build/claim_final.zkey"),
    contentType: "application/octet-stream",
    manifestHashKey: "zkey",
  },
];

function sha256Hex(buf: Buffer): string {
  return "0x" + createHash("sha256").update(buf).digest("hex");
}

function serveCircuitsMiddleware(preferDist: boolean) {
  return (
    req: { url?: string },
    res: {
      statusCode: number;
      setHeader: (k: string, v: string) => void;
      end: (body?: Buffer | string) => void;
    },
    next: () => void
  ) => {
    const cleanUrl = (req.url ?? "").split("?")[0] ?? "";
    if (!cleanUrl.startsWith("/circuits/")) {
      next();
      return;
    }
    const fname = cleanUrl.slice("/circuits/".length);
    const spec = CIRCUIT_ARTIFACTS.find((a) => a.urlName === fname);
    if (!spec) {
      res.statusCode = 404;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ error: "circuit_artifact_not_found" }));
      return;
    }
    const distCandidate = resolve(DIST_CIRCUITS_DIR, spec.urlName);
    const filePath = preferDist && existsSync(distCandidate) ? distCandidate : spec.srcPath;
    if (!existsSync(filePath)) {
      res.statusCode = 404;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ error: "circuit_artifact_missing", file: spec.urlName }));
      return;
    }
    const bytes = readFileSync(filePath);
    res.statusCode = 200;
    res.setHeader("Content-Type", spec.contentType);
    res.setHeader("Content-Length", String(bytes.length));
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    res.end(bytes);
  };
}

function zeroXFourCircuitsPlugin(): Plugin {
  return {
    name: "0xfour-circuits-artifacts",
    apply: (_, env) => env.mode !== "review",
    configureServer(server) {
      server.middlewares.use(marketApi);
      server.middlewares.use(serveCircuitsMiddleware(false));
    },
    configurePreviewServer(server) {
      server.middlewares.use(marketApi);
      server.middlewares.use(serveCircuitsMiddleware(true));
    },
    closeBundle() {
      if (process.env.SKIP_LEGACY_CIRCUITS === "1") return;
      mkdirSync(DIST_CIRCUITS_DIR, { recursive: true });
      const manifestSpec = CIRCUIT_ARTIFACTS[0]!;
      if (!existsSync(manifestSpec.srcPath)) {
        throw new Error(`Missing locked circuit manifest: ${manifestSpec.srcPath}`);
      }
      const manifestRaw = readFileSync(manifestSpec.srcPath, "utf8");
      const manifest = JSON.parse(manifestRaw) as {
        hashes: Record<"wasm" | "zkey" | "verificationKey", string>;
      };

      for (const spec of CIRCUIT_ARTIFACTS) {
        if (!existsSync(spec.srcPath)) {
          throw new Error(
            `Missing compiled circuit artifact ${spec.urlName} at ${spec.srcPath}. Run "pnpm --filter @0xfour/circuits build" first.`
          );
        }
        if (spec.manifestHashKey) {
          const actual = sha256Hex(readFileSync(spec.srcPath));
          const expected = manifest.hashes[spec.manifestHashKey]?.toLowerCase();
          if (actual.toLowerCase() !== expected) {
            throw new Error(
              `Circuit artifact hash mismatch for ${spec.urlName}: expected ${expected}, got ${actual}`
            );
          }
        }
        copyFileSync(spec.srcPath, resolve(DIST_CIRCUITS_DIR, spec.urlName));
      }
    },
  };
}

export default defineConfig({
  plugins: [
    {
      name: "0xcat-isolate-dev-cache",
      apply: "serve",
      config(config, env) {
        if (env.isPreview || config.cacheDir) return;
        // A second dev server with different plugins can otherwise replace the
        // active session's lazy chunks between email submission and OTP entry.
        return { cacheDir: resolve(__dirname, "node_modules/.vite-0xcat-" + (config.server?.port ?? 3000)) };
      },
    },
    react(),
    zeroXFourCircuitsPlugin(),
  ],
  server: {
    port: 3000,
    host: true,
    proxy: {
      "/api": "http://127.0.0.1:8787",
      "/uploads": "http://127.0.0.1:8787",
      "/health": "http://127.0.0.1:8787",
    },
  },
  preview: {
    port: 3000,
    host: true,
  },
});
