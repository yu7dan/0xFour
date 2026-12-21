"use client";
import { useState, useEffect, useRef } from "react";
import { poseidonDecimal, shortAddr } from "@/lib/api";
import {
  maxBackupBytes,
  backupCoverage,
  encryptVault,
  decryptVault,
  validateVault,
  type VaultData,
} from "@/lib/vaultBackup";
import type { DeviceVault } from "@/lib/deviceVault";
import { Dialog, Icon, KV } from "./UI";

interface Props {
  current: VaultData;
  l: (a: string, b: string) => string;
  vault: DeviceVault;
  notify: (message: string, tone?: "ok" | "err") => void;
}
export type BackupMode = "save" | "load" | "verify";
export function BackupPanel({
  l,
  open,
}: {
  l: Props["l"];
  open: (mode: BackupMode) => void;
}) {
  return (
    <div className="backup-tools">
      <button className="wide gray" onClick={() => open("save")}>
        <Icon name="shield-check" />
        {l("Encrypted backup", "加密备份")}
      </button>
      <div>
        <button onClick={() => open("verify")}>
          <Icon name="badge-check" />
          {l("Check file", "核验备份")}
        </button>
        <button onClick={() => open("load")}>
          <Icon name="upload" />
          {l("Restore from file", "从文件恢复")}
        </button>
      </div>
    </div>
  );
}

export function BackupDialog({
  current,
  l,
  vault,
  notify,
  mode,
  change,
  close,
  onLookup,
  unassigned,
}: Props & {
  mode: BackupMode;
  change: (mode: BackupMode) => void;
  close: () => void;
  onLookup: () => void;
  unassigned: number;
}) {
  const save = mode === "save",
    verify = mode === "verify";
  const [downloaded, setDownloaded] = useState(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const [password, setPassword] = useState(""),
    [repeat, setRepeat] = useState("");
  const [file, setFile] = useState<File>();
  const [review, setReview] = useState<VaultData>();
  const [replace, setReplace] = useState(false);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const preview = save ? current : review;
  const coverage = review && backupCoverage(current, review);
  const complete = coverage?.complete && !unassigned;
  const unmatchedOrders = coverage ? current.orders.length - coverage.receipts : 0;
  const orphanWarning = unassigned > 0 && (
    <p className="notice">
      {l(
        unassigned +
          " older one-time accounts have no verified owner. They are excluded. Keep this device.",
        "有 " +
          unassigned +
          " 个旧版一次性账户缺少归属信息，未纳入本次备份范围。请保留原设备。",
      )}
    </p>
  );
  const different =
    review && review.identity.commitmentDec !== current.identity.commitmentDec;
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || downloaded || (verify && review)) return;
    const snapshot = vault.snapshot();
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
      vault.assertOpen();
      if (save) {
        await validateVault(current, current.scope, poseidonDecimal);
        const text = await encryptVault(current, password);
        if (!live.current) return;
        vault.assertOpen();
        if (snapshot !== vault.snapshot()) throw Error("Changed");
        const link = document.createElement("a");
        link.href = URL.createObjectURL(
          new Blob([text], { type: "application/json" }),
        );
        link.download =
          "0xFour-backup-" +
          new Date().toISOString().slice(0, 19).replaceAll(":", "-") +
          "Z.json";
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 15000);
        setPassword("");
        setRepeat("");
        setDownloaded(true);
        return;
      } else if (!review) {
        const data = await decryptVault(
          await file!.text(),
          password,
          current.scope,
          poseidonDecimal,
        );
        if (!live.current) return;
        vault.assertOpen();
        setPassword("");
        setFile(undefined);
        setReview(data);
        return;
      } else {
        await vault.restore(
          review,
          current.identity.commitmentDec,
          !!different && replace,
        );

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
      if (!live.current) return;
      setError(
        err instanceof Error && err.message === "Changed"
          ? l(
              "Your vault changed. Download a new copy.",
              "保险库内容有更新，请重新下载。",
            )
          : save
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
        downloaded
          ? l("Download started", "已开始下载")
          : verify
            ? l("Check backup", "核验备份")
            : save
              ? l("Encrypted backup", "加密备份")
              : review
                ? l("Review restore", "核对恢复内容")
                : l("Restore from file", "从文件恢复")
      }
      close={() => {
        if (!busy) close();
      }}
    >
      {downloaded ? (
        <div>
          <p>
            {l(
              "After the download finishes, select the saved file to check the password and compare its contents with this wallet. Keep the file and password separately.",
              "下载完成后，选择保存的文件，核对备份密码和当前钱包的记录。请分开保管文件和密码。",
            )}
          </p>
          {orphanWarning}
          <button className="wide primary" onClick={() => change("verify")}>
            <Icon name="badge-check" />
            {l("Check downloaded file", "核验刚下载的文件")}
          </button>
          <button className="wide gray" onClick={close}>
            {l("Done", "完成")}
          </button>
        </div>
      ) : verify && coverage ? (
        <div className="backup-report" role="status">
          <div className={complete ? "covered" : "incomplete"}>
            <Icon
              size={22}
              name={complete ? "circle-check" : "triangle-alert"}
            />
            <strong>
              {complete
                ? l(
                    "All current records covered",
                    "已覆盖本机当前钱包的全部记录",
                  )
                : l(
                    "Some records are missing or differ",
                    "部分记录缺失或不一致",
                  )}
            </strong>
          </div>
          <p>
            {l(
              "The file opened with this password. Records matched against this device are shown below. Nothing was imported.",
              "备份密码正确。以下为文件与本机匹配的记录，未导入任何内容。",
            )}
          </p>
          <section className="note">
            <KV label={l("Wallet", "钱包")}>
              {shortAddr(current.scope.wallet)}
            </KV>
            <KV label={l("Browser identity", "浏览器身份")}>
              {coverage.identity
                ? l("Matches", "一致")
                : l("Different", "不同")}
            </KV>
            <KV label={l("Order receipts", "认购凭证")}>
              {coverage.receipts} / {current.orders.length}
            </KV>
            <KV label={l("One-time accounts", "一次性账户")}>
              {coverage.keys} / {current.positions.length}
            </KV>
            {coverage.requiredPaths > 0 && (
              <KV label={l("Saved ZK paths", "已保存的 ZK 资格路径")}>
                {coverage.paths} / {coverage.requiredPaths}
              </KV>
            )}
          </section>
          {orphanWarning}
          {(coverage.newOrders > 0 || coverage.newAccounts > 0) && (
            <p className="notice">
              {l(
                "The file also has " +
                  coverage.newOrders +
                  " receipts and " +
                  coverage.newAccounts +
                  " accounts absent here. Keep this file.",
                "文件还含本机没有的 " +
                  coverage.newOrders +
                  " 张凭证和 " +
                  coverage.newAccounts +
                  " 个账户，请保留这份文件。",
              )}
            </p>
          )}
          <p>
            {complete
              ? l(
                  "On the new device, connect this wallet to the same deployment and restore the file. Check your orders there before retiring this device.",
                  "换机后请连接原钱包，在同一次部署中恢复文件。确认订单和账户可用后，再停用原设备。",
                )
              : l(
                  "Keep this file and device. Export a separate, up-to-date copy before switching.",
                  "请保留原文件和设备，换机前请另存一份最新备份。",
                )}
          </p>
          {!coverage.complete && (
            <button className="wide primary" onClick={() => change("save")}>
              {l("Create a new backup", "生成新备份")}
            </button>
          )}
          <button
            className={"wide " + (complete ? "primary" : "gray")}
            onClick={close}
          >
            {l("Done", "完成")}
          </button>
        </div>
      ) : (
        <form className="vault-backup" onSubmit={submit}>
          <p>
            {verify
              ? l(
                  "Select a backup for this wallet. The file stays in this browser. This check does not import or change any records.",
                  "选择当前钱包的加密备份。核验只在本机进行，不会导入或更改任何记录。",
                )
              : save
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
            <KV label={l("Wallet", "钱包")}>
              {shortAddr(current.scope.wallet)}
            </KV>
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
          {save && orphanWarning}
          {review && coverage && (
            <p className="notice">
              {l(
                "New to this wallet · " +
                  coverage.newOrders +
                  " receipts and " +
                  coverage.newAccounts +
                  " one-time accounts. Existing records will be merged.",
                "将新增 " +
                  coverage.newOrders +
                  " 张凭证和 " +
                  coverage.newAccounts +
                  " 个一次性账户。已有记录将合并。",
              )}
            </p>
          )}
          {review && !verify && (
            <div className="stack">
              <p className="notice">
                {l(
                  "This file can only restore orders saved when it was exported. This browser cannot tell whether you placed more orders later.",
                  "只能恢复导出时已存入这份文件的订单。此浏览器无法判断你后来是否又下过单。",
                )}
              </p>
              {unmatchedOrders > 0 && (
                <p className="hint">
                  {l(
                    `${unmatchedOrders} order record(s) already here have no exact match in this file. Merging keeps your existing records.`,
                    `本浏览器已有 ${unmatchedOrders} 条订单记录与文件不完全匹配，合并不会丢弃已有记录。`,
                  )}
                </p>
              )}
              <div className="stack">
                <button
                  type="button"
                  className="wide gray"
                  disabled={busy}
                  onClick={() => {
                    setReview(undefined);
                    setReplace(false);
                    setError("");
                  }}
                >
                  {l("Choose another backup", "选另一份备份")}
                </button>
                <button
                  type="button"
                  className="wide gray"
                  disabled={busy}
                  onClick={onLookup}
                >
                  {l("Look up a deposit by hash", "用交易哈希查询押金")}
                </button>
              </div>
              <p className="hint">
                {l(
                  "Lookup does not import this file or recover the secrets needed to reveal.",
                  "查询不会导入这份文件，也无法找回揭晓所需的秘密。",
                )}
              </p>
            </div>
          )}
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
              : verify
                ? l("Check without importing", "仅核验，不导入")
                : save
                  ? l("Encrypt and download", "加密并下载")
                  : review
                    ? replace
                      ? l("Merge and replace identity", "合并并替换身份")
                      : l("Merge records", "确认合并记录")
                    : l("Decrypt and review", "解密并预览")}
          </button>
        </form>
      )}
    </Dialog>
  );
}
