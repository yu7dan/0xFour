import { useLayoutEffect, useRef } from "react";
import { Icon } from "./UI.js";

type Props = {
  close: () => void;
  start?: (method: "email" | "wallet") => void;
  loading: boolean;
};

export function LoginDialog({ close, start, loading }: Props) {
  const modal = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = modal.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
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
        <img className="cat-login-mark" src="/brand/cat-logo.png" width={44} height={44} alt="" />
        <button aria-label="关闭" onClick={close}>
          <Icon name="x" size={19} />
        </button>
      </div>
      <h2 id="cat-login-title">登录 0xcat</h2>
      {start ? (
        <>
          <button className="cat-login-method" disabled={loading} onClick={() => start("email")}>
            <Icon name="mail-open" size={21} />
            <span>
              <b>邮箱登录</b>
              <small>使用邮箱验证码登录</small>
            </span>
            <Icon name="chevron-right" />
          </button>
          <button className="cat-login-method" disabled={loading} onClick={() => start("wallet")}>
            <Icon name="wallet" size={21} />
            <span>
              <b>钱包登录</b>
              <small>使用外部钱包验证身份</small>
            </span>
            <Icon name="chevron-right" />
          </button>
          <small role="status">
            {loading ? "正在打开登录…" : "首次登录会创建内置钱包。买卖只使用内置钱包里的资产。"}
          </small>
        </>
      ) : (
        <p role="alert">登录服务尚未配置，暂时只能浏览市场。</p>
      )}
    </dialog>
  );
}
