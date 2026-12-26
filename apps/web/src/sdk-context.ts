import { createPublicClient, createWalletClient, custom, http, type Address, type Hex, type WalletClient } from "viem";
import { bscTestnet } from "viem/chains";
import { createClient, type SDK } from "@0xfour/sdk";

export interface WebRuntimeConfig {
  chainId: number;
  registry: Address;
  pool: Address;
  presetId: bigint;
  rpcPrimary: string;
  rpcSecondary: string;
  manifestUri: string;
  manifestSha256: Hex;
  issuerUrl: string;
  relayUrls: readonly string[];
  deployBlock: bigint;
}

export function loadWebConfig(): WebRuntimeConfig {
  const e = import.meta.env;
  const primaryRelay = e.VITE_RELAY_URL ?? "http://127.0.0.1:8787/api/relay";
  const secondaryRelay = e.VITE_RELAY_BACKUP_URL;
  return {
    chainId: Number(e.VITE_CHAIN_ID ?? "97"),
    registry: (e.VITE_REGISTRY ?? "0x0000000000000000000000000000000000001001") as Address,
    pool: (e.VITE_POOL ?? "0x0000000000000000000000000000000000001004") as Address,
    presetId: BigInt(e.VITE_PRESET_ID ?? "9004001"),
    rpcPrimary: e.VITE_RPC_PRIMARY ?? "https://97.rpc.thirdweb.com",
    rpcSecondary: e.VITE_RPC_SECONDARY ?? "https://bsc-testnet-rpc.publicnode.com",
    manifestUri: e.VITE_MANIFEST_URI ?? "/circuits/claim-manifest.json",
    manifestSha256: (e.VITE_MANIFEST_SHA256 ??
      "0x0000000000000000000000000000000000000000000000000000000000000000") as Hex,
    issuerUrl: e.VITE_ISSUER_URL ?? "http://127.0.0.1:8787/api/issue",
    relayUrls: secondaryRelay ? [primaryRelay, secondaryRelay] : [primaryRelay],
    deployBlock: BigInt(e.VITE_DEPLOY_BLOCK ?? "0"),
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
      if (!res.ok) throw new Error(`Issuer error ${res.status}`);
      return res.json();
    },
    relays: cfg.relayUrls.map((url) => async (req) => {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...req,
          signals: req.signals.map((s) => s.toString()),
        }),
      });
      if (res.status === 429) throw new Error("429 rate limit");
      if (!res.ok) throw new Error(`Relay error ${res.status}`);
      const data = (await res.json()) as { txHash: `0x${string}` };
      return data.txHash;
    }),
  });
}

export async function connectBrowserWallet(): Promise<{
  account: Address;
  chainId: number;
  wallet: WalletClient;
}> {
  const eth = (globalThis as unknown as { ethereum?: { request: (args: { method: string; params?: unknown[] }) => Promise<unknown> } }).ethereum;
  if (!eth) {
    throw new Error("no_browser_wallet");
  }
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
