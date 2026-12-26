import {
  createPublicClient,
  createWalletClient,
  custom,
  http,
  type Address,
  type Hex,
  type WalletClient,
} from "viem";
import { bscTestnet } from "viem/chains";
import { createClient, DEFAULT_PLANS, SdkClientError, TESTNET_PLANS, type SDK } from "@0xfour/sdk";
import { createTradingClient, type TradingClient } from "@0xfour/sdk/trading";
import { API_BASE, type ServiceHealth } from "./lib/marketApi.js";

/**
 * Maps Relayer HTTP status & structured error strings into exact SDK error codes
 * so deterministic business rejections (409 already_spent, 400 invalidProof/notReady/etc.)
 * NEVER masquerade as `relayUnavailable` or suggest self-paid gas fallback.
 */
export function mapRelayHttpError(status: number, errorCode?: string): SdkClientError {
  const err = String(errorCode ?? "").toLowerCase();
  if (status === 429 || err.includes("rate_limit")) {
    return new SdkClientError("rateLimited", { retryable: true });
  }
  if (
    status === 409 ||
    err.includes("already_spent") ||
    err.includes("alreadyspent") ||
    err.includes("nullifier_recipient_conflict") ||
    err.includes("conflict_other_recipient_won")
  ) {
    return new SdkClientError("alreadySpent", { retryable: false });
  }
  if (err.includes("invalidproof") || err.includes("invalid_proof") || err.includes("non_canonical_signal")) {
    return new SdkClientError("proof", { retryable: false });
  }
  if (err.includes("notready") || err.includes("not_ready") || err.includes("notsettled")) {
    return new SdkClientError("notReady", { retryable: true });
  }
  if (err.includes("unsafe_recipient") || err.includes("invalid_recipient")) {
    return new SdkClientError("unsafeRecipient", { retryable: false });
  }
  if (err.includes("wrong_chain")) {
    return new SdkClientError("wrongChain", { retryable: false });
  }
  if (err === "reverted") {
    return new SdkClientError("reverted", { retryable: false });
  }
  if (status === 400) {
    return new SdkClientError("invalidInput", { retryable: false });
  }
  return new SdkClientError("relayUnavailable", { retryable: true });
}

export interface WebRuntimeConfig {
  chainId: number;
  registry: Address;
  pool: Address;
  pcsV2Router: Address;
  pcsV2Factory: Address;
  wrappedNative: Address;
  presetId: bigint;
  rpcPrimary: string;
  rpcSecondary: string;
  manifestUri: string;
  manifestSha256: Hex;
  issuerUrl: string;
  relayUrls: readonly string[];
  deployBlock: bigint;
}

export function loadWebConfig(health?: ServiceHealth | null): WebRuntimeConfig {
  const e = import.meta.env;
  const primaryRelay = e.VITE_RELAY_URL ?? `${API_BASE}/api/relay`;
  const secondaryRelay = e.VITE_RELAY_BACKUP_URL;
  return {
    chainId: Number(e.VITE_CHAIN_ID ?? health?.chainId ?? "97"),
    registry: (e.VITE_REGISTRY ??
      health?.addresses?.registry ??
      "0xD5a5d8E709785d137FB904046785a80450eB2dE5") as Address,
    pool: (e.VITE_POOL ??
      health?.addresses?.pool ??
      "0xd20ae26A39193cCBD3dB18965Af596D1a72C66b1") as Address,
    pcsV2Router: (e.VITE_PCS_V2_ROUTER ??
      health?.addresses?.pcsRouter ??
      "0xD99D1c33F9fC3444f8101754aBC46c52416550D1") as Address,
    pcsV2Factory: (e.VITE_PCS_V2_FACTORY ??
      health?.addresses?.pcsFactory ??
      "0x6725F303b657a9451d8BA641348b6761A6CC7a17") as Address,
    wrappedNative: (e.VITE_WBNB ??
      health?.addresses?.wrappedNative ??
      "0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd") as Address,
    presetId: BigInt(e.VITE_PRESET_ID ?? health?.presetId ?? "9004001"),
    rpcPrimary: e.VITE_RPC_PRIMARY ?? "https://bsc-testnet-rpc.publicnode.com",
    rpcSecondary: e.VITE_RPC_SECONDARY ?? "https://data-seed-prebsc-1-s1.bnbchain.org:8545",
    manifestUri: e.VITE_MANIFEST_URI ?? "/circuits/claim-manifest.json",
    manifestSha256: (e.VITE_MANIFEST_SHA256 ??
      "0x63fd0a44f9cee32f4bf33d52b1e1f15528fade1dbfa065cdcbefff35d81cd83d") as Hex,
    issuerUrl: e.VITE_ISSUER_URL ?? `${API_BASE}/api/issue`,
    relayUrls: secondaryRelay ? [primaryRelay, secondaryRelay] : [primaryRelay],
    deployBlock: BigInt(e.VITE_DEPLOY_BLOCK ?? health?.deployBlock ?? "150682007"),
  };
}

export function buildWebSdk(cfg: WebRuntimeConfig, wallet?: WalletClient): SDK {
  const rpcA = createPublicClient({ chain: bscTestnet, transport: http(cfg.rpcPrimary) });
  const rpcB = createPublicClient({ chain: bscTestnet, transport: http(cfg.rpcSecondary) });

  return createClient({
    chainId: cfg.chainId,
    registry: cfg.registry,
    pool: cfg.pool,
    presetId: cfg.presetId,
    deployBlock: cfg.deployBlock,
    plans: cfg.chainId === 97 || cfg.chainId === 31337 ? [...DEFAULT_PLANS, ...TESTNET_PLANS] : DEFAULT_PLANS,
    rpc: [rpcA, rpcB],
    wallet,
    manifest: { uri: cfg.manifestUri, sha256: cfg.manifestSha256 },
    worker: () => new Worker(new URL("@0xfour/sdk/worker", import.meta.url), { type: "module" }),
    issue: async (caller, request, initParams) => {
      const res = await fetch(cfg.issuerUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          caller,
          request: { ...request, capWei: request.capWei.toString() },
          initParams,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: `Issuer error ${res.status}` }));
        throw new Error((err as { error?: string }).error || `Issuer error ${res.status}`);
      }
      return res.json();
    },
    relays: cfg.relayUrls.map((url) => async (req, op) => {
      const ZERO_HASH = "0x" + "00".repeat(32);
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: op?.signal,
        body: JSON.stringify({
          ...req,
          signals: req.signals.map((s) => s.toString()),
        }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw mapRelayHttpError(res.status, err.error);
      }
      const data = (await res.json()) as {
        jobId?: string;
        txHash?: `0x${string}`;
        state?: string;
        error?: string;
      };
      // ALWAYS inspect job state BEFORE trusting txHash!
      if (data.state === "failed") {
        throw mapRelayHttpError(500, data.error);
      }
      const isBroadcastState =
        data.state === "broadcast" ||
        data.state === "confirmed" ||
        (res.status === 200 && !data.state);
      if (isBroadcastState && data.txHash && data.txHash !== ZERO_HASH) {
        return data.txHash;
      }
      if (
        (res.status === 202 ||
          data.state === "queued" ||
          data.state === "reserved" ||
          data.state === "retryable" ||
          data.state === "pendingUnknown") &&
        data.jobId
      ) {
        op?.onProgress?.("queued");
        const statusBase = url.replace(/\/+$/, "");
        const deadline = Date.now() + 90_000;
        while (Date.now() < deadline) {
          if (op?.signal?.aborted) throw new SdkClientError("cancelled", { retryable: false });
          await new Promise((r) => setTimeout(r, 1500));
          if (op?.signal?.aborted) throw new SdkClientError("cancelled", { retryable: false });
          const poll = await fetch(`${statusBase}/${data.jobId}`, { signal: op?.signal });
          if (!poll.ok) {
            const pollErr = (await poll.json().catch(() => ({}))) as { error?: string };
            throw mapRelayHttpError(poll.status, pollErr.error);
          }
          const st = (await poll.json()) as { state: string; txHash?: `0x${string}`; error?: string };
          if (st.state === "failed") throw mapRelayHttpError(500, st.error);
          if (
            (st.state === "broadcast" || st.state === "confirmed") &&
            st.txHash &&
            st.txHash !== ZERO_HASH
          ) {
            return st.txHash;
          }
        }
        throw new SdkClientError("relayUnavailable", { retryable: true });
      }
      throw new SdkClientError("relayUnavailable", { retryable: true });
    }),
  });
}

export function buildTradingClient(cfg: WebRuntimeConfig, wallet?: WalletClient): TradingClient {
  const publicClient = createPublicClient({ chain: bscTestnet, transport: http(cfg.rpcPrimary) });
  return createTradingClient({
    chainId: cfg.chainId,
    registry: cfg.registry,
    pool: cfg.pool,
    pcsV2Router: cfg.pcsV2Router,
    pcsV2Factory: cfg.pcsV2Factory,
    wrappedNative: cfg.wrappedNative,
    publicClient,
    wallet,
  });
}

export interface Eip1193Provider {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
  on?: (event: string, listener: (...args: unknown[]) => void) => void;
  removeListener?: (event: string, listener: (...args: unknown[]) => void) => void;
}

export function getInjectedEthereum(): Eip1193Provider | undefined {
  return (globalThis as unknown as { ethereum?: Eip1193Provider }).ethereum;
}

export async function connectBrowserWallet(): Promise<{
  account: Address;
  chainId: number;
  wallet: WalletClient;
}> {
  const eth = getInjectedEthereum();
  if (!eth) throw new Error("no_browser_wallet");
  const accounts = (await eth.request({ method: "eth_requestAccounts" })) as Address[];
  const chainHex = (await eth.request({ method: "eth_chainId" })) as string;
  const account = accounts[0];
  if (!account) throw new Error("no_account");
  const wallet = createWalletClient({
    account,
    chain: bscTestnet,
    transport: custom(eth),
  });
  return { account, chainId: Number.parseInt(chainHex, 16), wallet };
}
