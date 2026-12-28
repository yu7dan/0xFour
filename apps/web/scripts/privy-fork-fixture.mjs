// Test-only module alias set by spot-browser.mjs. Never imported by the app.
import { createContext, useContext, createElement, useState } from "react";
const C = createContext(null);
export function PrivyProvider({ config, children }) {
  if (config.embeddedWallets.ethereum.createOnLogin !== "all-users" || location.hostname !== "127.0.0.1")
    throw Error("fixture configuration");
  const [authenticated, setAuth] = useState(false);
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
  return createElement(
    C.Provider,
    {
      value: {
        ready: true,
        authenticated,
        user: authenticated ? { id: "test", linkedAccounts: [external, wallet] } : null,
        login: ({ loginMethods }) => {
          window.forkMethod = loginMethods[0];
          setAuth(true);
        },
        logout: () => setAuth(false),
        wallets: authenticated ? [external, wallet] : [],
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
export const useCreateWallet = () => ({}),
  useExportWallet = () => ({});
