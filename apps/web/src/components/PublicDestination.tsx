import { useEffect, useRef, useState } from "react";
import { isAddress, zeroAddress, type Address, type EIP1193Provider } from "viem";
import { OrderError } from "../lib/orders.ts";
import { externalAccounts, publicDestination, type AccountWalletInfo, type ExternalAccounts } from "../lib/privacyGuard.ts";

function injected() {
  return (window as Window & { ethereum?: EIP1193Provider }).ethereum;
}

async function readExternal(previous?: ExternalAccounts) {
  try {
    return externalAccounts(await injected()?.request({ method: "eth_accounts" }), previous);
  } catch {
    return externalAccounts(undefined, previous);
  }
}

export function usePublicDestination(
  sender: Address | undefined,
  kind: Address | "tax",
  recipient: string,
  wallets: readonly AccountWalletInfo[],
) {
  const [external, setExternal] = useState<ExternalAccounts>();
  const [consent, accept] = useState("");
  const generation = useRef(0);
  const valid = isAddress(recipient.trim());
  const destination = publicDestination(sender ?? zeroAddress, kind, recipient, wallets, external);
  const { key, blocked, requiresConsent } = destination;
  const allowed = !blocked && (!requiresConsent || consent === key);
  const current = useRef(key);
  current.current = allowed ? key : "";
  useEffect(() => { accept(""); }, [key]);
  useEffect(() => {
    if (!valid) return;
    const provider = injected();
    const seq = ++generation.current;
    void readExternal(external).then((next) => {
      if (seq === generation.current) setExternal(next);
    });
    function changed(accounts: unknown) {
      generation.current++;
      setExternal((last) => externalAccounts(accounts, last));
      accept("");
    }
    provider?.on?.("accountsChanged", changed);
    return () => {
      generation.current++;
      provider?.removeListener?.("accountsChanged", changed);
    };
  }, [valid, sender]);

  async function recheck() {
    if (!recipient) return;
    if (!allowed || !sender || !valid) throw new OrderError("请先核对收款地址及公开关联风险。");
    const seq = generation.current;
    const next = await readExternal(external);
    const fresh = publicDestination(sender, kind, recipient, wallets, next);
    if (seq !== generation.current || current.current !== key || fresh.key !== key) {
      if (seq === generation.current) setExternal(next);
      accept("");
      throw new OrderError("钱包或关联风险已变化，请重新核对收款地址。");
    }
  }
  const notice = valid && !blocked && (
    <div className="cat-destination">
      {!external?.available || !external.addresses.length ? (
        <small>未读到已连接的浏览器钱包，无法排查外部地址关联。请自行核对。</small>
      ) : <small>仅检查本账户内置钱包和浏览器当前授权的地址。</small>}
      {requiresConsent && sender && (
        <label>
          <input type="checkbox" checked={consent === key} onChange={(e) => accept(e.target.checked ? key : "")} />
          我接受本次操作会公开关联这些地址
        </label>
      )}
    </div>
  );
  return { ...destination, allowed, recheck, notice };
}
