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
        rpcUrls: ["https://bsc-testnet-dataseed.bnbchain.org"],
        blockExplorerUrls: ["https://testnet.bscscan.com/"],
      },
    ],
  });
  return checkedAccount(provider, 97, account, zh);
}

// Called only by the explicit "Add local test network" action. A browser
// wallet does not know chain 31337 until the user adds it; the RPC is the
// same loopback endpoint the page itself reads. Always recheck the account.
export async function addLocalFork(
  provider: ethers.Eip1193Provider,
  rpcUrl: string,
  account: string,
  zh = false,
) {
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(rpcUrl))
    throw Error(zh ? "本地分叉地址无效。" : "Invalid local fork address.");
  await provider.request({
    method: "wallet_addEthereumChain",
    params: [
      {
        chainId: "0x7a69",
        chainName: "0xFour local fork",
        nativeCurrency: { name: "Test BNB", symbol: "tBNB", decimals: 18 },
        rpcUrls: [rpcUrl],
      },
    ],
  });
  return checkedAccount(provider, 31337, account, zh);
}

export function networkNumber(chain: unknown) {
  if (
    typeof chain !== "string" ||
    !/^0x[0-9a-f]+$/i.test(chain) ||
    !Number.isSafeInteger(Number(chain)) ||
    Number(chain) <= 0
  )
    throw Error("Invalid wallet network");
  return Number(chain);
}
export function selectedAccount(accounts: unknown) {
  return Array.isArray(accounts) &&
    typeof accounts[0] === "string" &&
    ethers.isAddress(accounts[0]) &&
    ethers.getAddress(accounts[0]) !== ethers.ZeroAddress
    ? ethers.getAddress(accounts[0])
    : "";
}

function staleWallet(zh: boolean) {
  return Error(
    zh
      ? "钱包状态已改变，请重新核对账户和网络。"
      : "Wallet changed. Review your account and network again.",
  );
}

export async function connectAccount(
  provider: ethers.Eip1193Provider,
  active: () => boolean,
  zh = false,
) {
  const account = selectedAccount(
    await provider.request({ method: "eth_requestAccounts" }),
  );
  if (!active() || !account) throw staleWallet(zh);
  const network = networkNumber(
    await provider.request({ method: "eth_chainId" }),
  );
  const current = selectedAccount(
    await provider.request({ method: "eth_accounts" }),
  );
  if (!active() || current !== account) throw staleWallet(zh);
  return { account, network };
}

// Bind every signature to the session which displayed the review. A chain
// switch or reconnect can happen between approval and a second transaction.
// Never ask for permission again as a side-effect of ethers.getSigner().
export function guardedWallet(
  provider: ethers.Eip1193Provider,
  chainId: number,
  account: string,
  active: () => boolean,
  zh = false,
): ethers.Eip1193Provider {
  if (![31337, 97].includes(chainId)) throw Error("Unsupported market network");
  const expected = ethers.getAddress(account);
  const check = () => {
    if (!active()) throw staleWallet(zh);
  };
  const verify = async () => {
    check();
    const selected = selectedAccount(
      await provider.request({ method: "eth_accounts" }),
    );
    check();
    if (selected !== expected) throw staleWallet(zh);
    const network = networkNumber(
      await provider.request({ method: "eth_chainId" }),
    );
    check();
    if (network !== chainId) throw staleWallet(zh);
  };
  return {
    async request({ method, params }) {
      if (method === "eth_requestAccounts" || method.startsWith("wallet_"))
        throw staleWallet(zh);
      const transaction =
        method === "eth_sendTransaction" || method === "eth_signTransaction";
      const signature =
        method === "personal_sign" ||
        method === "eth_sign" ||
        method.startsWith("eth_signTypedData");
      if (!transaction && !signature)
        return provider.request({ method, params });
      const args = Array.isArray(params) ? params : [];
      const tx = transaction ? args[0] : undefined;
      const owner = transaction
        ? tx?.from
        : method === "personal_sign"
          ? args[1]
          : args[0];
      if (
        !owner ||
        ethers.getAddress(owner) !== expected ||
        (tx?.chainId != null && BigInt(tx.chainId) !== BigInt(chainId))
      )
        throw staleWallet(zh);
      await verify();
      check();
      // A returned transaction hash is always preserved for reconciliation,
      // even when the wallet changes during the approval dialog.
      const value = await provider.request({ method, params });
      if (method !== "eth_sendTransaction") await verify();
      return value;
    },
  };
}
