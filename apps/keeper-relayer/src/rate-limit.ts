/**
 * Pure in-memory sliding-window rate limiter (NEVER persisted to disk or logs).
 * Enforces ARCHITECTURE.md §7.2 & RES-07 defaults:
 *   - 10 requests / 60s per client IP (keyed via ephemeral salted hash in RAM)
 *   - 60 requests / 60s per launch token
 */
import { createHash, randomBytes } from "node:crypto";

export interface RateLimitDecision {
  allowed: boolean;
  retryAfterSeconds: number;
  scope?: "ip" | "launch";
}

export class SlidingWindowLimiter {
  private readonly windowMs: number;
  private readonly maxPerIp: number;
  private readonly maxPerLaunch: number;
  private readonly nowMs: () => number;
  private readonly ephemeralSalt = randomBytes(16);
  private readonly ipHits = new Map<string, number[]>();
  private readonly launchHits = new Map<string, number[]>();

  constructor(opts?: {
    windowMs?: number;
    maxPerIp?: number;
    maxPerLaunch?: number;
    nowMs?: () => number;
  }) {
    this.windowMs = opts?.windowMs ?? 60_000;
    this.maxPerIp = opts?.maxPerIp ?? 10;
    this.maxPerLaunch = opts?.maxPerLaunch ?? 60;
    this.nowMs = opts?.nowMs ?? (() => Date.now());
  }

  private hashIp(ip: string): string {
    return createHash("sha256").update(this.ephemeralSalt).update(ip).digest("hex");
  }

  private prune(bucket: number[], now: number): number[] {
    const cutoff = now - this.windowMs;
    let i = 0;
    while (i < bucket.length && bucket[i]! <= cutoff) i++;
    return i > 0 ? bucket.slice(i) : bucket;
  }

  /**
   * Checks and records a single request atomically against both per-IP and per-launch windows.
   * Rejects without recording if either window is saturated.
   */
  consume(clientIp: string, launchToken: string): RateLimitDecision {
    const now = this.nowMs();
    const ipKey = this.hashIp(clientIp || "unknown");
    const launchKey = launchToken.toLowerCase();

    const ipList = this.prune(this.ipHits.get(ipKey) ?? [], now);
    if (ipList.length >= this.maxPerIp) {
      this.ipHits.set(ipKey, ipList);
      const oldest = ipList[0]!;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      return { allowed: false, retryAfterSeconds, scope: "ip" };
    }

    const launchList = this.prune(this.launchHits.get(launchKey) ?? [], now);
    if (launchList.length >= this.maxPerLaunch) {
      this.launchHits.set(launchKey, launchList);
      const oldest = launchList[0]!;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      return { allowed: false, retryAfterSeconds, scope: "launch" };
    }

    ipList.push(now);
    launchList.push(now);
    this.ipHits.set(ipKey, ipList);
    this.launchHits.set(launchKey, launchList);
    return { allowed: true, retryAfterSeconds: 0 };
  }
}
