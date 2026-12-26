import React, { useEffect, useRef, useState } from "react";
import { isAddress, type Address, type Hash } from "viem";
import type { Hygiene, LocalHandle, RecoveryCode, RelayRequest, SDK } from "@0xfour/sdk";
import { explorerTx, shortAddr } from "../lib/marketApi.js";
import { decryptVoucherFile, MAX_VOUCHER_FILE_BYTES } from "../lib/voucherCrypto.js";
import { Icon } from "./UI.js";

export function nextRelayFallbackState(
  prev: { relayFailed: boolean; directAck: boolean },
  event:
    | { type: "relay_start" }
    | { type: "relay_error"; code?: string }
    | { type: "relay_success" }
    | { type: "toggle_direct_ack"; value: boolean }
): { relayFailed: boolean; directAck: boolean } {
  if (event.type === "relay_start" || event.type === "relay_success") {
    return { relayFailed: false, directAck: false };
  }
  if (event.type === "toggle_direct_ack") {
    return { relayFailed: prev.relayFailed, directAck: prev.relayFailed && event.value };
  }
  const openFallback = event.code === "relayUnavailable" || event.code === "rateLimited";
  return { relayFailed: openFallback, directAck: false };
}

function getErrorCode(err: unknown): string | undefined {
  if (err && typeof err === "object" && "code" in err && typeof (err as { code?: unknown }).code === "string") {
    return (err as { code: string }).code;
  }
  return undefined;
}

export function ClaimPanel({
  sdk,
  token,
  symbol,
  chainId,
  walletAddr,
  walletChainId,
  zh,
  notify,
  onClaimed,
}: {
  sdk: SDK;
  token: Address;
  symbol?: string;
  chainId: number;
  walletAddr?: Address | null;
  walletChainId?: number | null;
  zh: boolean;
  notify: (msg: string, tone?: "ok" | "err") => void;
  onClaimed?: () => void;
}) {
  const l = (en: string, cn: string) => (zh ? cn : en);

  const [voucherInput, setVoucherInput] = useState("");
  const [filePass, setFilePass] = useState("");
  const [showFileImport, setShowFileImport] = useState(false);
  const [recipient, setRecipient] = useState("");
  const [checkedRecipient, setCheckedRecipient] = useState("");
  const [hygiene, setHygiene] = useState<Hygiene | null>(null);
  const [checking, setChecking] = useState(false);
  const [amberAck, setAmberAck] = useState(false);
  const [stage, setStage] = useState("");
  const [busy, setBusy] = useState(false);
  const [relayFailed, setRelayFailed] = useState(false);
  const [directAck, setDirectAck] = useState(false);
  const [claimedTx, setClaimedTx] = useState<Hash | null>(null);

  const handleRef = useRef<LocalHandle | null>(null);
  const proofRef = useRef<RelayRequest | null>(null);
  const provedRecipientRef = useRef<string>("");
  const opEpochRef = useRef(0);
  const opAbortRef = useRef<AbortController | null>(null);

  function releaseHandle() {
    if (handleRef.current) {
      sdk.release(handleRef.current);
      handleRef.current = null;
    }
    proofRef.current = null;
    provedRecipientRef.current = "";
  }

  /** Releases ONLY a specific invocation's handle without clobbering a newer operation's active handle. */
  function releaseLocalHandle(localHandle: LocalHandle | null) {
    if (!localHandle) return;
    if (handleRef.current === localHandle) {
      handleRef.current = null;
      proofRef.current = null;
      provedRecipientRef.current = "";
    }
    sdk.release(localHandle);
  }

  function cancelActiveOp() {
    opEpochRef.current += 1;
    if (opAbortRef.current) {
      opAbortRef.current.abort();
      opAbortRef.current = null;
    }
  }

  // Strictly cancel in-flight async proving/submission, release handles, and clear sensitive voucher plaintext
  // whenever target token, sdk, connected wallet address, or connected chainId changes (or component unmounts).
  useEffect(() => {
    cancelActiveOp();
    releaseHandle();
    setVoucherInput("");
    setFilePass("");
    setShowFileImport(false);
    setRecipient("");
    setHygiene(null);
    setCheckedRecipient("");
    setAmberAck(false);
    setRelayFailed(false);
    setDirectAck(false);
    setClaimedTx(null);
    setBusy(false);
    setChecking(false);
    setStage("");
    return () => {
      cancelActiveOp();
      releaseHandle();
    };
  }, [token, sdk, walletAddr, walletChainId]);

  async function handleImportEncryptedFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (busy) {
      e.target.value = "";
      return;
    }
    if (file.size > MAX_VOUCHER_FILE_BYTES) {
      notify(l("Encrypted voucher file is too large (max 16 KB).", "加密领币券文件过大（最大 16 KB）。"), "err");
      e.target.value = "";
      return;
    }
    if (filePass.length < 6) {
      notify(
        l(
          "Enter the passphrase (>= 6 chars) before selecting the encrypted file.",
          "请先输入加密口令（至少 6 位），再选择凭证文件。"
        ),
        "err"
      );
      e.target.value = "";
      return;
    }
    const importEpoch = ++opEpochRef.current;
    const passSnapshot = filePass;
    try {
      const text = await file.text();
      if (importEpoch !== opEpochRef.current) return;
      const code = await decryptVoucherFile(text, passSnapshot);
      if (importEpoch !== opEpochRef.current) return;
      releaseHandle();
      setRelayFailed(false);
      setDirectAck(false);
      setVoucherInput(code);
      setFilePass("");
      setShowFileImport(false);
      notify(l("Encrypted voucher unlocked locally.", "加密领币券已在本地解密载入。"), "ok");
    } catch {
      if (importEpoch !== opEpochRef.current) return;
      notify(l("Could not decrypt file — check passphrase or file.", "解密失败，请核对口令或凭证文件。"), "err");
    } finally {
      e.target.value = "";
    }
  }

  async function runHygieneCheck(addrRaw: string) {
    if (busy) return;
    const trimmed = addrRaw.trim();
    if (!isAddress(trimmed)) {
      setHygiene(null);
      setCheckedRecipient("");
      notify(l("Enter a valid 0x recipient address.", "请输入有效的 0x 新收币地址。"), "err");
      return;
    }
    cancelActiveOp();
    const epoch = opEpochRef.current;
    const ac = new AbortController();
    opAbortRef.current = ac;

    setChecking(true);
    setAmberAck(false);
    try {
      const res = await sdk.hygiene(token, trimmed, { signal: ac.signal });
      if (epoch !== opEpochRef.current || ac.signal.aborted) return;
      setHygiene(res);
      setCheckedRecipient(trimmed.toLowerCase());
    } catch (err) {
      if (epoch !== opEpochRef.current || ac.signal.aborted) return;
      notify(err instanceof Error ? err.message : l("Recipient check failed", "收币地址体检失败"), "err");
    } finally {
      if (epoch === opEpochRef.current) setChecking(false);
    }
  }

  async function submitClaim(mode: "relay" | "direct") {
    if (busy) return;
    const code = voucherInput.trim();
    const rec = recipient.trim();
    if (!code.startsWith("0x4-v1-")) {
      notify(l("Enter a valid 0x4-v1-... claim voucher.", "请输入有效的 0x4-v1-... 领币券。"), "err");
      return;
    }
    if (!isAddress(rec)) {
      notify(l("Enter a valid fresh 0x recipient address.", "请输入有效的 0x 空白新收币地址。"), "err");
      return;
    }

    cancelActiveOp();
    const epoch = opEpochRef.current;
    const ac = new AbortController();
    opAbortRef.current = ac;

    // On every fresh relay attempt, immediately clear any stale fallback UI & ack from an earlier transient failure
    // so a subsequent non-relay error (e.g. alreadySpent/proof) can NEVER leave direct self-pay clickable!
    if (mode === "relay") {
      const reset = nextRelayFallbackState({ relayFailed, directAck }, { type: "relay_start" });
      setRelayFailed(reset.relayFailed);
      setDirectAck(reset.directAck);
    }

    setBusy(true);
    let localHandle: LocalHandle | null = null;
    try {
      setStage(l("Checking recipient privacy hygiene...", "正在体检收币地址隐私状态..."));
      const h =
        hygiene && checkedRecipient === rec.toLowerCase()
          ? hygiene
          : await sdk.hygiene(token, rec, { signal: ac.signal });
      if (epoch !== opEpochRef.current || ac.signal.aborted) return;
      setHygiene(h);
      setCheckedRecipient(rec.toLowerCase());

      if (h.light === "red") {
        throw new Error(
          l(
            "Blocked by privacy hygiene check — use a fresh 0-BNB address.",
            "隐私体检红灯拦截：请更换全新空白地址。"
          )
        );
      }
      if (h.light === "amber" && !amberAck) {
        throw new Error(
          l(
            "Please review and acknowledge the amber privacy notice first.",
            "请先勾选确认上方黄灯隐私风险提示。"
          )
        );
      }
      if (mode === "direct" && !directAck) {
        throw new Error(
          l(
            "Please acknowledge self-paid gas privacy risk first.",
            "请先勾选确认自付 Gas 兜底隐私风险。"
          )
        );
      }

      // Recover opaque LocalHandle & prove in Web Worker (reuse cached proof if retrying relay -> direct)
      let req = proofRef.current;
      if (!req || provedRecipientRef.current !== rec.toLowerCase()) {
        releaseHandle();
        setStage(l("Verifying voucher against on-chain launch tree...", "正在本地核对领币券资格..."));
        const handle = await sdk.recover(token, code as RecoveryCode, { signal: ac.signal });
        localHandle = handle;
        if (epoch !== opEpochRef.current || ac.signal.aborted) {
          releaseLocalHandle(localHandle);
          localHandle = null;
          return;
        }
        handleRef.current = handle;

        const alreadySpent = await sdk.isSpent(handle, { signal: ac.signal });
        if (epoch !== opEpochRef.current || ac.signal.aborted) {
          releaseLocalHandle(localHandle);
          localHandle = null;
          return;
        }
        if (alreadySpent) {
          releaseLocalHandle(localHandle);
          localHandle = null;
          throw new Error(l("This claim voucher has already been redeemed.", "该领币券已被领取过，无法重复领币。"));
        }

        setStage(l("Generating zero-knowledge proof in browser Worker...", "正在浏览器本机生成零知识证明（不上传私钥）..."));
        req = await sdk.prove(handle, rec, {
          signal: ac.signal,
          onProgress: (st) => {
            if (epoch !== opEpochRef.current || ac.signal.aborted) return;
            if (st === "loading") setStage(l("Verifying circuit artifact hashes...", "正在校验电路文件完整性..."));
            if (st === "proving") setStage(l("Computing Groth16 proof locally...", "正在本机计算隐私领币证明..."));
          },
        });
        if (epoch !== opEpochRef.current || ac.signal.aborted) {
          releaseLocalHandle(localHandle);
          localHandle = null;
          return;
        }
        proofRef.current = req;
        provedRecipientRef.current = rec.toLowerCase();
      }

      setStage(
        mode === "relay"
          ? l("Submitting 0-gas sponsored claim via relayer...", "正在通过 0 Gas 免手续费中继提交领币...")
          : l("Signing self-paid fallback claim in wallet...", "请在钱包中确认自付 Gas 领币交易...")
      );

      // Pass exact amberAck when submitting relay mode for an Amber recipient (required by SDK client.ts!)
      const ackRisk = mode === "direct" ? directAck : h.light === "amber" && amberAck;
      const res = await sdk.submit(req, mode, ackRisk, {
        signal: ac.signal,
        onProgress: (st) => {
          if (epoch !== opEpochRef.current || ac.signal.aborted) return;
          if (st === "queued") setStage(l("Queued in relayer — waiting for slot...", "已进入免 Gas 中继队列，等待广播..."));
          if (st === "broadcast") setStage(l("Broadcast on-chain — waiting for confirmation...", "交易已广播，等待链上确认..."));
          if (st === "confirming") setStage(l("Waiting for 3-block confirmation...", "交易已上链，等待 3 区块确认..."));
        },
      });
      if (epoch !== opEpochRef.current || ac.signal.aborted) {
        releaseLocalHandle(localHandle);
        localHandle = null;
        return;
      }

      releaseHandle();
      localHandle = null;
      setVoucherInput("");
      setClaimedTx(res.hash);
      setRelayFailed(false);
      notify(l("Tokens claimed privately to your fresh address!", "🎉 隐私领币已到账全新地址！"), "ok");
      onClaimed?.();
    } catch (err) {
      if (epoch !== opEpochRef.current || ac.signal.aborted) {
        releaseLocalHandle(localHandle);
        localHandle = null;
        return;
      }
      // ONLY surface the self-paid direct fallback when the relayer actually failed (relayUnavailable / rateLimited),
      // NEVER on hygiene rejection, invalid voucher, spent nullifier, proof error, notReady, or cancellation!
      if (mode === "relay") {
        const next = nextRelayFallbackState(
          { relayFailed: false, directAck: false },
          { type: "relay_error", code: getErrorCode(err) }
        );
        setRelayFailed(next.relayFailed);
        setDirectAck(next.directAck);
      }
      notify(err instanceof Error ? err.message : l("Claim failed", "领币失败"), "err");
    } finally {
      if (epoch === opEpochRef.current) {
        setBusy(false);
        setStage("");
      }
    }
  }

  if (claimedTx) {
    return (
      <div className="stack" style={{ gap: 12 }}>
        <div style={{ padding: 14, borderRadius: 12, background: "var(--gBg)", color: "var(--good)" }}>
          <b>{l("Private claim confirmed!", "🎉 0 Gas 隐私领币已到账！")}</b>
          <div style={{ marginTop: 6, fontSize: 12.5 }}>
            {l("Recipient", "收币地址")}: {shortAddr(recipient)} ·{" "}
            <a href={explorerTx(claimedTx, chainId)} target="_blank" rel="noreferrer" style={{ textDecoration: "underline" }}>
              {shortAddr(claimedTx)}
            </a>
          </div>
        </div>
        <div style={{ padding: 12, borderRadius: 10, background: "var(--warm)", color: "var(--gold)", fontSize: 12.5, lineHeight: 1.5 }}>
          <b>{l("Post-claim gas reminder:", "后续转出/卖出提醒：")}</b>{" "}
          {l(
            "Your fresh address holds 0 BNB. Fund it later from an exchange or unrelated source — NEVER send gas from your original deposit wallet.",
            "空白新地址目前无 BNB，之后卖出或转出代币需要极少量 Gas，请从交易所或其他独立钱包转入，切勿从原认购钱包转入 Gas。"
          )}
        </div>
        <button
          type="button"
          className="gray"
          onClick={() => {
            setClaimedTx(null);
            setRecipient("");
            setHygiene(null);
            setCheckedRecipient("");
          }}
        >
          {l("Claim another voucher", "领取另一张领币券")}
        </button>
      </div>
    );
  }

  return (
    <div className="stack" style={{ gap: 12 }}>
      <small style={{ lineHeight: 1.5 }}>
        {l(
          `No original wallet connection required. Paste your ${symbol ? `$${symbol} ` : ""}claim voucher and enter a fresh 0-BNB address.`,
          `无需连接原认购钱包。输入${symbol ? ` $${symbol} ` : ""}领币券并填一个全新空白地址，由中继代付 Gas 隐身到账。`
        )}
      </small>

      <div>
        <div className="between" style={{ marginBottom: 5 }}>
          <label>{l("1. Claim Voucher (0x4-v1-...)", "1. 领币券（0x4-v1-...）")}</label>
          <button
            type="button"
            className="gray mini"
            disabled={busy}
            onClick={() => setShowFileImport((v) => !v)}
          >
            {showFileImport ? l("Cancel file import", "收起文件导入") : l("Import encrypted file", "导入加密文件")}
          </button>
        </div>

        {showFileImport && (
          <div style={{ padding: 10, borderRadius: 10, background: "var(--soft)", marginBottom: 8 }} className="stack">
            <input
              type="password"
              disabled={busy}
              value={filePass}
              onChange={(e) => setFilePass(e.target.value)}
              placeholder={l("Passphrase used when exporting file", "输入导出时设置的加密口令")}
            />
            <input
              type="file"
              disabled={busy}
              accept=".json,.0xfour,application/json"
              onChange={(e) => void handleImportEncryptedFile(e)}
            />
          </div>
        )}

        <input
          disabled={busy}
          value={voucherInput}
          onChange={(e) => {
            setVoucherInput(e.target.value);
            releaseHandle();
            setRelayFailed(false);
            setDirectAck(false);
          }}
          placeholder="0x4-v1-..."
          autoComplete="off"
          spellCheck={false}
        />
      </div>

      <div>
        <div className="between" style={{ marginBottom: 5 }}>
          <label>{l("2. Fresh 0-BNB Recipient Address", "2. 空白新收币地址")}</label>
          <button
            type="button"
            className="gray mini"
            disabled={busy || checking || !recipient.trim()}
            onClick={() => void runHygieneCheck(recipient)}
          >
            <Icon name="shield-check" size={13} />
            {checking ? l("Checking...", "体检中...") : l("Run privacy check", "隐私体检")}
          </button>
        </div>
        <input
          disabled={busy}
          value={recipient}
          onChange={(e) => {
            setRecipient(e.target.value);
            setHygiene(null);
            setCheckedRecipient("");
            setAmberAck(false);
            setRelayFailed(false);
            setDirectAck(false);
            proofRef.current = null;
            provedRecipientRef.current = "";
          }}
          placeholder="0x..."
          spellCheck={false}
        />
        <details style={{ marginTop: 6, fontSize: 12, color: "var(--muted)" }}>
          <summary style={{ cursor: "pointer" }}>
            {l("How to create a fresh 0-BNB address in 10 seconds", "如何 10 秒新建一个全新空白地址？")}
          </summary>
          <p style={{ margin: "6px 0 0", fontSize: 12 }}>
            {l(
              "In MetaMask/OKX: click the top account selector → Add account → Create new account → copy the new 0x address here (no BNB needed).",
              "在 MetaMask / OKX 钱包顶部点击账户选择器 → 添加账户 → 新建账户 → 复制新地址粘贴到这里即可（不需要充 BNB）。"
            )}
          </p>
        </details>
      </div>

      {hygiene && (
        <div
          style={{
            padding: 12,
            borderRadius: 10,
            fontSize: 12.5,
            lineHeight: 1.5,
            background:
              hygiene.light === "green"
                ? "var(--gBg)"
                : hygiene.light === "amber"
                  ? "var(--warm)"
                  : "var(--red)",
            color:
              hygiene.light === "green"
                ? "var(--good)"
                : hygiene.light === "amber"
                  ? "var(--gold)"
                  : "var(--bad)",
          }}
        >
          <b>
            {hygiene.light === "green"
              ? l("Green · Fresh address passed privacy checks", "🟢 绿灯 · 全新空白地址体检通过")
              : hygiene.light === "amber"
                ? l("Amber · Privacy caution detected", "🟡 黄灯 · 检测到潜在隐私关联提示")
                : l("Red · Unsafe recipient blocked", "🔴 红灯拦截 · 该地址会破坏隐私断链")}
          </b>
          {hygiene.reasons.length > 0 && (
            <div style={{ marginTop: 4 }}>{hygiene.reasons.join(" · ")}</div>
          )}
          {hygiene.unknown.length > 0 && (
            <div style={{ marginTop: 4, opacity: 0.9 }}>
              {l("Unchecked sources", "未覆盖检查项")}: {hygiene.unknown.join(", ")}
            </div>
          )}
          {hygiene.light === "amber" && (
            <label style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 8, color: "inherit", cursor: "pointer" }}>
              <input
                type="checkbox"
                disabled={busy}
                style={{ width: "auto" }}
                checked={amberAck}
                onChange={(e) => setAmberAck(e.target.checked)}
              />
              <span>{l("I understand the privacy caution and want to proceed.", "我已知晓上述隐私提示，仍要领到此地址。")}</span>
            </label>
          )}
        </div>
      )}

      {stage && (
        <div style={{ padding: 10, borderRadius: 10, background: "var(--tint)", color: "var(--accent)", fontSize: 12.5 }}>
          {stage}
        </div>
      )}

      <button
        type="button"
        className="primary wide"
        style={{ marginTop: 4 }}
        disabled={
          busy ||
          !voucherInput.trim() ||
          !recipient.trim() ||
          hygiene?.light === "red" ||
          (hygiene?.light === "amber" && !amberAck)
        }
        onClick={() => void submitClaim("relay")}
      >
        <Icon name="shield-check" size={16} />
        {busy ? l("Proving & claiming...", "正在生成证明并领币...") : l("Claim with 0 Gas (Sponsored Relay)", "一键 0 Gas 免手续费隐私领币")}
      </button>

      {relayFailed && (
        <div style={{ padding: 12, borderRadius: 10, background: "var(--soft)", border: "1px solid var(--line)", fontSize: 12.5 }}>
          <b>{l("Relayer unavailable — emergency self-paid fallback", "中继暂不可用 · 应急自付 Gas 兜底")}</b>
          <p style={{ margin: "6px 0", fontSize: 12 }}>
            {l(
              "Submitting directly from your connected wallet exposes the gas payer address on-chain.",
              "由当前连接钱包自付 Gas 提交会在链上公开 Gas 支付者地址，仅建议在免 Gas 中继不可用时使用。"
            )}
          </p>
          <label style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8, cursor: "pointer" }}>
            <input
              type="checkbox"
              disabled={busy}
              style={{ width: "auto" }}
              checked={directAck}
              onChange={(e) => setDirectAck(e.target.checked)}
            />
            <span>{l("I understand the gas-payer privacy tradeoff.", "我已知晓自付 Gas 会暴露付款地址。")}</span>
          </label>
          <button
            type="button"
            className="gray wide"
            style={{ marginTop: 0 }}
            disabled={busy || !directAck}
            onClick={() => void submitClaim("direct")}
          >
            {l("Submit Self-Paid Fallback Claim", "知情自付 Gas 领币")}
          </button>
        </div>
      )}
    </div>
  );
}
