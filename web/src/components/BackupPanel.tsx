"use client";
import { useState } from "react";
import { poseidonDecimal, shortAddr, type ZkIdentityPass } from "@/lib/api";
import {
  maxBackupBytes,
  encryptVault,
  decryptVault,
  validateVault,
  restoreVault,
  type VaultData,
} from "@/lib/vaultBackup";
import { Dialog, Icon, KV } from "./UI";

interface Props {
  current: VaultData;
  l: (a: string, b: string) => string;
  onChange: (pass: ZkIdentityPass) => void;
  notify: (message: string, tone?: "ok" | "err") => void;
}
export function BackupPanel(props: Props) {
  const { l } = props;
  const [mode, setMode] = useState<"save" | "load" | null>(null);
  return (
    <>
      <button className="wide gray" onClick={() => setMode("save")}>
        <Icon name="shield-check" />
        {l("Encrypted backup", "加密备份")}
      </button>
      <button className="wide" onClick={() => setMode("load")}>
        {l("Restore from file", "从文件恢复")}
      </button>
      {mode && (
        <BackupDialog
          {...props}
          save={mode === "save"}
          close={() => setMode(null)}
        />
      )}
    </>
  );
}

function BackupDialog({
  current,
  l,
  onChange,
  notify,
  save,
  close,
}: Props & { save: boolean; close: () => void }) {
  const [password, setPassword] = useState(""),
    [repeat, setRepeat] = useState("");
  const [file, setFile] = useState<File>();
  const [review, setReview] = useState<VaultData>();
  const [replace, setReplace] = useState(false);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const preview = save ? current : review;
  const different =
    review && review.identity.commitmentDec !== current.identity.commitmentDec;
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError("");
    if (!review && password.trim().length < 12)
      return setError(
        l("Use at least 12 characters.", "密码至少需要 12 个字符。"),
      );
    if (save && password !== repeat)
      return setError(l("Passwords do not match.", "两次输入的密码不一致。"));
    if (!save && !review && (!file || file.size > maxBackupBytes))
      return setError(
        l(
          "Choose an encrypted JSON file up to 4 MB.",
          "请选择不超过 4 MB 的加密 JSON 备份。",
        ),
      );
    setBusy(true);
    try {
      if (save) {
        await validateVault(current, current.scope, poseidonDecimal);
        const text = await encryptVault(current, password);
        const link = document.createElement("a");
        link.href = URL.createObjectURL(
          new Blob([text], { type: "application/json" }),
        );
        link.download =
          "0xFour-backup-" + new Date().toISOString().slice(0, 10) + ".json";
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 15000);
        notify(l("Encrypted download started.", "已开始下载加密备份。"), "ok");
      } else if (!review) {
        const data = await decryptVault(
          await file!.text(),
          password,
          current.scope,
          poseidonDecimal,
        );
        setPassword("");
        setFile(undefined);
        setReview(data);
        return;
      } else {
        const active = restoreVault(
          localStorage,
          review,
          current.identity.commitmentDec,
          !!different && replace,
        );
        onChange(active);
        notify(
          different && !replace
            ? l(
                "Merged records. Kept current identity.",
                "记录已合并，保留了当前身份。",
              )
            : l(
                "Vault restored. Checking orders on chain.",
                "已恢复，正在核实链上订单。",
              ),
          "ok",
        );
      }
      close();
    } catch (err) {
      setError(
        save
          ? l(
              "Cannot export. Check the local records and available file size.",
              "导出失败，请检查本机记录与备份大小。",
            )
          : review
            ? l(
                "Could not merge. Check browser storage or refresh your vault.",
                "合并失败，请检查浏览器空间或刷新资产页。",
              )
            : err instanceof Error && err.message === "Scope mismatch"
              ? l(
                  "Connect the original wallet on the same deployment.",
                  "请连接原钱包，并确认使用的是同一次部署。",
                )
              : l(
                  "Incorrect password or invalid encrypted backup. Nothing was imported.",
                  "密码错误或加密备份无效，未导入任何记录。",
                ),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      title={
        save
          ? l("Encrypted backup", "加密备份")
          : review
            ? l("Review restore", "核对恢复内容")
            : l("Restore from file", "从文件恢复")
      }
      close={() => {
        if (!busy) close();
      }}
    >
      <form className="vault-backup" onSubmit={submit}>
        <p>
          {save
            ? l(
                "Includes your browser identity, order secrets and one-time keys. Keep the file and password separate. A lost password cannot be reset.",
                "包含浏览器身份、订单证明密钥和一次性密钥。文件和密码请分开保管，密码丢失无法重置。",
              )
            : review
              ? l(
                  "Matching orders are merged. Other wallets are unchanged.",
                  "相同订单会合并，其他钱包的订单和账户保持不变。",
                )
              : l(
                  "Open an encrypted 0xFour backup from this deployment. Decryption runs in this browser.",
                  "请选择本次部署的 0xFour 加密备份。文件只在本机解密。",
                )}
        </p>
        <section className="note">
          <KV label={l("Wallet", "钱包")}>{shortAddr(current.scope.wallet)}</KV>
          {preview && (
            <>
              <KV label={l("Order receipts", "认购凭证")}>
                {preview.orders.length}
              </KV>
              <KV label={l("One-time accounts", "一次性账户")}>
                {preview.positions.length}
              </KV>
              {preview.orders.some((r) => !!r.witness) && (
                <KV label={l("Saved ZK paths", "已保存的 ZK 资格路径")}>
                  {preview.orders.filter((r) => !!r.witness).length}
                </KV>
              )}
              <KV label={l("Identity commitment", "身份承诺值")}>
                {shortAddr(preview.identity.commitmentDec)}
              </KV>
            </>
          )}
        </section>
        {!review && (
          <>
            {!save && (
              <label>
                {l("Encrypted file · up to 4 MB", "加密文件 · 最大 4 MB")}
                <input
                  type="file"
                  required
                  accept=".json,application/json"
                  disabled={busy}
                  onChange={(e) => {
                    setFile(e.target.files?.[0]);
                    setError("");
                  }}
                />
              </label>
            )}
            <label>
              {save
                ? l(
                    "New password · 12+ characters",
                    "设置密码 · 至少 12 个字符",
                  )
                : l("Backup password", "备份密码")}
              <input
                required
                disabled={busy}
                type="password"
                maxLength={1024}
                autoComplete={save ? "new-password" : "off"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
            {save && (
              <label>
                {l("Confirm password", "再次输入密码")}
                <input
                  required
                  type="password"
                  maxLength={1024}
                  disabled={busy}
                  autoComplete="new-password"
                  value={repeat}
                  onChange={(e) => setRepeat(e.target.value)}
                />
              </label>
            )}
          </>
        )}
        {different && (
          <>
            <p>
              {l(
                "Saved ZK paths work without replacing this browser’s identity. Older orders may still need the original identity. Back up before switching.",
                "身份不同。已保存 ZK 路径的订单可直接揭晓，无需更换身份。旧订单可能仍需原身份。更换前请先备份。",
              )}
            </p>
            <label className="vault-replace">
              <input
                type="checkbox"
                checked={replace}
                onChange={(e) => setReplace(e.target.checked)}
              />
              {l(
                "Replace current browser identity",
                "使用备份替换当前浏览器身份",
              )}
            </label>
          </>
        )}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <button className="wide primary" disabled={busy}>
          {busy
            ? l("Working…", "处理中…")
            : save
              ? l("Encrypt and download", "加密并下载")
              : review
                ? replace
                  ? l("Merge and replace identity", "合并并替换身份")
                  : l("Merge records", "确认合并记录")
                : l("Decrypt and review", "解密并预览")}
        </button>
      </form>
    </Dialog>
  );
}
