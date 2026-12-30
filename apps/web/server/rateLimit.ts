// Bounded per-IP sliding-window rate limiter.
// Prevents a single client from exhausting shared RPC or Four.meme issuance concurrency.
// Client IP strings stay strictly in-memory for rate-limit bucketing and are never logged or exported.
import type { IncomingMessage, ServerResponse } from "node:http";

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSec: number;
}

export function clientKey(req: IncomingMessage): string {
  const forwarded = req.headers["x-forwarded-for"];
  const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  if (typeof raw === "string") {
    const first = raw.split(",")[0]?.trim();
    if (first && first.length <= 64) return first;
  }
  const remote = req.socket?.remoteAddress;
  return typeof remote === "string" && remote.length <= 64 ? remote : "unknown";
}

export class SlidingWindowLimiter {
  private readonly buckets = new Map<string, number[]>();
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly maxKeys: number;
  private ops = 0;

  constructor(options: { limit: number; windowMs: number; maxKeys?: number }) {
    if (!Number.isInteger(options.limit) || options.limit < 1) {
      throw new RangeError("limit must be a positive integer");
    }
    if (!Number.isFinite(options.windowMs) || options.windowMs < 1000) {
      throw new RangeError("windowMs must be >= 1000");
    }
    this.limit = options.limit;
    this.windowMs = options.windowMs;
    this.maxKeys = options.maxKeys ?? 2000;
  }

  check(key: string, now = Date.now()): RateLimitResult {
    const cutoff = now - this.windowMs;
    if (++this.ops % 256 === 0) this.sweep(cutoff);

    const existing = this.buckets.get(key);
    const active = existing ? existing.filter((ts) => ts > cutoff) : [];

    if (active.length >= this.limit) {
      this.buckets.set(key, active);
      const oldest = active[0] ?? now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      return { allowed: false, limit: this.limit, remaining: 0, retryAfterSec };
    }

    if (!existing && this.buckets.size >= this.maxKeys) {
      this.sweep(cutoff);
      if (this.buckets.size >= this.maxKeys) {
        const oldestKey = this.buckets.keys().next().value;
        if (oldestKey !== undefined) this.buckets.delete(oldestKey);
      }
    }

    active.push(now);
    this.buckets.set(key, active);
    return {
      allowed: true,
      limit: this.limit,
      remaining: Math.max(0, this.limit - active.length),
      retryAfterSec: 0,
    };
  }

  private sweep(cutoff: number): void {
    for (const [k, list] of this.buckets) {
      const kept = list.filter((ts) => ts > cutoff);
      if (kept.length === 0) this.buckets.delete(k);
      else this.buckets.set(k, kept);
    }
  }

  size(): number {
    return this.buckets.size;
  }

  reset(): void {
    this.buckets.clear();
  }
}

export function applyRateHeaders(res: ServerResponse, result: RateLimitResult): void {
  res.setHeader("X-RateLimit-Limit", String(result.limit));
  res.setHeader("X-RateLimit-Remaining", String(result.remaining));
  if (!result.allowed) {
    res.setHeader("Retry-After", String(result.retryAfterSec));
  }
}
