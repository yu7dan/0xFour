import { reviewMode } from "../lib/review.js";
import { useEffect, useState, useRef } from "react";
import {
  PrivyProvider,
  usePrivy,
  useWallets,
  useCreateWallet,
  useExportWallet,
  useSendTransaction,
} from "@privy-io/react-auth";
import { bsc } from "viem/chains";
import { primaryIndex, readPrefs, setHidden, type Prefs } from "../lib/identities.js";
import { getAddress, type Address, type EIP1193Provider } from "viem";
import { checkAccount, reader, type Session } from "../lib/orders.ts";
import { displayBNB } from "../lib/portfolio.ts";
import { useTradingAccount } from "./TradingAccount.js";
import { Icon } from "./UI.js";

function WalletList({ userId }: { userId: string }) {
  const { user, logout } = usePrivy();
  const { wallets: connected, ready } = useWallets();
  const { session, choose, signing, setAccountWallets, registerWalletSwitcher, registerCreatorWallets, pushToast,
    walletBalances: bnbByAddr, setWalletBalances, activities } = useTradingAccount();
  const { sendTransaction } = useSendTransaction();
  const { createWallet } = useCreateWallet();
  const { exportWallet } = useExportWallet();
  const key = "0xcat.display." + userId;
  const [prefs, set] = useState(() => {
    try {
      return readPrefs(localStorage.getItem(key));
    } catch {
      return readPrefs(null);
    }
  });
  const [working, lock] = useState(false);
  const busy = working || signing;
  const [edit, editing] = useState<number>();
  const [name, rename] = useState("");
  const [exporting, askExport] = useState<number>();
  const auto = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => () => setAccountWallets([]), [setAccountWallets]);
  const [showHidden, reveal] = useState(false);
  const [error, warn] = useState("");
  const wallets =
    user?.linkedAccounts
      .flatMap((w) =>
        w.type === "wallet" &&
        w.chainType === "ethereum" &&
        (w.walletClientType === "privy" || w.walletClientType === "privy-v2") &&
        !w.imported &&
        w.walletIndex != null
          ? [{ address: w.address, index: w.walletIndex }]
          : [],
      )
      .sort((a, b) => a.index - b.index) ?? [];
  const walletsKey = wallets.map((w) => `${w.index}:${w.address}`).join(",");
  useEffect(() => {
    setAccountWallets?.(
      wallets.map(({ index, address }) => ({
        index,
        address: getAddress(address),
        alias: prefs.aliases[index] || "钱包 " + (index + 1),
        hidden: prefs.hidden.includes(index),
      })),
    );
  }, [walletsKey, prefs, setAccountWallets]);
  useEffect(() => {
    if (!session || signing || wallets.length < 2) return;
    let alive = true;
    const client = reader(session);
    const others = wallets.filter((w) => !prefs.hidden.includes(w.index));
    const timer = window.setTimeout(async () => {
      const balances: Record<string, bigint> = {};
      await Promise.all(others.map(async ({ address }) => {
        const bal = await client.getBalance({ address: getAddress(address) }).catch(() => undefined);
        if (bal !== undefined) balances[address.toLowerCase()] = bal;
      }));
      if (alive) setWalletBalances(balances);
    }, 500);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [session, signing, walletsKey, prefs.hidden, activities, setWalletBalances]);
  const active = primaryIndex(
    wallets.map((w) => w.index),
    prefs,
  );
  const currentAddress = wallets.find((w) => w.index === active)?.address;
  const selected = connected.find(
    (w) =>
      (w.walletClientType === "privy" || w.walletClientType === "privy-v2") &&
      w.address.toLowerCase() === currentAddress?.toLowerCase(),
  );
  async function getSession(wallet: (typeof connected)[number], switchNetwork = true): Promise<Session> {
    if (wallet.walletClientType !== "privy" && wallet.walletClientType !== "privy-v2") throw Error();
    if (switchNetwork) await wallet.switchChain(56);
    const provider = (await wallet.getEthereumProvider()) as EIP1193Provider;
    const account = getAddress(wallet.address);
    const next: Session = {
      account,
      provider,
      kind: "embedded",
      sendTrade: async (tx) =>
        (
          await sendTransaction(
            { ...tx, chainId: bsc.id },
            { address: account, uiOptions: { showWalletUIs: false } },
          )
        ).hash,
    };
    await checkAccount(next);
    return next;
  }
  const creatorActions = useRef<Parameters<typeof registerCreatorWallets>[0]>(undefined);
  creatorActions.current = {
    async create() {
      if (reviewMode || busy || !ready) throw Error();
      lock(true);
      try {
        const created = await (wallets.length ? createWallet({ createAdditional: true }) : createWallet());
        if (!mounted.current) throw Error();
        return getAddress(created.address);
      } finally {
        lock(false);
      }
    },
    async connect(address) {
      const linked = wallets.find((w) => getAddress(w.address) === address);
      const wallet = connected.find((w) => getAddress(w.address) === address &&
        (w.walletClientType === "privy" || w.walletClientType === "privy-v2"));
      if (busy || !ready || !linked || prefs.hidden.includes(linked.index) || !wallet) throw Error();
      // Restoring a pinned creator may read account and chain, never switch networks or request a signature.
      const next = await getSession(wallet, false);
      if (!mounted.current || next.account !== address) throw Error();
      return next;
    },
  };
  useEffect(() => {
    if (!ready || reviewMode) return;
    registerCreatorWallets({
      create: () => creatorActions.current!.create(),
      connect: (address) => creatorActions.current!.connect(address),
    });
    return () => registerCreatorWallets(undefined);
  }, [ready, registerCreatorWallets]);
  useEffect(() => {
    if (session) {
      auto.current = true;
      return;
    }
    if (auto.current || busy || !ready || !selected) return;
    let alive = true;
    async function connectOnce() {
      try {
        return await getSession(selected!);
      } catch {
        // Freshly created Privy embedded wallets can briefly race right after OTP login.
        await new Promise((resolve) => setTimeout(resolve, 900));
        if (!alive) return null;
        return await getSession(selected!);
      }
    }
    connectOnce()
      .then((next) => {
        if (alive && next) {
          auto.current = true;
          choose(next);
        }
      })
      .catch(() => {
        if (alive) {
          auto.current = true;
          warn("钱包尚未就绪，请点击「用于交易」重试。");
        }
      });
    return () => {
      alive = false;
    };
  }, [session, ready, selected, busy, choose]);
  useEffect(() => {
    if (
      ready &&
      session?.kind === "embedded" &&
      !wallets.some(
        (w) => !prefs.hidden.includes(w.index) && w.address.toLowerCase() === session.account.toLowerCase(),
      )
    )
      choose(null);
  }, [ready, session, wallets, prefs, choose]);
  function save(next: Prefs) {
    set(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      warn("当前偏好仅在本页有效。");
    }
  }
  async function run(fn: () => Promise<unknown>) {
    if (busy) return;
    lock(true);
    warn("");
    try {
      await fn();
    } catch {
      warn("操作已取消或暂时不可用。请核对钱包列表后重试。");
    } finally {
      lock(false);
    }
  }
  const switchWalletRef = useRef<(index: number) => Promise<void>>(async () => {});
  switchWalletRef.current = async (targetIndex: number) => {
    if (busy || !ready) return;
    const item = wallets.find((w) => w.index === targetIndex);
    if (!item || prefs.hidden.includes(targetIndex)) return;
    if (session?.account.toLowerCase() === item.address.toLowerCase()) return;
    await run(async () => {
      const wallet = connected.find(
        (w) =>
          w.address.toLowerCase() === item.address.toLowerCase() &&
          (w.walletClientType === "privy" || w.walletClientType === "privy-v2"),
      );
      if (!wallet) throw Error();
      const next = await getSession(wallet);
      if (!mounted.current) return;
      save({ ...prefs, primary: targetIndex });
      choose(next);
      const alias = prefs.aliases[targetIndex] || "钱包 " + (targetIndex + 1);
      pushToast?.(`已切换至「${alias}」`, "good");
    });
  };
  useEffect(() => {
    registerWalletSwitcher?.((index) => switchWalletRef.current(index));
    return () => registerWalletSwitcher?.(undefined);
  }, [registerWalletSwitcher]);
  return (
    <>
      <div className="cat-line cat-member-actions">
        <button
          className="cat-cta"
          disabled={busy}
          onClick={() =>
            run(() => (wallets.length ? createWallet({ createAdditional: true }) : createWallet()))
          }
        >
          <Icon name="plus" />
          创建钱包
        </button>
        <button
          disabled={busy}
          onClick={() =>
            run(async () => {
              if (session?.kind === "embedded") choose(null);
              await logout();
            })
          }
        >
          退出登录
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {!session && wallets.length > 0 && ready && !busy && auto.current && (
        <p role="status">
          {active === undefined
            ? "钱包已全部隐藏。展开下方列表，恢复显示后再选择钱包。"
            : "当前未选中钱包。请点击「用于交易」选择，本次不会自动切换。"}
        </p>
      )}
      {wallets.map(({ index, address }) => {
        const hidden = prefs.hidden.includes(index);
        if (hidden && !showHidden) return null;
        const alias = prefs.aliases[index] || "钱包 " + (index + 1);
        const current = session?.account.toLowerCase() === address.toLowerCase();
        const bal = bnbByAddr[address.toLowerCase()];
        return (
          <section key={address} className={current ? "cat-wallet-card cat-current-wallet" : "cat-wallet-card"}>
            <div className="cat-line">
              <bdi>{alias}</bdi>
              <span className="cat-wallet-meta">
                {current && <span className="cat-good">当前钱包</span>}
                {active === index ? (
                  <small>登录首选</small>
                ) : hidden ? (
                  <small>已隐藏</small>
                ) : null}
              </span>
            </div>
            <div className="cat-line">
              <code>{address.slice(0, 7)}…{address.slice(-5)}</code>
              {bal !== undefined && <small className="cat-wallet-bal">{displayBNB(bal)} BNB</small>}
            </div>
            <div className="cat-line cat-wallet-tools">
              {!hidden && !current && (
                <button
                  disabled={busy || !ready}
                  onClick={() => void switchWalletRef.current(index)}
                >
                  用于交易
                </button>
              )}
              <button disabled={busy} onClick={() => run(async () => {
                await navigator.clipboard.writeText(address);
                pushToast?.("已复制钱包地址", "good");
              })}>复制地址</button>
            </div>
            <details onToggle={(event) => {
              if (!event.currentTarget.open) {
                if (edit === index) editing(undefined);
                if (exporting === index) askExport(undefined);
              }
            }}>
              <summary>钱包详情</summary>
              <code>{address}</code>
              <div className="cat-actions">
              {!hidden && index !== active && (
                <button disabled={busy} onClick={() => save({ ...prefs, primary: index })}>
                  设为首选
                </button>
              )}
              <button
                disabled={busy}
                onClick={() => {
                  askExport(undefined);
                  editing(index);
                  rename(alias);
                }}
              >
                重命名
              </button>
              <button
                disabled={busy}
                onClick={() => {
                  editing(undefined);
                  askExport(undefined);
                  save(setHidden(prefs, index, !hidden));
                }}
              >
                {hidden ? "恢复显示" : "隐藏"}
              </button>
              {!reviewMode && (
                <button
                  disabled={busy}
                  onClick={() => {
                    editing(undefined);
                    askExport(index);
                  }}
                >
                  导出私钥
                </button>
              )}
            </div>
            {edit === index && (
              <form
                className="cat-out"
                onSubmit={(e) => {
                  e.preventDefault();
                  save({ ...prefs, aliases: { ...prefs.aliases, [index]: name.trim() } });
                  editing(undefined);
                }}
              >
                <label>
                  本机名称
                  <input
                    autoComplete="off"
                    value={name}
                    onChange={(e) => rename(e.target.value)}
                    maxLength={30}
                    placeholder="不要输入私钥"
                  />
                </label>
                <div className="cat-line">
                  <button type="button" onClick={() => editing(undefined)}>
                    取消
                  </button>
                  <button className="cat-cta" disabled={!name.trim()}>
                    保存
                  </button>
                </div>
              </form>
            )}
            {!reviewMode && exporting === index && (
              <div className="cat-out">
                <strong>仅备份「{alias}」</strong>
                <code>{address}</code>
                <p>
                  请在私密环境中打开
                  Privy，离线保存私钥。拿到私钥的人可转走全部资产。切勿截图、录屏或发给任何人。
                </p>
                <small>
                  如需恢复，请在可信钱包中导入这把私钥，核对完整地址，再选择 BNB Smart
                  Chain。每个钱包都要单独备份。
                </small>
                <div className="cat-line">
                  <button onClick={() => askExport(undefined)}>取消</button>
                  <button
                    className="cat-cta"
                    disabled={busy}
                    onClick={(event) => {
                      event.currentTarget.closest<HTMLDialogElement>("dialog:modal")?.close();
                      askExport(undefined);
                      void run(() => exportWallet({ address }));
                    }}
                  >
                    打开 Privy 导出
                  </button>
                </div>
              </div>
            )}
            </details>
          </section>
        );
      })}
      {prefs.hidden.length > 0 && (
        <button onClick={() => reveal(!showHidden)}>{showHidden ? "收起" : "查看"}已隐藏钱包</button>
      )}
      <p>
        名称、选择和隐藏状态仅保存在本浏览器。隐藏不会删除钱包、余额或链上记录。
        {reviewMode ? "预览期间关闭私钥导出。" : "请逐个导出备份。"}
      </p>
    </>
  );
}

type LoginRequest = { requested: "email" | "wallet" | null; onHandled: () => void };
function Account({ requested, onHandled }: LoginRequest) {
  const { ready, authenticated, user, login } = usePrivy();
  const { session, choose, setMember } = useTradingAccount();
  const started = useRef(false);
  useEffect(() => {
    if (!ready) return;
    const loggedIn = authenticated && !!user;
    setMember(loggedIn);
    try {
      if (loggedIn) localStorage.setItem("0xcat.accountSession", "1");
      else localStorage.removeItem("0xcat.accountSession");
    } catch {
      /* the session hint is optional */
    }
    if (!loggedIn && session?.kind === "embedded") choose(null);
  }, [ready, authenticated, user, session, choose, setMember]);
  useEffect(() => {
    if (!requested) {
      started.current = false;
      return;
    }
    if (!ready || started.current) return;
    started.current = true;
    onHandled();
    if (!authenticated && !session) login({ loginMethods: [requested] });
  }, [requested, ready, authenticated, login, onHandled, session]);
  if (!ready || !authenticated || !user) return null;
  return <WalletList userId={user.id} key={user.id} />;
}
export default function Wallets({ appId, ...request }: { appId: string } & LoginRequest) {
  return (
    <div className="cat-account-list">
      <h2>
        <Icon name="mail-open" /> 账户钱包
      </h2>
      <p>同一账户可管理多个 BSC 钱包。Privy 可能知道这些地址之间的关联。</p>
      <PrivyProvider
        appId={appId}
        config={{
          loginMethods: ["email", "wallet"],
          defaultChain: bsc,
          supportedChains: [bsc],
          appearance: { theme: "dark", accentColor: "#D4FF4E" },
          embeddedWallets: { ethereum: { createOnLogin: "all-users" } },
        }}
      >
        <Account {...request} />
      </PrivyProvider>
    </div>
  );
}
