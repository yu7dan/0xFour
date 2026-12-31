// Test-only module alias set by spot-browser.mjs. Never imported by the app.
import { createContext, useContext, createElement, useState } from "react";
const C = createContext(null);
export function PrivyProvider({ config, children }) {
  if (config.embeddedWallets.ethereum.createOnLogin !== "all-users" || location.hostname !== "127.0.0.1")
    throw Error("fixture configuration");
  const [authenticated, setAuth] = useState(false);
  const [extra, add] = useState(false);
  const addr = window.forkAccount;
  const wallet = {
    walletClientType: "privy",
    chainType: "ethereum",
    type: "wallet",
    address: addr,
    walletIndex: 0,
    switchChain: async (id) => {
      if (id !== 56) throw Error("wrong chain");
    },
    getEthereumProvider: async () => window.forkProvider,
  };
  const external = {
    ...wallet,
    address: "0x0000000000000000000000000000000000000001",
    walletClientType: "metamask",
    getEthereumProvider: async () => {
      throw Error("external provider used");
    },
  };
  const second = "0x0000000000000000000000000000000000000002";
  const wallets = [external, wallet];
  if (extra)
    wallets.push({
      ...wallet,
      address: second,
      walletIndex: 1,
      getEthereumProvider: async () => ({
        ...window.forkProvider,
        request: (request) => {
          if (request.method === "eth_accounts") return Promise.resolve([second]);
          if (request.method === "eth_sendTransaction") throw Error("fixture secondary wallet is read-only");
          return window.forkRpc(request);
        },
      }),
    });
  if (window.forkManyWallets) {
    for (let i = wallets.length - 1; i < 20; i++) {
      const address = "0x" + (i + 1000).toString(16).padStart(40, "0");
      wallets.push({ ...wallet, address, walletIndex: i, getEthereumProvider: async () => ({
        ...window.forkProvider,
        request: async (request) => {
          if (request.method === "eth_accounts") return [address];
          if (request.method === "eth_sendTransaction") throw Error("fixture additional wallet is read-only");
          return window.forkRpc(request);
        },
      }) });
    }
  }
  return createElement(
    C.Provider,
    {
      value: {
        ready: true,
        authenticated,
        user: authenticated ? { id: "test", linkedAccounts: wallets } : null,
        login: ({ loginMethods }) => {
          window.forkMethod = loginMethods[0];
          setAuth(true);
        },
        logout: () => setAuth(false),
        exportWallet: async ({ address }) => {
          // Record only the requested test address. There are no keys in this fixture.
          window.forkExports = [...(window.forkExports ?? []), address];
        },
        wallets: authenticated ? wallets : [],
        createWallet: async ({ createAdditional }) => {
          if (!createAdditional || extra) throw Error("expected additional wallet");
          add(true);
        },
        sendTransaction: async (tx, options) => {
          if (options.address !== addr || options.uiOptions.showWalletUIs !== false || tx.chainId !== 56)
            throw Error("unexpected trade signer or UI");
          const hash = await window.forkRpc({
            method: "eth_sendTransaction",
            params: [{ ...tx, value: "0x" + tx.value.toString(16), from: addr }],
          });
          return { hash };
        },
      },
    },
    children,
  );
}
export const usePrivy = () => useContext(C);
export const useWallets = usePrivy,
  useSendTransaction = usePrivy;
export const useCreateWallet = usePrivy,
  useExportWallet = usePrivy;
