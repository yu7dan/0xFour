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

type SampleState = "unknown" | "ready" | "stale" | "failed" | "partial" | "empty" | "invalid";
type Engine = "Classic" | "OpenFour";

// Block timestamps include BSC confirmation lag. Board and preview ages follow their cache lifetimes.
export const freshnessSec = { block: 60, dex: 30, issue: 15, clockSkew: 30 } as const;

function sampleState(age: number | null, lifetime: number, failed = false): SampleState {
  if (failed) return "failed";
  if (age === null) return "unknown";
  if (!Number.isSafeInteger(age) || age < -freshnessSec.clockSkew) return "invalid";
  return age >= lifetime ? "stale" : "ready";
}

function boardState(state: SampleState, listings: number | null, partial = false): SampleState {
  if (state !== "ready") return state;
  if (partial) return "partial";
  return listings ? "ready" : "empty";
}

export interface StatusSnapshot {
  ok: boolean;
  alive: true;
  readiness: "unknown" | "ready" | "degraded";
  revision: string | null;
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
      state: SampleState;
      lastBlock: number | null;
      lastBlockTimestamp: number | null;
      lagSec: number | null;
      rpcHosts: string[];
    };
    markets: {
      state: SampleState;
      timestamp: number | null;
      ageSec: number | null;
      listings: number | null;
    };
    dex: {
      state: SampleState;
      listings: number | null;
      lastFetched: number | null;
      ageSec: number | null;
      partial: boolean | null;
    };
    issue: {
      classic: SampleState;
      openFour: SampleState;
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
    const { hostname } = new URL(rawUrl);
    // Private providers may embed keys or tenant IDs in the hostname itself.
    return hostname === "bsc-rpc.publicnode.com" || hostname === "56.rpc.thirdweb.com" ? hostname : "custom-rpc";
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
  private marketTimestamp: number | null = null;
  private marketListings: number | null = null;
  private marketPartial = false;
  private dexListings: number | null = null;
  private readonly failed = new Set<"markets" | "dex" | Engine>();
  private dexFetched: number | null = null;
  private dexPartial: boolean | null = null;
  private classicTermsMs: number | null = null;
  private openFourTermsMs: number | null = null;
  private rpcHosts: string[] = [];

  readonly revision: string | null;

  constructor(commit?: string) {
    this.revision = commit && /^(?:[a-f\d]{7,12}|[a-f\d]{40})$/i.test(commit) ? commit.slice(0, 12).toLowerCase() : null;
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
    if (statusCode >= 500 && (group === "markets" || group === "dex")) this.failed.add(group);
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

  recordMarkets(timestamp: number, listings: number, partial = false): void {
    this.marketPartial = partial;
    this.failed.delete("markets");
    this.marketTimestamp = timestamp;
    this.marketListings = listings;
  }

  recordDexBoard(fetched: number, partial: boolean, listings: number): void {
    this.failed.delete("dex");
    this.dexListings = listings;
    this.dexFetched = fetched;
    this.dexPartial = partial;
  }

  recordIssueFailure(engine: Engine): void {
    this.failed.add(engine);
  }

  recordIssueTerms(engine: Engine, now = Date.now()): void {
    this.failed.delete(engine);
    if (engine === "Classic") this.classicTermsMs = now;
    else this.openFourTermsMs = now;
  }

  snapshot(limits: { market: number; issue: number }, now = Date.now()): StatusSnapshot {
    const nowSec = Math.floor(now / 1000);
    const lagSec = this.bscTimestamp === null ? null : nowSec - this.bscTimestamp;
    const marketAge = this.marketTimestamp === null ? null : nowSec - this.marketTimestamp;
    const dexAge = this.dexFetched === null ? null : nowSec - this.dexFetched;
    const ageSec = (ms: number | null) => ms === null ? null : Math.floor((now - ms) / 1000);
    const classicTermsAgeSec = ageSec(this.classicTermsMs);
    const openFourTermsAgeSec = ageSec(this.openFourTermsMs);
    const bsc = sampleState(lagSec, freshnessSec.block);
    const markets = boardState(
      sampleState(marketAge, freshnessSec.block, this.failed.has("markets")), this.marketListings, this.marketPartial,
    );
    const dex = boardState(
      sampleState(dexAge, freshnessSec.dex, this.failed.has("dex")), this.dexListings, this.dexPartial === true,
    );
    const classic = sampleState(classicTermsAgeSec, freshnessSec.issue, this.failed.has("Classic"));
    const openFour = sampleState(openFourTermsAgeSec, freshnessSec.issue, this.failed.has("OpenFour"));
    const states = [bsc, markets, dex, classic, openFour];
    const readiness = states.some((state) => state !== "ready" && state !== "unknown")
      ? "degraded"
      : states.includes("unknown") ? "unknown" : "ready";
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
      ok: readiness === "ready",
      alive: true,
      readiness,
      revision: this.revision,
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
          state: bsc,
          lastBlock: this.bscBlock,
          lastBlockTimestamp: this.bscTimestamp,
          lagSec,
          rpcHosts: this.rpcHosts,
        },
        markets: {
          state: markets,
          timestamp: this.marketTimestamp,
          ageSec: marketAge,
          listings: this.marketListings,
        },
        dex: {
          state: dex,
          listings: this.dexListings,
          lastFetched: this.dexFetched,
          ageSec: dexAge,
          partial: this.dexPartial,
        },
        issue: { classic, openFour, classicTermsAgeSec, openFourTermsAgeSec },
      },
      routes,
      rateLimited: this.rateLimited,
    };
  }
}

export const telemetry = new ServerTelemetry(
  process.env.RAILWAY_GIT_COMMIT_SHA ?? process.env.VERCEL_GIT_COMMIT_SHA ?? process.env.GIT_COMMIT_SHA ?? process.env.GITHUB_SHA,
);
