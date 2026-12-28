import { useLayoutEffect, useRef, useState } from "react";
import { useTradingAccount } from "./TradingAccount.js";
import { Icon } from "./UI.js";

type Props = {
  close: () => void;
  email?: () => void;
  loadingEmail: boolean;
};

export function LoginDialog({ close, email, loadingEmail }: Props) {
  const { connect, pending, message } = useTradingAccount();
  const modal = useRef<HTMLDialogElement>(null);
  const [attempted, setAttempted] = useState(false);
  const attempt = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    const dialog = modal.current!;
    dialog.showModal();
    return () => {
      attempt.current?.abort();
      dialog.close();
    };
  }, []);
  function openWallet() {
    if (pending || loadingEmail) return;
    setAttempted(true);
    attempt.current = new AbortController();
    void connect(attempt.current.signal);
  }
  return (
    <dialog
      ref={modal}
      className="cat-login"
      aria-labelledby="cat-login-title"
      onCancel={close}
      onClick={(e) => {
        if (e.target !== e.currentTarget) return;
        const { left, right, top, bottom } = e.currentTarget.getBoundingClientRect();
        if (e.clientX < left || e.clientX > right || e.clientY < top || e.clientY > bottom) close();
      }}
    >
      <div className="cat-line">
        <img src="/orbit-cat.svg" width={44} height={44} alt="" />
        <button aria-label="关闭" onClick={close}>
          <Icon name="x" size={19} />
        </button>
      </div>
      <h2 id="cat-login-title">登录 0xcat</h2>
      {email && (
        <button className="cat-login-method" disabled={pending || loadingEmail} onClick={email}>
          <Icon name="mail-open" size={21} />
          <span>
            <b>{loadingEmail ? "正在打开邮箱登录…" : "邮箱登录"}</b>
            <small>首次登录自动创建钱包</small>
          </span>
          <Icon name="chevron-right" />
        </button>
      )}
      <button className="cat-login-method" onClick={openWallet} disabled={pending || loadingEmail}>
        <Icon name="wallet" size={21} />
        <span>
          <b>{pending ? "等待钱包确认…" : "连接钱包"}</b>
          <small>使用已有的 BSC 浏览器钱包</small>
        </span>
        <Icon name="chevron-right" />
      </button>
      {attempted && !loadingEmail && message && <p role="alert">{message}</p>}
      <small>登录不会发起交易。每笔交易都需要你确认。</small>
    </dialog>
  );
}
