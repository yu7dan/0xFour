"use client";
import {
  useState,
  useRef,
  useEffect,
  useCallback,
  useSyncExternalStore,
} from "react";
import { createRandomZkPass } from "@/lib/api";
import {
  DeviceVault,
  deviceMode,
  lockKey,
  privateKeys,
} from "@/lib/deviceVault";
import { LockCoordinator } from "@/lib/lockCoordinator";
import { Dialog, Icon } from "./UI";

const noSession = () => null;
const noopSubscribe = () => () => {};
export function useDeviceLock() {
  const [session, setSession] = useState<DeviceVault | null>(null);
  const [prompt, showPrompt] = useState(false);
  const [hasVault, setHasVault] = useState(false);
  const [legacy, setLegacy] = useState(false);
  const checkLegacy = useCallback(() => {
    try {
      setHasVault(deviceMode(localStorage) === "unlock");
      setLegacy(
        privateKeys.slice(1).some((k) => localStorage.getItem(k) !== null),
      );
    } catch {
      setHasVault(false);
      setLegacy(false);
    }
  }, []);
  const data = useSyncExternalStore(
    session?.subscribe ?? noopSubscribe,
    session?.snapshot ?? noSession,
    noSession,
  );
  // Constructed lazily: storage is not touched during server prerender.
  const coordinator = useRef<LockCoordinator | null>(null);
  const lockState = useCallback(() => {
    if (!coordinator.current)
      coordinator.current = new LockCoordinator(
        { setItem: (k, v) => localStorage.setItem(k, v) },
        (next) => {
          setSession(next as DeviceVault | null);
          if (!next) showPrompt(false);
        },
      );
    return coordinator.current;
  }, []);
  // An explicit lock, disconnect, account change or idle timeout also locks
  // every other tab on this browser. A lock already coming from another tab
  // must not echo back, a locked tab never broadcasts again, and closing one
  // tab leaves the others open.
  const lock = useCallback(() => {
    lockState().lock(true);
  }, [lockState]);
  const lockTicket = useCallback(() => lockState().ticket, [lockState]);
  useEffect(() => {
    checkLegacy();
    const state = lockState();
    const check = () => state.tick();
    const activity = () => state.touch();
    const storage = (e: StorageEvent) => {
      if (
        e.key === null ||
        e.key === lockKey ||
        privateKeys.some((k) => k === e.key)
      ) {
        state.lockLocal();
        checkLegacy();
      }
    };
    const timer = setInterval(check, 5000);
    window.addEventListener("pointerdown", activity);
    window.addEventListener("keydown", activity);
    window.addEventListener("pagehide", () => state.lockLocal());
    window.addEventListener("storage", storage);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearInterval(timer);
      window.removeEventListener("pointerdown", activity);
      window.removeEventListener("keydown", activity);
      window.removeEventListener("storage", storage);
      document.removeEventListener("visibilitychange", check);
    };
  }, [lockState, checkLegacy]);
  return {
    vault: data ? session : null,
    data,
    lock,
    lockTicket,
    prompt,
    showPrompt,
    legacy,
    hasVault,
    openSession: (next: DeviceVault, ticket: number) => {
      if (lockState().open(next, ticket)) checkLegacy();
    },
  };
}

export function DeviceLock({
  zh,
  onOpen,
  ticket,
  close,
}: {
  zh: boolean;
  // `ticket` is read before the unlock starts; a lock that arrives while the
  // vault is opening invalidates it and the new session is discarded.
  onOpen: (vault: DeviceVault, ticket: number) => void;
  ticket: () => number;
  close: () => void;
}) {
  const [mode] = useState<ReturnType<typeof deviceMode> | "blocked">(() => {
    try {
      return deviceMode(localStorage);
    } catch {
      return "blocked" as const;
    }
  });
  const [password, setPassword] = useState(""),
    [repeat, setRepeat] = useState("");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const l = (en: string, cn: string) => (zh ? cn : en);
  const existing = mode === "unlock",
    migrate = mode === "migrate";
  const title = existing
    ? l("Unlock vault", "解锁保险库")
    : migrate
      ? l("Protect existing records", "加密已有资料")
      : l("Set up your vault", "设置本地保险库");
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || mode === "blocked") return;
    if (password.trim().length < 12)
      return setError(
        l("Use at least 12 characters.", "请设置至少 12 个字符的密码。"),
      );
    if (!existing && password !== repeat)
      return setError(l("Passwords do not match.", "两次输入的密码不一致。"));
    const op = new AbortController();
    controller.current = op;
    const started = ticket();
    setBusy(true);
    setError("");
    try {
      const session = await DeviceVault.open(
        localStorage,
        mode,
        password,
        () => createRandomZkPass(),
        op.signal,
      );
      if (op.signal.aborted) {
        session.lock();
        return;
      }
      setPassword("");
      setRepeat("");
      onOpen(session, started);
      close();
    } catch (err) {
      if (op.signal.aborted) return;
      setError(
        err instanceof Error && err.message === "Legacy conflict"
          ? l(
              "New unencrypted records from an older tab were detected. They were left intact. Close old tabs and keep both copies.",
              "检测到旧标签页写入了不同的明文资料。已保留两份记录，请关闭旧标签页并保留数据。",
            )
          : err instanceof Error && err.name === "QuotaExceededError"
            ? l(
                "Not enough browser storage. Your original records are intact.",
                "浏览器空间不足，原资料已保留。",
              )
            : existing
              ? l(
                  "Could not unlock. Check the password and the saved vault.",
                  "解锁失败，请检查密码及本地保险库。",
                )
              : l(
                  "Could not verify the new vault. Original records were preserved.",
                  "新保险库未通过校验，原资料已保留。",
                ),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      title={title}
      close={() => {
        if (!busy) close();
      }}
    >
      {mode === "blocked" ? (
        <p role="alert">
          {l(
            "Allow site storage to use the vault.",
            "请允许此站点在浏览器中保存数据。",
          )}
        </p>
      ) : (
        <form className="vault-backup" onSubmit={submit}>
          <p>
            {existing
              ? l(
                  "Enter this browser’s vault password to see your orders and one-time accounts.",
                  "输入此浏览器的保险库密码，查看认购订单和一次性账户。",
                )
              : migrate
                ? l(
                    "This browser holds unencrypted data. Close older tabs first. The identity, orders and one-time keys for all wallets here will be encrypted together. Old entries are removed after verification.",
                    "检测到未加密资料。请先关闭旧标签页。本浏览器内所有钱包的身份、订单和一次性密钥将一起加密，验证成功后移除原明文。",
                  )
                : l(
                    "Keep your ZK identity, orders and one-time keys encrypted in this browser. This password is separate from your wallet.",
                    "在此浏览器加密保存 ZK 身份、认购订单和一次性密钥。请单独设置密码，与钱包密码分开。",
                  )}
          </p>
          <section className="note">
            <div className="inline">
              <Icon name="shield-check" />
              {l(
                "Locks after 15 minutes idle or on refresh",
                "闲置 15 分钟或刷新后自动锁定",
              )}
            </div>
            <p className="hint">
              {l(
                "No password reset. Keep an encrypted file backup. Never enter a wallet recovery phrase.",
                "密码无法重置，请单独保存加密备份。切勿输入钱包助记词。",
              )}
            </p>
          </section>
          <label>
            {existing
              ? l("Vault password", "保险库密码")
              : l("New password · 12+ characters", "新密码 · 至少 12 个字符")}
            <input
              required
              type="password"
              autoComplete={existing ? "current-password" : "new-password"}
              maxLength={1024}
              value={password}
              disabled={busy}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          {!existing && (
            <label>
              {l("Confirm password", "确认密码")}
              <input
                required
                type="password"
                autoComplete="new-password"
                maxLength={1024}
                value={repeat}
                disabled={busy}
                onChange={(e) => setRepeat(e.target.value)}
              />
            </label>
          )}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <button className="primary wide" disabled={busy}>
            {busy
              ? l("Verifying…", "正在校验…")
              : existing
                ? l("Unlock", "解锁")
                : migrate
                  ? l("Encrypt and verify", "加密并校验")
                  : l("Create encrypted vault", "创建加密保险库")}
          </button>
        </form>
      )}
    </Dialog>
  );
}
