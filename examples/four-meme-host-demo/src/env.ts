export const HOST_ENV = {
  network: {
    chainId: 97,
    registry: (import.meta.env.VITE_REGISTRY ??
      "0x0000000000000000000000000000000000001001") as `0x${string}`,
    pool: (import.meta.env.VITE_POOL ??
      "0x0000000000000000000000000000000000001004") as `0x${string}`,
    presetId: BigInt(import.meta.env.VITE_PRESET_ID ?? "9004001"),
    manifest: {
      uri: import.meta.env.VITE_MANIFEST_URI ?? "/claim-manifest.json",
      sha256: (import.meta.env.VITE_MANIFEST_SHA256 ??
        ("0x" + "00".repeat(32))) as `0x${string}`,
    },
  },
  rpcA: import.meta.env.VITE_RPC_PRIMARY ?? "https://97.rpc.thirdweb.com",
  rpcB: import.meta.env.VITE_RPC_SECONDARY ?? "https://bsc-testnet-rpc.publicnode.com",
  issuer: import.meta.env.VITE_ISSUER_URL ?? "/api/issue",
  relay: import.meta.env.VITE_RELAY_URL ?? "/api/relay",
  token: (import.meta.env.VITE_DEMO_TOKEN ??
    "0x0000000000000000000000000000000000002001") as `0x${string}`,
} as const;
