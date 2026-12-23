import { ethers } from "ethers";
import type { HealthInfo, StealthPosition, TokenItem } from "./api";

// Never stringify a whole position. It also contains the one-time private key.
// The scope covers everything a balance reading depends on: chain, deployment,
// RPC endpoint, router, account, project tokens and one-time accounts.
export function portfolioScope(
  health: HealthInfo | null,
  account: string,
  tokens: Pick<TokenItem, "address">[],
  positions: Pick<StealthPosition, "id" | "tokenAddress" | "stealthAddress">[],
): string {
  if (!health || !account) return "";
  return JSON.stringify({
    chain: health.chainId,
    deployment: health.deployedAt ?? "",
    url: health.rpcUrl,
    router: health.addresses.router.toLowerCase(),
    account: account.toLowerCase(),
    tokens: tokens.map((t) => t.address.toLowerCase()).sort(),
    positions: positions
      .map(({ id, tokenAddress, stealthAddress }) => ({
        id,
        tokenAddress: tokenAddress.toLowerCase(),
        stealthAddress: stealthAddress.toLowerCase(),
      }))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
  });
}

type Scope = {
  chain: number;
  deployment: string;
  url: string;
  router: string;
  account: string;
  tokens: string[];
  positions: { id: string; tokenAddress: string; stealthAddress: string }[];
};

function parseScope(scope: string): Scope {
  if (!scope) throw Error("Missing portfolio scope");
  let parsed: any;
  try {
    parsed = JSON.parse(scope);
  } catch {
    throw Error("Invalid portfolio scope");
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    typeof parsed.chain !== "number" ||
    !Number.isInteger(parsed.chain) ||
    typeof parsed.url !== "string" ||
    !parsed.url ||
    typeof parsed.router !== "string" ||
    typeof parsed.account !== "string" ||
    !Array.isArray(parsed.tokens) ||
    !parsed.tokens.every((t: unknown) => typeof t === "string") ||
    !Array.isArray(parsed.positions) ||
    !parsed.positions.every(
      (p: any) =>
        p &&
        typeof p === "object" &&
        typeof p.id === "string" &&
        typeof p.tokenAddress === "string" &&
        typeof p.stealthAddress === "string",
    )
  )
    throw Error("Invalid portfolio scope");
  return parsed as Scope;
}

function abortIf(signal?: AbortSignal) {
  if (!signal?.aborted) return;
  const error = new Error("Aborted");
  error.name = "AbortError";
  throw error;
}

export type Portfolio = {
  scope: string;
  block: number;
  funds: bigint | null;
  // Wallet token balances are keyed by lower-case token address; one-time
  // balances are keyed by position id. `null` means the read failed.
  balances: Record<string, bigint | null>;
};

export type Reading = "ready" | "partial" | "unavailable";

// Distinguish a verified zero from an unknown value: a failed read is null, a
// zero balance is 0n. A scope with no readable value at all is unavailable.
export function portfolioStatus(portfolio: Portfolio): Reading {
  const values = [portfolio.funds, ...Object.values(portfolio.balances)];
  const unknown = values.filter((value) => value === null).length;
  if (unknown === 0) return "ready";
  return unknown === values.length ? "unavailable" : "partial";
}

// Keep failures distinct from a verified zero, including partial RPC responses.
// Each reader is pinned to the same height for both types of positions.
export async function collectBalances(
  scope: string,
  block: number,
  read: (
    contract: string | null,
    owner: string,
    block: number,
    token?: string,
  ) => Promise<bigint>,
  signal?: AbortSignal,
): Promise<Portfolio> {
  const { account, router, tokens, positions } = parseScope(scope);
  abortIf(signal);
  async function balance(contract: string | null, owner: string, token?: string) {
    abortIf(signal);
    try {
      const value = await read(contract, owner, block, token);
      return typeof value === "bigint" && value >= 0n ? value : null;
    } catch (error) {
      // Cancellation is not an unreadable balance: let the caller drop it.
      if (signal?.aborted) throw error;
      return null;
    }
  }
  const jobs = [
    ...tokens.map((token) => ({
      key: token.toLowerCase(),
      run: () => balance(token, account),
    })),
    ...positions.map((p) => ({
      key: p.id,
      run: () => balance(router, p.stealthAddress, p.tokenAddress),
    })),
  ];
  const balances: Portfolio["balances"] = Object.create(null);
  // Attach a handler immediately so an early abort never leaves an
  // unhandled rejection behind while other jobs unwind.
  let fundsError: unknown;
  const funds = balance(null, account).then(
    (value) => value,
    (error) => {
      fundsError = error;
      return null;
    },
  );
  for (let i = 0; i < jobs.length; i += 24) {
    abortIf(signal);
    await Promise.all(
      jobs.slice(i, i + 24).map(async (job) => {
        balances[job.key] = await job.run();
      }),
    );
  }
  const fundsValue = await funds;
  if (fundsError) throw fundsError;
  abortIf(signal);
  return { scope, block, balances, funds: fundsValue };
}

const TIMEOUT = 10000;

function abortError() {
  const error = new Error("Aborted");
  error.name = "AbortError";
  return error;
}

// ethers' provider destroy() only rejects queued payloads; an HTTP request that
// is already in flight keeps the socket until its own timeout. Each request is
// therefore sent through a cancellable fetch tied to both the abort signal and
// the per-request timeout.
function cancellableRequest(url: string, signal: AbortSignal) {
  const request = new ethers.FetchRequest(url);
  request.timeout = TIMEOUT;
  const active = new Set<AbortController>();
  request.getUrlFunc = async (req: ethers.FetchRequest, cancel?: any) => {
    abortIf(signal);
    cancel?.checkSignal?.();
    const controller = new AbortController();
    const onCancel = () => controller.abort();
    cancel?.addListener?.(onCancel);
    active.add(controller);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, Math.max(1, req.timeout || TIMEOUT));
    try {
      const response = await fetch(req.url, {
        method: req.method,
        headers: req.headers,
        body: (req.body ?? undefined) as BodyInit | undefined,
        signal: controller.signal,
      });
      const body = new Uint8Array(await response.arrayBuffer());
      const headers: Record<string, string> = {};
      response.headers.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
      return {
        statusCode: response.status,
        statusMessage: response.statusText,
        headers,
        body,
      };
    } catch (error) {
      if (signal.aborted) throw abortError();
      if (timedOut) throw Error("RPC request timed out");
      throw error;
    } finally {
      clearTimeout(timer);
      active.delete(controller);
    }
  };
  return {
    request,
    abortAll() {
      for (const controller of active) controller.abort();
      active.clear();
    },
  };
}

export async function loadPortfolio(
  scope: string,
  signal: AbortSignal,
): Promise<Portfolio> {
  const { chain, url } = parseScope(scope);
  abortIf(signal);
  const { request, abortAll } = cancellableRequest(url, signal);
  const rpc = new ethers.JsonRpcProvider(request, chain, {
    cacheTimeout: -1,
    staticNetwork: true,
  });
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    abortAll();
    rpc.destroy();
  };
  const onAbort = () => close();
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    if (BigInt(await rpc.send("eth_chainId", [])) !== BigInt(chain))
      throw Error("Unexpected portfolio chain");
    abortIf(signal);
    const head = await rpc.getBlock("latest");
    if (!head?.hash) throw Error("Missing portfolio head");
    const result = await collectBalances(
      scope,
      head.number,
      (contract, owner, blockTag, token) => {
        abortIf(signal);
        if (!contract) return rpc.getBalance(owner, blockTag);
        if (token) {
          const router = new ethers.Contract(
            contract,
            ["function stealthBalances(address,address) view returns (uint256)"],
            rpc,
          );
          return router.stealthBalances(token, owner, { blockTag });
        }
        const coin = new ethers.Contract(
          contract,
          ["function balanceOf(address) view returns (uint256)"],
          rpc,
        );
        return coin.balanceOf(owner, { blockTag });
      },
      signal,
    );
    abortIf(signal);
    if ((await rpc.getBlock(head.number))?.hash !== head.hash)
      throw Error("Portfolio block replaced");
    return result;
  } finally {
    signal.removeEventListener("abort", onAbort);
    close();
  }
}

export type PortfolioView = {
  scope: string;
  request: number;
  status: "idle" | "loading" | "ready" | "partial" | "unavailable";
  portfolio: Portfolio | null;
  error: string;
};

export function beginPortfolio(scope: string, request: number): PortfolioView {
  return {
    scope,
    request,
    status: scope ? "loading" : "idle",
    portfolio: null,
    error: "",
  };
}

// A settled response only applies to the exact scope and request that started
// it. A late reply from an earlier wallet, chain or reload is dropped.
export function settlePortfolio(
  view: PortfolioView,
  scope: string,
  request: number,
  outcome: { portfolio: Portfolio } | { error: string },
): PortfolioView {
  if (
    view.scope !== scope ||
    view.request !== request ||
    view.status !== "loading"
  )
    return view;
  if ("portfolio" in outcome)
    return {
      scope,
      request,
      status: portfolioStatus(outcome.portfolio),
      portfolio: outcome.portfolio,
      error: "",
    };
  return {
    scope,
    request,
    status: "unavailable",
    portfolio: null,
    error: outcome.error,
  };
}

export type BalanceReading =
  | { state: "loading" }
  | { state: "unknown" }
  | { state: "known"; value: bigint };

const LOADING: BalanceReading = { state: "loading" };
const UNKNOWN: BalanceReading = { state: "unknown" };

function readingFor(view: PortfolioView, key: string | null): BalanceReading {
  if (view.status === "loading") return LOADING;
  if (view.status === "idle" || !view.portfolio) return UNKNOWN;
  const value =
    key === null ? view.portfolio.funds : view.portfolio.balances[key];
  return typeof value === "bigint" ? { state: "known", value } : UNKNOWN;
}

export function fundsReading(view: PortfolioView): BalanceReading {
  return readingFor(view, null);
}

export function tokenReading(
  view: PortfolioView,
  address: string,
): BalanceReading {
  return readingFor(view, address.toLowerCase());
}

export function positionReading(
  view: PortfolioView,
  id: string,
): BalanceReading {
  return readingFor(view, id);
}

export function portfolioErrorText(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  return (message || "Balance request failed").slice(0, 160);
}
