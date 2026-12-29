import { request as httpRequest } from "node:http";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { describe, expect, it } from "vitest";
import { createAppServer } from "../server/app.ts";

describe("standalone 0xcat app server", () => {
  it("serves health, revalidating HTML, immutable assets, SPA fallback and blocks traversal", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cat-app-server-"));
    const dist = join(dir, "dist");
    await mkdir(join(dist, "assets"), { recursive: true });
    await writeFile(join(dir, "secret.txt"), "do-not-leak");
    await writeFile(join(dist, "index.html"), "<!doctype html><title>0xcat</title>");
    await writeFile(join(dist, "assets", "bundle.js"), "console.log('ok');");

    const server = createAppServer({ staticDir: dist });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const port = (server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}`;

    try {
      const health = await fetch(base + "/api/spot/health");
      expect(health.status).toBe(200);
      expect(await health.json()).toEqual({ ok: true });

      const root = await fetch(base + "/");
      expect(root.status).toBe(200);
      expect(root.headers.get("cache-control")).toBe("no-cache");
      expect(root.headers.get("x-content-type-options")).toBe("nosniff");
      expect(root.headers.get("referrer-policy")).toBe("no-referrer");
      expect(await root.text()).toContain("0xcat");

      const asset = await fetch(base + "/assets/bundle.js");
      expect(asset.status).toBe(200);
      expect(asset.headers.get("cache-control")).toContain("immutable");
      expect(asset.headers.get("content-type")).toContain("javascript");

      const missingAsset = await fetch(base + "/assets/missing.js");
      expect(missingAsset.status).toBe(404);

      const spa = await fetch(base + "/anything");
      expect(spa.status).toBe(200);
      expect(await spa.text()).toContain("0xcat");

      const traversal = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = httpRequest(
          { host: "127.0.0.1", port, path: "/%2e%2e/secret.txt", method: "GET" },
          (res) => {
            let body = "";
            res.setEncoding("utf8");
            res.on("data", (chunk) => (body += chunk));
            res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
          },
        );
        req.on("error", reject);
        req.end();
      });
      expect(traversal.status).toBe(403);
      expect(traversal.body).not.toContain("do-not-leak");

      const postStatic = await fetch(base + "/", { method: "POST" });
      expect(postStatic.status).toBe(405);
    } finally {
      server.closeAllConnections();
      server.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("enforces read-only mode when REVIEW_ONLY is enabled", async () => {
    const server = createAppServer({ readOnly: true });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const port = (server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}`;
    try {
      const health = await fetch(base + "/api/spot/health");
      expect(health.status).toBe(200);
      expect(await health.json()).toEqual({ ok: true });

      const write = await fetch(base + "/api/spot/issue/nonce", { method: "POST" });
      expect(write.status).toBe(405);
      expect(await write.json()).toEqual({ error: "read_only" });
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});
