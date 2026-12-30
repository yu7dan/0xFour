import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { SingleFlightCache } from "../server/cache.ts";
import { SlidingWindowLimiter } from "../server/rateLimit.ts";
import { sanitizeRpcHost, ServerTelemetry } from "../server/telemetry.ts";
import { createAppServer } from "../server/app.ts";

describe("server infrastructure (cache, rate limiter, telemetry, security headers)", () => {
  it("coalesces concurrent loads, enforces LRU + TTL and never caches failures", async () => {
    const cache = new SingleFlightCache<string>({ maxEntries: 2, ttlMs: 500 });
    let calls = 0;
    const loader = async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 15));
      return "ok-" + calls;
    };
    const [a, b] = await Promise.all([cache.getOrLoad("k1", loader), cache.getOrLoad("k1", loader)]);
    expect(a).toBe("ok-1");
    expect(b).toBe("ok-1");
    expect(calls).toBe(1);
    expect(cache.stats()).toMatchObject({ size: 1, coalesced: 1, misses: 1 });

    // Hit from cache
    expect(await cache.getOrLoad("k1", loader)).toBe("ok-1");
    expect(cache.stats().hits).toBe(1);

    // LRU eviction with maxEntries = 2
    cache.set("k2", "v2", 5000, 100);
    cache.set("k3", "v3", 5000, 100);
    expect(cache.get("k1", 100)).toBeUndefined();
    expect(cache.get("k2", 100)).toBe("v2");
    expect(cache.get("k3", 100)).toBe("v3");

    // Expiry check
    expect(cache.get("k2", 6000)).toBeUndefined();

    // Failed loads are never cached
    const fail = vi.fn().mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce("recovered");
    await expect(cache.getOrLoad("err", fail)).rejects.toThrow("boom");
    expect(await cache.getOrLoad("err", fail)).toBe("recovered");
    expect(fail).toHaveBeenCalledTimes(2);
  });

  it("enforces per-IP sliding window limits and resets after window expiry", () => {
    const limiter = new SlidingWindowLimiter({ limit: 2, windowMs: 10_000, maxKeys: 3 });
    expect(limiter.check("1.1.1.1", 1000)).toMatchObject({ allowed: true, remaining: 1 });
    expect(limiter.check("1.1.1.1", 2000)).toMatchObject({ allowed: true, remaining: 0 });
    const blocked = limiter.check("1.1.1.1", 3000);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBe(8);

    // Independent client is unaffected
    expect(limiter.check("2.2.2.2", 3000)).toMatchObject({ allowed: true, remaining: 1 });

    // Window rolls past 1000 + 10_000
    expect(limiter.check("1.1.1.1", 11_500)).toMatchObject({ allowed: true, remaining: 0 });

    // Max key bound evicts oldest bucket
    limiter.check("3.3.3.3", 11_500);
    limiter.check("4.4.4.4", 11_500);
    expect(limiter.size()).toBeLessThanOrEqual(3);
  });

  it("sanitizes RPC hosts and reports aggregate percentiles without PII", () => {
    expect(sanitizeRpcHost("https://user:secret@bsc-rpc.publicnode.com/v2/my-secret-api-key?token=xyz")).toBe(
      "bsc-rpc.publicnode.com",
    );
    expect(sanitizeRpcHost("https://secret-key.bsc.example.com/")).toBe("custom-rpc");
    expect(sanitizeRpcHost("not-a-url")).toBe("invalid-rpc");

    const tel = new ServerTelemetry();
    tel.setRpcUrls(["https://bsc-rpc.publicnode.com/secret-path"]);
    tel.recordBscHead(142_300_000, 1_798_600_000);
    tel.recordDexBoard(1_798_600_010, false, 2);
    tel.recordIssueTerms("Classic", 1_798_600_020_000);
    for (const ms of [10, 20, 30, 40, 200]) tel.recordRequest("markets", 200, ms);
    tel.recordRequest("markets", 503, 500);
    tel.recordRateLimited();

    const snap = tel.snapshot({ market: 24, issue: 5 }, 1_798_600_030_000);
    expect(snap).toMatchObject({ ok: false, alive: true, readiness: "degraded" });
    expect(snap.dependencies.markets.state).toBe("failed");
    expect(snap.chainId).toBe(56);
    expect(snap.dependencies.bsc.rpcHosts).toEqual(["bsc-rpc.publicnode.com"]);
    expect(snap.dependencies.bsc.lastBlock).toBe(142_300_000);
    expect(snap.dependencies.bsc.lagSec).toBe(30);
    expect(snap.dependencies.dex).toMatchObject({ ageSec: 20, partial: false });
    expect(snap.dependencies.issue.classicTermsAgeSec).toBe(10);
    expect(snap.routes.markets).toMatchObject({ requests: 6, errors4xx: 0, errors5xx: 1, p50Ms: 30, p95Ms: 500 });
    expect(snap.rateLimited).toBe(1);
  });

  it("keeps missing samples unknown and degrades immediately on partial, empty or failed reads", () => {
    const now = 1_800_000_000;
    const tel = new ServerTelemetry("ABCDEF0123456789abcdef0123456789abcdef01");
    const snapshot = () => tel.snapshot({ market: 24, issue: 5 }, now * 1000);
    expect(snapshot()).toMatchObject({ ok: false, alive: true, readiness: "unknown", revision: "abcdef012345" });
    tel.recordBscHead(12, now);
    tel.recordMarkets(now, 1);
    tel.recordDexBoard(now, true, 2);
    expect(snapshot()).toMatchObject({ readiness: "degraded", dependencies: { dex: { state: "partial" } } });
    tel.recordDexBoard(now, false, 0);
    expect(snapshot().dependencies.dex.state).toBe("empty");
    tel.recordDexBoard(now, false, 2);
    tel.recordIssueTerms("Classic", now * 1000);
    expect(snapshot().readiness).toBe("unknown");
    tel.recordIssueFailure("OpenFour");
    expect(snapshot()).toMatchObject({ readiness: "degraded", dependencies: { issue: { openFour: "failed" } } });
    tel.recordIssueTerms("OpenFour", now * 1000);
    expect(snapshot()).toMatchObject({ ok: true, readiness: "ready" });
    tel.recordRequest("dex", 503, 100);
    expect(snapshot().dependencies.dex).toMatchObject({ state: "failed", ageSec: 0 });
    tel.recordDexBoard(now, false, 1);
    tel.recordRequest("issue", 422, 10);
    expect(snapshot().readiness).toBe("ready");
  });

  it("expires each observation independently even when quotes keep advancing the BSC head", () => {
    const now = 1_800_000_000;
    const tel = new ServerTelemetry("abcdef0\nsecret");
    const snapshot = (seconds: number) => tel.snapshot({ market: 24, issue: 5 }, (now + seconds) * 1000);
    tel.recordBscHead(100, now);
    tel.recordMarkets(now, 1);
    tel.recordDexBoard(now, false, 1);
    tel.recordIssueTerms("Classic", now * 1000);
    tel.recordIssueTerms("OpenFour", now * 1000);
    expect(snapshot(14)).toMatchObject({ ok: true, revision: null });
    expect(snapshot(15)).toMatchObject({
      ok: false, readiness: "degraded", dependencies: { issue: { classic: "stale", openFour: "stale" } },
    });
    expect(snapshot(30).dependencies.dex.state).toBe("stale");
    tel.recordBscHead(200, now + 60);
    expect(snapshot(60).dependencies).toMatchObject({ bsc: { state: "ready" }, markets: { state: "stale" } });
    expect(snapshot(120).dependencies.bsc.state).toBe("stale");
    tel.recordBscHead(210, now + 180);
    expect(snapshot(120).dependencies.bsc.state).toBe("invalid");
  });

  it("exposes /api/spot/status and sets security headers on HTML and API responses", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cat-sec-server-"));
    await writeFile(join(dir, "index.html"), "<!doctype html><title>0xcat</title>");
    const server = createAppServer({ staticDir: dir });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const port = (server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}`;
    try {
      const html = await fetch(base + "/");
      expect(html.status).toBe(200);
      expect(html.headers.get("x-frame-options")).toBe("DENY");
      expect(html.headers.get("permissions-policy")).toContain("camera=()");
      expect(html.headers.get("cross-origin-opener-policy")).toBe("same-origin-allow-popups");

      const status = await fetch(base + "/api/spot/status");
      expect(status.status).toBe(200);
      expect(status.headers.get("cache-control")).toBe("no-store");
      expect(status.headers.get("x-frame-options")).toBe("DENY");
      const body = await status.json();
      expect(body).toMatchObject({
        ok: false,
        alive: true,
        readiness: "unknown",
        dependencies: { bsc: { state: "unknown" }, issue: { classic: "unknown", openFour: "unknown" } },
        service: "0xcat-spot",
        chainId: 56,
        inflight: { marketLimit: 24, issueLimit: 5 },
      });
    } finally {
      server.closeAllConnections();
      server.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
