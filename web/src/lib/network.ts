import type { HealthInfo } from "./api";
import { ethers } from "ethers";

export function verifyMarket(
  health: HealthInfo,
  profile: string,
  core?: string,
  router?: string,
) {
  if (!health?.ok || String(health.presetId) !== "900040001")
    throw Error("Unexpected market");
  if (
    profile === "local" &&
    health.chainId === 31337 &&
    health.rpcUrl === "http://127.0.0.1:8545"
  )
    return;
  if (
    profile !== "testnet" ||
    health.chainId !== 97 ||
    health.network !== "bsc-testnet" ||
    ![
      "https://bsc-testnet-rpc.publicnode.com",
      "https://bsc-testnet-dataseed.bnbchain.org",
      "https://bsc-testnet.publicnode.com",
    ].includes(health.rpcUrl) ||
    !core ||
    !router ||
    ethers.getAddress(core) !== ethers.getAddress(health.addresses.core) ||
    ethers.getAddress(router) !== ethers.getAddress(health.addresses.router) ||
    health.pcsRouter.toLowerCase() !==
      "0xd99d1c33f9fc3444f8101754abc46c52416550d1"
  )
    throw Error("Unexpected testnet deployment");
}

export function explorerLink(chainId: number | undefined, value: string) {
  if (chainId !== 97) return;
  if (/^0x[\da-f]{64}$/i.test(value))
    return "https://testnet.bscscan.com/tx/" + value;
  if (ethers.isAddress(value))
    return "https://testnet.bscscan.com/address/" + value;
}
