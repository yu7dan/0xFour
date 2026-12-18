import { ethers } from "ethers";
export function walletRejected(err: any): boolean {
  return [err?.code, err?.error?.code, err?.info?.error?.code].some(
    (code) => code === "ACTION_REJECTED" || Number(code) === 4001,
  );
}
export async function checkedAccount(
  provider: ethers.Eip1193Provider,
  chainId: number,
  account: string,
  zh = false,
) {
  if (chainId !== 31337 && chainId !== 97)
    throw Error("Unsupported market network");
  const network = async () =>
    BigInt(await provider.request({ method: "eth_chainId" }));
  if ((await network()) !== BigInt(chainId)) {
    try {
      await provider.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: ethers.toQuantity(chainId) }],
      });
    } catch (e: any) {
      if (Number(e?.code) === 4902)
        throw Error(
          zh
            ? "钱包中尚未配置此网络，请先核对网络与 RPC。"
            : "Network unavailable in this wallet. Verify the network and RPC first.",
        );
      throw e;
    }
  }
  const accounts = await provider.request({ method: "eth_accounts" });
  if (
    !accounts?.length ||
    ethers.getAddress(accounts[0]) !== ethers.getAddress(account)
  )
    throw Error(
      zh
        ? "钱包账户已变更，请重新核对。"
        : "Wallet account changed. Review again.",
    );
  if ((await network()) !== BigInt(chainId))
    throw Error(zh ? "钱包网络不匹配。" : "Network mismatch.");
  return ethers.getAddress(account);
}

// Called only by the explicit "Add BSC Testnet" action. Always recheck the account.
export async function addTestnet(
  provider: ethers.Eip1193Provider,
  account: string,
  zh = false,
) {
  await provider.request({
    method: "wallet_addEthereumChain",
    params: [
      {
        chainId: "0x61",
        chainName: "BSC Testnet",
        nativeCurrency: { name: "Test BNB", symbol: "tBNB", decimals: 18 },
        rpcUrls: ["https://data-seed-prebsc-1-s1.bnbchain.org:8545"],
        blockExplorerUrls: ["https://testnet.bscscan.com/"],
      },
    ],
  });
  return checkedAccount(provider, 97, account, zh);
}
