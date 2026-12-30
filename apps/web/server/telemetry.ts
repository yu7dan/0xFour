// Privacy-preserving operational telemetry for the 0xcat BFF.
// Records aggregate route timings, error counts, concurrency gauges and sanitized dependency freshness.
// Never records user IPs, wallet addresses, request bodies, auth headers or query strings.

export type RouteGroup = "markets" | "dex" | "token" | "quote" | "issue" | "icon" | "status";

interface RouteCounter {
  requests: number;
  errors4xx: number;
  errors5xx: number;
  latenciesMs: number[];
}

export interface RouteSummary {
  requests: number;
  errors4xx: number;
  errors5xx: number;
  p50Ms: number | null;
  p95Ms: number | null;
}

export interface StatusSnapshot {
  ok: boolean;
  service: "0xcat-spot";
  chainId: 56;
  uptimeSec: number;
  inflight: {
    market: number;
    marketLimit: number;
    issue: number;
    issueLimit: number;
  };
  dependencies: {
    bsc: {
      lastBlock: number | null;
      lastBlockTimestamp: number | null;
      lagSec: number | null;
      rpcHosts: string[];
    };
    dex: {
      lastFetched: number | null;
      ageSec: number | null;
      partial: boolean | null;
    };
    issue: {
      classicTermsAgeSec: number | null;
      openFourTermsAgeSec: number | null;
    };
  };
  routes: Record<RouteGroup, RouteSummary>;
  rateLimited: number;
}

const MAX_SAMPLES = 64;
const GROUPS: RouteGroup[] = ["markets", "dex", "token", "quote", "issue", "icon", "status"];

export function sanitizeRpcHost(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return parsed.hostname;
  } catch {
    return "invalid-rpc";
  }
}

function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[index]!);
}

export class ServerTelemetry {
  private readonly startedAt = Date.now();
  private readonly counters: Record<RouteGroup, RouteCounter>;
  private marketInflight = 0;
  private issueInflight = 0;
  private rateLimited = 0;
  private bscBlock: number | null = null;
  private bscTimestamp: number | null = null;
  private dexFetched: number | null = null;
  private dexPartial: boolean | null = null;
  private classicTermsMs: number | null = null;
  private openFourTermsMs: number | null = null;
  private rpcHosts: string[] = [];

  constructor() {
    const empty = (): RouteCounter => ({ requests: 0, errors4xx: 0, errors5xx: 0, latenciesMs: [] });
    this.counters = {
      markets: empty(),
      dex: empty(),
      token: empty(),
      quote: empty(),
      issue: empty(),
      icon: empty(),
      status: empty(),
    };
  }

  setRpcUrls(urls: string[]): void {
    this.rpcHosts = urls.map(sanitizeRpcHost);
  }

  setInflight(kind: "market" | "issue", count: number): void {
    if (kind === "market") this.marketInflight = count;
    else this.issueInflight = count;
  }

  recordRateLimited(): void {
    this.rateLimited++;
  }

  recordRequest(group: RouteGroup, statusCode: number, durationMs: number): void {
    const c = this.counters[group];
    c.requests++;
    if (statusCode >= 500) c.errors5xx++;
    else if (statusCode >= 400) c.errors4xx++;
    if (Number.isFinite(durationMs) && durationMs >= 0) {
      c.latenciesMs.push(durationMs);
      if (c.latenciesMs.length > MAX_SAMPLES) c.latenciesMs.shift();
    }
  }

  recordBscHead(block: number, timestamp: number): void {
    if (this.bscBlock === null || block >= this.bscBlock) {
      this.bscBlock = block;
      this.bscTimestamp = timestamp;
    }
  }

  recordDexBoard(fetched: number, partial: boolean): void {
    this.dexFetched = fetched;
    this.dexPartial = partial;
  }

  recordIssueTerms(engine: "Classic" | "OpenFour", now = Date.now()): void {
    if (engine === "Classic") this.classicTermsMs = now;
    else this.openFourTermsMs = now;
  }

  snapshot(limits: { market: number; issue: number }, now = Date.now()): StatusSnapshot {
    const nowSec = Math.floor(now / 1000);
    const routes = Object.fromEntries(
      GROUPS.map((g) => {
        const c = this.counters[g];
        return [
          g,
          {
            requests: c.requests,
            errors4xx: c.errors4xx,
            errors5xx: c.errors5xx,
            p50Ms: percentile(c.latenciesMs, 50),
            p95Ms: percentile(c.latenciesMs, 95),
          },
        ];
      }),
    ) as Record<RouteGroup, RouteSummary>;

    return {
      ok: true,
      service: "0xcat-spot",
      chainId: 56,
      uptimeSec: Math.max(0, Math.floor((now - this.startedAt) / 1000)),
      inflight: {
        market: this.marketInflight,
        marketLimit: limits.market,
        issue: this.issueInflight,
        issueLimit: limits.issue,
      },
      dependencies: {
        bsc: {
          lastBlock: this.bscBlock,
          lastBlockTimestamp: this.bscTimestamp,
          lagSec: this.bscTimestamp !== null ? Math.max(0, nowSec - this.bscTimestamp) : null,
          rpcHosts: this.rpcHosts,
        },
        dex: {
          lastFetched: this.dexFetched,
          ageSec: this.dexFetched !== null ? Math.max(0, nowSec - this.dexFetched) : null,
          partial: this.dexPartial,
        },
        issue: {
          classicTermsAgeSec:
            this.classicTermsMs !== null ? Math.max(0, Math.floor((now - this.classicTermsMs) / 1000)) : null,
          openFourTermsAgeSec:
            this.openFourTermsMs !== null
              ? Math.max(0, Math.floor((now - this.openFourTermsMs) / 1000))
              : null,
        },
      },
      routes,
      rateLimited: this.rateLimited,
    };
  }
}

export const telemetry = new ServerTelemetry();
