import { useEffect, useRef, useState } from "react";
import { ethers } from "ethers";
import { localSigner, friendlyError, type HealthInfo } from "./api";
import {
  addLocalFork,
  addTestnet,
  checkedAccount,
  connectAccount,
  guardedWallet,
  networkNumber,
  selectedAccount,
} from "./wallet";

type Injected = ethers.Eip1193Provider & {
  on?: (name: string, handler: (value: unknown) => void) => void;
  removeListener?: (name: string, handler: (value: unknown) => void) => void;
};
interface Session {
  provider?: Injected;
  account: string;
  network: number;
}
export function useWallet(
  health: HealthInfo | null,
  offline: boolean,
  zh: boolean,
  lock: () => void,
  notify: (msg: string, tone?: "ok" | "err") => void,
) {
  const [session, setSession] = useState<Session | null>(null);
  const current = useRef<Session | null>(null);
  const [epoch, setEpoch] = useState(0);
  const [walletMenuOpen, setOpen] = useState(false);
  const [walletError, setError] = useState("");
  const [pendingWallet, setPending] = useState(false);
  const pending = useRef<symbol | null>(null);
  const walletAddr = session?.account ?? "";
  const chainId = health?.chainId;
  const wrongNetwork = !!session && !!chainId && session.network !== chainId;
  const stale = () =>
    Error(
      zh
        ? "钱包状态已改变，请重新核对账户和网络。"
        : "Wallet changed. Review the account and network.",
    );
  function setWalletMenuOpen(open: boolean) {
    if (!open) {
      pending.current = null;
      setPending(false);
    }
    setError("");
    setOpen(open);
  }
  function replace(next: Session | null) {
    current.current = next;
    setSession(next);
    setWalletMenuOpen(false);
  }
  function invalidate(next: Session | null) {
    lock();
    setEpoch((n) => n + 1);
    replace(next);
  }
  function disconnect() {
    invalidate(null);
  }
  async function connect(provider?: Injected) {
    if (
      current.current ||
      pending.current ||
      (!provider && health?.chainId !== 31337)
    )
      return;
    const ticket = Symbol();
    pending.current = ticket;
    const active = () => pending.current === ticket;
    setPending(true);
    setError("");
    try {
      const choice = provider
        ? await connectAccount(provider, active, zh)
        : { account: (await localSigner(health!)).address, network: 31337 };
      if (active()) replace({ ...choice, provider });
    } catch (e) {
      if (active()) setError(friendlyError(e, zh));
    } finally {
      if (active()) {
        pending.current = null;
        setPending(false);
      }
    }
  }
  useEffect(
    () => () => {
      pending.current = null;
      current.current = null;
    },
    [],
  );
  useEffect(() => {
    const p = session?.provider;
    if (!session || !p) return;
    let listening = true;
    const active = () => listening && current.current === session;
    const changed = (accounts: unknown) => {
      if (!active()) return;
      const account = selectedAccount(accounts);
      if (!account) return disconnect();
      if (account === session.account) return;
      invalidate({ ...session, account });
      notify(
        zh
          ? "已切换钱包，请核对新账户的订单。"
          : "Wallet changed. Review orders for the new account.",
      );
    };
    const chainChanged = (chain: unknown) => {
      if (!active()) return;
      let network: number;
      try {
        network = networkNumber(chain);
      } catch {
        return disconnect();
      }
      if (network !== session.network) invalidate({ ...session, network });
    };
    const gone = () => {
      if (active()) disconnect();
    };
    p.on?.("accountsChanged", changed);
    p.on?.("chainChanged", chainChanged);
    p.on?.("disconnect", gone);
    let read = 0;
    async function sync() {
      if (document.hidden || !active()) return;
      const id = ++read;
      try {
        const [accounts, chain] = await Promise.all([
          p!.request({ method: "eth_accounts" }),
          p!.request({ method: "eth_chainId" }),
        ]);
        if (!active() || id !== read) return;
        changed(accounts);
        chainChanged(chain); // A replaced session always starts its own sync.
      } catch {
        if (active() && id === read) {
          disconnect();
          notify(
            zh
              ? "钱包连接已中断，请重新连接。"
              : "Wallet unavailable. Reconnect to continue.",
            "err",
          );
        }
      }
    }
    document.addEventListener("visibilitychange", sync);
    sync();
    return () => {
      listening = false;
      document.removeEventListener("visibilitychange", sync);
      p.removeListener?.("accountsChanged", changed);
      p.removeListener?.("chainChanged", chainChanged);
      p.removeListener?.("disconnect", gone);
    };
  }, [session, lock, zh]);
  async function switchMarket(add = false) {
    const p = session?.provider;
    if (!p || !chainId || current.current !== session) return;
    try {
      if (add && chainId === 97) await addTestnet(p, walletAddr, zh);
      else if (add && chainId === 31337 && health?.rpcUrl)
        await addLocalFork(p, health.rpcUrl, walletAddr, zh);
      else await checkedAccount(p, chainId, walletAddr, zh);
      if (current.current === session && session.network !== chainId)
        invalidate({ ...session, network: chainId });
    } catch (e) {
      if (current.current === session) notify(friendlyError(e, zh), "err");
    }
  }
  async function getSigner() {
    const active = () => current.current === session;
    if (!session || !health || offline || !active()) throw stale();
    if (wrongNetwork)
      throw Error(
        zh
          ? "请先切换网络，再重新核对交易。"
          : "Switch networks first, then review the transaction.",
      );
    const signer = session.provider
      ? await new ethers.BrowserProvider(
          guardedWallet(
            session.provider,
            health.chainId,
            walletAddr,
            active,
            zh,
          ),
          health.chainId,
          { cacheTimeout: -1 },
        ).getSigner(walletAddr)
      : await localSigner(health);
    if (!active() || signer.address !== walletAddr) throw stale();
    return signer;
  }
  return {
    walletAddr,
    wrongNetwork,
    connect,
    disconnect,
    walletMenuOpen,
    setWalletMenuOpen,
    walletError,
    pendingWallet,
    getSigner,
    switchMarket,
    walletEpoch: epoch,
    active: () => current.current === session,
  };
}
