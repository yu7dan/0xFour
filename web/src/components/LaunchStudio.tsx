"use client";
import { launchRules, projectLinkInput } from "@/lib/launchRules";
import {
  checkCreation,
  checkMetadata,
  createdToken,
  LaunchMismatch,
  normalizedEntries,
  launchScope,
  packLaunch,
  readLaunch,
  type PendingLaunch,
  type SignedCreation,
} from "@/lib/launchCheck";
import { fieldModulus } from "@/lib/vaultBackup";
import { durationSeconds } from "@/lib/terms";
import React, { useRef, useState } from "react";
import { ethers } from "ethers";
import { DICT, Lang } from "@/lib/i18n";
import {
  HealthInfo,
  API_BASE,
  apiGet,
  computeLocalMerklePath,
  OPENFOUR_CORE_ABI,
  ZkIdentityPass,
  apiPost,
  fmtPrice,
  friendlyError,
  getBrowserPoseidon,
  shortAddr,
  uploadLogoFile,
} from "@/lib/api";

import { Allocation, Avatar, Bnb, Dialog, Icon, KV } from "./UI";
interface Props {
  visible: boolean;
  keepDraft: (dirty: boolean) => void;
  clearDraft: () => void;
  walletAddr: string;
  onConnect: () => void;
  openVault: () => void;
  lang: Lang;
  health: HealthInfo | null;
  zkPass: ZkIdentityPass | null;
  getSigner: () => Promise<ethers.Signer>;
  notify: (msg: string, tone?: "ok" | "err") => void;
  onDeployed: (newTokenAddr?: string) => Promise<void>;
}

export function LaunchStudio({
  visible,
  keepDraft,
  clearDraft,
  walletAddr,
  onConnect,
  openVault,
  lang,
  health,
  zkPass,
  getSigner,
  notify,
  onDeployed,
}: Props) {
  const t = DICT[lang];
  const [cover, setCover] = useState("");
  const [reviewWallet, reviewFor] = useState("");
  const checking = !!reviewWallet && reviewWallet === walletAddr;
  const [discard, setDiscard] = useState(false);
  const editing = useRef(visible);
  React.useEffect(() => {
    editing.current = visible;
    reviewFor("");
    setDiscard(false);
    return () => { editing.current = false; };
  }, [walletAddr, visible]);
  const scope = walletAddr && health ? launchScope(health, walletAddr) : "";
  const activeScope = useRef("");
  const [pending, setPending] = useState<PendingLaunch | null>(null);
  const [remembered, setRemembered] = useState(false);
  React.useEffect(() => {
    activeScope.current = scope;
    let item: PendingLaunch | null = null;
    try {
      if (scope) item = readLaunch(sessionStorage.getItem(scope), walletAddr);
    } catch {
      /* Storage can be disabled. Still allow in-memory verification. */
    }
    setPending(item);
    setRemembered(!!item);
    return () => {
      activeScope.current = "";
    };
  }, [scope, walletAddr]);

  function forgetLaunch(item: PendingLaunch) {
    try {
      if (
        readLaunch(sessionStorage.getItem(scope), walletAddr)?.hash ===
        item.hash
      )
        sessionStorage.removeItem(scope);
    } catch {
      /* Storage unavailable. */
    }
    setPending((previous) => (previous?.hash === item.hash ? null : previous));
  }
  const setChecking = (show: boolean) => reviewFor(show ? walletAddr : "");
  const zh = lang === "zh",
    l = (en: string, cn: string) => (zh ? cn : en);

  const [busy, setBusy] = useState(false);
  const [logoPreview, setLogoPreview] = useState("");
  const [logoUrl, setLogoUrl] = useState("");
  const [name, setName] = useState("");
  const [symbol, setSymbol] = useState("");
  const [desc, setDesc] = useState("");
  const [website, setWebsite] = useState("");
  const [twitter, setTwitter] = useState("");
  const [telegram, setTelegram] = useState("");

  const [maxSupply, setMaxSupply] = useState("1000000");
  const [saleAmount, setSaleAmount] = useState("800000");
  const [raiseAmount, setRaiseAmount] = useState("1");
  const [fairPrice, setFairPrice] = useState("0.000001");
  const [sealedPct, setSealedPct] = useState("40");
  const [maxPerUserPct, setMaxPerUserPct] = useState("50");
  type WindowInput = { value: string; unit: number };
  const [windows, setWindows] = useState<[WindowInput, WindowInput] | null>(
    null,
  );
  const presets = [
    [
      { value: "10", unit: 60 },
      { value: "5", unit: 60 },
    ],
    [
      { value: "1", unit: 3600 },
      { value: "15", unit: 60 },
    ],
    [
      { value: "24", unit: 3600 },
      { value: "2", unit: 3600 },
    ],
    [
      { value: "3", unit: 86400 },
      { value: "12", unit: 3600 },
    ],
  ] as [WindowInput, WindowInput][];
  const active = windows ?? presets[health?.chainId === 31337 ? 0 : 2];
  const units: Record<number, string> = {
    1: l("sec", "秒"),
    60: l("min", "分钟"),
    3600: l("hr", "小时"),
    86400: l("d", "天"),
  };
  const describe = (w: WindowInput[]) =>
    w.map((v) => v.value + " " + units[v.unit]).join(" / ");
  const [commitSec, revealSec] = active.map((v) =>
    String(durationSeconds(v.value, v.unit)),
  );
  const timeline = describe(active);
  const validWindows = +commitSec > 0 && +revealSec > 0;
  function changeWindow(i: number, change: Partial<WindowInput>) {
    const next: [WindowInput, WindowInput] = [active[0], active[1]];
    next[i] = { ...active[i], ...change };
    setWindows(next);
  }
  const estimate = (seconds: number) =>
    new Date(Date.now() + seconds * 1000).toLocaleString(
      zh ? "zh-CN" : "en-GB",
      {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      },
    );
  const [zkEnabled, setZkEnabled] = useState(false);
  const [allowRaw, setAllowRaw] = useState("");
  const [merkleRoot, setMerkleRoot] = useState<string>(ethers.ZeroHash);
  const [leafCount, setLeafCount] = useState(0);

  // Only keep React state within the existing wallet and vault session.
  // Never serialize draft text, uploaded image data or private allowlist entries.
  const dirty = !!(
    name || symbol || desc || website || twitter || telegram || cover ||
    logoPreview || logoUrl || windows || zkEnabled || allowRaw ||
    maxSupply !== "1000000" || saleAmount !== "800000" ||
    raiseAmount !== "1" || fairPrice !== "0.000001" ||
    sealedPct !== "40" || maxPerUserPct !== "50"
  );
  const protect = pending ? !remembered : dirty || busy;
  React.useEffect(() => {
    keepDraft(protect);
    if (!protect) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [protect, keepDraft]);

  if (!visible) return null;

  const econ = launchRules(
    { maxSupply, saleAmount, raiseAmount, fairPrice, sealedPct, maxPerUserPct },
    zh,
  );
  const issue = (err: unknown) =>
    notify(
      err instanceof LaunchMismatch
        ? l(
            "Launch details could not be verified. Check the account, terms and allowlist.",
            "发行资料未通过核对，请检查钱包、规则和白名单。",
          )
        : friendlyError(err, zh),
      "err",
    );
  async function verifiedList() {
    const leaves = normalizedEntries(allowRaw, fieldModulus);
    const { rootDec } = await computeLocalMerklePath(leaves, 0);
    const root = ethers.toBeHex(BigInt(rootDec), 32);
    const res = await apiPost<{
      merkleRoot: string;
      leafCount: number;
      leaves: string[];
    }>("/api/allowlist", { leaves });
    if (
      res.merkleRoot !== root ||
      res.leafCount !== leaves.length ||
      JSON.stringify(res.leaves) !== JSON.stringify(leaves)
    )
      throw new LaunchMismatch();
    return res;
  }

  async function handleLogoSelect(
    e: React.ChangeEvent<HTMLInputElement>,
    banner = false,
  ) {
    const f = e.target.files?.[0];
    if (!f) return;
    if (f.size > 2 * 1024 * 1024) {
      notify(
        lang === "zh" ? "图片不能超过 2MB" : "Image exceeds 2MB limit.",
        "err",
      );
      return;
    }

    setBusy(true);
    try {
      const up = await uploadLogoFile(f);
      if (banner) setCover(up.url);
      else {
        setLogoPreview(up.url);
        setLogoUrl(up.url);
      }
      notify(t.toastLogoUploaded, "ok");
    } catch (err: any) {
      issue(err);
    } finally {
      setBusy(false);
    }
  }

  function appendCommitment(c: string) {
    const existing = allowRaw
      .split(/[\n,\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!existing.includes(c)) existing.push(c);
    setAllowRaw(existing.join("\n"));
    // P2-5 Fix: Always invalidate cached root whenever allowlist input changes!
    setMerkleRoot(ethers.ZeroHash);
    setLeafCount(0);
  }

  async function handleAddDemoPeer() {
    const poseidon = await getBrowserPoseidon();
    const secret = BigInt(ethers.hexlify(ethers.randomBytes(31)));
    const leaf = poseidon.F.toObject(poseidon([secret])).toString();
    appendCommitment(leaf);
  }

  async function handleBuildMerkle() {
    setBusy(true);
    try {
      const res = await verifiedList();
      setMerkleRoot(res.merkleRoot);
      setLeafCount(res.leafCount);
      notify(
        `${t.merkleRootReady}: ${shortAddr(res.merkleRoot)} (${res.leafCount})`,
        "ok",
      );
    } catch (err: any) {
      issue(err);
    } finally {
      setBusy(false);
    }
  }

  async function confirmCreated(
    item: NonNullable<typeof pending>,
    provider: ethers.Provider,
    wait: boolean,
  ) {
    if (!health) throw new LaunchMismatch();
    const receipt = wait
      ? await provider.waitForTransaction(item.hash, 1, 45000)
      : await provider.getTransactionReceipt(item.hash);
    if (activeScope.current !== scope) return;
    if (receipt?.status === 0 && receipt.hash === item.hash) {
      forgetLaunch(item);
      return notify(
        l("Launch reverted. No token created.", "发射已回退，未创建代币。"),
        "err",
      );
    }
    const token = createdToken(
      health,
      item.req,
      item.requestId,
      receipt,
      item.hash,
    );
    forgetLaunch(item);
    notify(t.toastDeployed + " ($" + item.req.symbol + ")", "ok");
    await onDeployed(token);
  }
  const unresolved = () =>
    notify(
      l(
        "Launch not verified yet. Check this transaction before trying again.",
        "暂未核实发射结果，请先核对交易，避免重复提交。",
      ),
      "err",
    );
  async function checkAgain() {
    if (!pending || !health) return;
    setBusy(true);
    const rpc = new ethers.JsonRpcProvider(health.rpcUrl, health.chainId);
    try {
      await confirmCreated(pending, rpc, false);
    } catch {
      unresolved();
    } finally {
      rpc.destroy();
      setBusy(false);
    }
  }
  async function handleDeploy() {
    if (!health || econ.error || pending || !checking || busy) return;
    setBusy(true);
    let sent = false;
    try {
      const caller = ethers.getAddress(walletAddr);
      const root = zkEnabled
        ? (await verifiedList()).merkleRoot
        : ethers.ZeroHash;
      if (zkEnabled && merkleRoot !== ethers.ZeroHash && root !== merkleRoot)
        throw new LaunchMismatch();
      const meta = {
        name: name.trim(),
        symbol: symbol.trim().toUpperCase(),
        description: desc.trim(),
        image: logoUrl,
        cover,
        website: link(website, ""),
        twitter: link(twitter, "x.com/"),
        telegram: link(telegram, "t.me/"),
      };
      const published = await apiPost<{
        tokenUri: string;
        metadata: Record<string, string>;
      }>("/api/metadata", meta);
      checkMetadata(API_BASE, published.tokenUri, meta, published.metadata);
      const stored = await apiGet<Record<string, string>>(
        published.tokenUri.slice(API_BASE.length),
      );
      checkMetadata(API_BASE, published.tokenUri, meta, stored);
      const req = {
        caller,
        name: meta.name,
        symbol: meta.symbol,
        tokenUri: published.tokenUri,
        maxSupply,
        saleAmount,
        raiseAmount,
        sealedSupplyCap: econ.sealedSupply,
        fairPrice,
        maxPurchase: saleAmount,
        maxBuyAmount: saleAmount,
        commitDuration: Number(commitSec),
        revealDuration: Number(revealSec),
        zkMerkleRoot: root,
        maxPerParticipant: econ.maxPerParticipant,
      };
      if (!editing.current || activeScope.current !== scope) return;
      const signed = await apiPost<SignedCreation>("/api/create-sign", req);
      if (!editing.current || activeScope.current !== scope) return;
      const signer = await getSigner();
      const provider = signer.provider;
      if (
        !provider ||
        ethers.getAddress(await signer.getAddress()) !== caller ||
        (await provider.getNetwork()).chainId !== BigInt(health.chainId)
      )
        throw new LaunchMismatch();
      const core = new ethers.Contract(
        health.addresses.core,
        [
          ...OPENFOUR_CORE_ABI,
          "function signer() view returns(address)",
          "function wrappedNative() view returns(address)",
        ],
        signer,
      );
      const block = await provider.getBlock("latest");
      if (!block) throw new LaunchMismatch();
      const at = { blockTag: block.number };
      const [authority, wrapped] = await Promise.all([
        core.signer(at),
        core.wrappedNative(at),
      ]);
      const requestId = checkCreation(
        health,
        req,
        signed,
        block.timestamp,
        authority,
        wrapped,
      );
      if (!editing.current || !scope || activeScope.current !== scope) return;
      const tx = await core.createToken(signed.createArgs, signed.signature, {
        value: 0n,
      });
      sent = true;
      const item = { hash: String(tx.hash), requestId, req };
      let saved = false;
      try {
        sessionStorage.setItem(scope, packLaunch(item));
        saved = true;
      } catch {
        /* Show the hash even if session storage is unavailable. */
      }
      if (activeScope.current !== scope) return;
      setRemembered(saved);
      setPending(item);
      await confirmCreated(item, provider, true);
    } catch (err) {
      if (sent) unresolved();
      else issue(err);
    } finally {
      setBusy(false);
    }
  }
  function link(raw: string, prefix: "" | "x.com/" | "t.me/") {
    try {
      return projectLinkInput(raw, prefix);
    } catch {
      throw Error(l("Check social links", "请检查社交链接"));
    }
  }
  const field = (
    label: string,
    v: string,
    change: (s: string) => void,
    suffix?: React.ReactNode,
  ) => (
    <label>
      {label}
      <div className="field">
        <input
          type="number"
          min="0"
          step="any"
          value={v}
          onChange={(e) => change(e.target.value)}
        />
        {suffix}
      </div>
    </label>
  );
  const group = (
    icon: React.ComponentProps<typeof Icon>["name"],
    title: string,
    subtitle: string,
    content: React.ReactNode,
    open = false,
  ) => (
    <details className="panel" open={open}>
      <summary>
        <span className="summaryIcon">
          <Icon name={icon} />
        </span>
        <span>
          {title}
          <small>{subtitle}</small>
        </span>
        <Icon name="chevron-down" />
      </summary>
      <div className="stack section">{content}</div>
    </details>
  );
  const review = () => {
    if (!walletAddr) return onConnect();
    try {
      link(website, "");
      link(twitter, "x.com/");
      link(telegram, "t.me/");
    } catch (e: any) {
      return notify(e.message, "err");
    }
    if (!name.trim() || !symbol.trim())
      return notify(
        l("Enter the name and symbol.", "请填写代币名称与代号。"),
        "err",
      );
    if (econ.error) return notify(econ.error, "err");
    if (
      ![
        maxSupply,
        saleAmount,
        fairPrice,
        raiseAmount,
        sealedPct,
        maxPerUserPct,
        commitSec,
        revealSec,
      ].every((x) => Number.isFinite(+x) && +x > 0) ||
      +sealedPct > 90 ||
      +maxPerUserPct > 100 ||
      +maxPerUserPct < 5 ||
      +sealedPct < 5 ||
      ![+commitSec, +revealSec].every(Number.isInteger) ||
      (zkEnabled && !allowRaw.trim())
    )
      return notify(
        l("Check rules, eligibility and durations", "请检查规则、资格与时长"),
        "err",
      );
    setChecking(true);
  };
  const image = (
    <Avatar
      token={{ symbol: symbol || "?", metadata: { image: logoPreview } }}
      size={48}
      chain
    />
  );
  if (pending)
    return (
      <div className="create" style={{ maxWidth: 540 }}>
        <section className="panel stack section" role="status">
          <h2>{l("Verify launch", "核对发射结果")}</h2>
          <h3 style={{ overflowWrap: "anywhere" }}>
            {pending.req.name} · {pending.req.symbol}
          </h3>
          <KV label={l("Creator", "发币人")}>
            {shortAddr(pending.req.caller)}
          </KV>
          <KV label={l("Network", "网络")}>{health?.network}</KV>
          <small>{l("Transaction hash", "交易哈希")}</small>
          <code style={{ overflowWrap: "anywhere" }}>{pending.hash}</code>
          <p>
            {remembered
              ? l(
                  "Reconnect the same account on this tab to check again after a refresh. Save the hash before closing.",
                  "刷新后在此标签页重新连接同一钱包，回到发币页即可查询。关闭前请保存交易哈希。",
                )
              : l(
                  "Save the hash now. This browser cannot remember it after refresh.",
                  "请立即保存交易哈希。当前浏览器刷新后无法找回。",
                )}
          </p>
          <button className="primary wide" disabled={busy} onClick={checkAgain}>
            {busy
              ? l("Waiting for receipt…", "等待链上确认…")
              : l("Check receipt", "查询回执")}
          </button>
          <button
            className="gray"
            disabled={busy}
            onClick={() => {
              if (
                window.confirm(
                  l(
                    "This only removes the reminder. It cannot cancel a transaction. Save the hash and check the result before submitting again. Remove reminder?",
                    "移除提醒不会取消链上交易。请先保存哈希并核实结果，避免重复发射。确认移除提醒？",
                  ),
                )
              )
                forgetLaunch(pending);
            }}
          >
            {l("Dismiss reminder", "移除提醒")}
          </button>
        </section>
      </div>
    );
  return (
    <div className="create">
      <div className="center">
        <h1>
          {l("Create a ", "创建")}
          <span className="violet">{l("token", "代币")}</span>
        </h1>
        <p>
          {l(
            "Launch on BNB Chain with a sealed round.",
            "在 BNB Chain 发起密封认购。",
          )}
        </p>
      </div>
      <div className="grid">
        <div className="stack">
          <div className="between">
            <h3>{l("Project", "项目资料")}</h3>
            {dirty && (
              <button className="mini gray" disabled={busy} onClick={() => setDiscard(true)}>
                {l("Clear draft", "清空草稿")}
              </button>
            )}
          </div>
          {discard && (
            <Dialog title={l("Clear draft?", "清空草稿？")} close={() => setDiscard(false)}>
              <p>{l(
                "This clears your project details, launch settings and allowlist from this page.",
                "将清空本页的项目资料、发行参数和白名单。",
              )}</p>
              <div className="row">
                <button className="gray expand" onClick={() => setDiscard(false)}>
                  {l("Keep editing", "继续编辑")}
                </button>
                <button className="primary expand" onClick={clearDraft}>
                  {l("Clear draft", "确认清空")}
                </button>
              </div>
            </Dialog>
          )}
          <div className="row">
            <label className="upload">
              {logoPreview ? image : <Icon name="upload" size={23} />}
              <small>Logo · ≤2 MB</small>
              <input
                type="file"
                hidden
                accept="image/png,image/jpeg,image/webp"
                onChange={(e) => handleLogoSelect(e)}
              />
            </label>
            <div className="stack expand">
              <div className="field">
                <input
                  value={name}
                  placeholder={l("Token name", "代币名称")}
                  maxLength={40}
                  onChange={(e) => setName(e.target.value)}
                />
                <small>{name.length}/40</small>
              </div>
              <div className="field">
                $
                <input
                  placeholder={l("Symbol", "代号")}
                  value={symbol}
                  maxLength={10}
                  onChange={(e) =>
                    setSymbol(
                      e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""),
                    )
                  }
                />
                <small>{symbol.length}/10</small>
              </div>
              <span className="btn gray">
                <Icon name="bnb" />
                BNB Chain <Icon name="lock-keyhole" size={13} />
              </span>
            </div>
          </div>
          {group(
            "globe",
            l("Description & social", "简介与社交媒体"),
            l("Cover, website, X and Telegram", "封面、官网、X、Telegram"),
            <>
              <textarea
                placeholder={l("Describe your project", "介绍你的项目")}
                maxLength={400}
                value={desc}
                onChange={(e) => setDesc(e.target.value)}
              />
              <label className="btn gray">
                <Icon name="image" />
                {l("Upload cover", "上传封面")}
                <input
                  type="file"
                  hidden
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(e) => handleLogoSelect(e, true)}
                />
              </label>
              <div className="field">
                <Icon name="globe" />
                https://
                <input
                  placeholder="yoursite.com"
                  value={website}
                  onChange={(e) => setWebsite(e.target.value)}
                />
              </div>
              <div className="field">
                <Icon name="xbrand" />
                x.com/
                <input
                  placeholder="username"
                  value={twitter}
                  onChange={(e) => setTwitter(e.target.value)}
                />
              </div>
              <div className="field">
                <Icon name="telegram" />
                t.me/
                <input
                  placeholder="channel"
                  value={telegram}
                  onChange={(e) => setTelegram(e.target.value)}
                />
              </div>
            </>,
          )}
          {group(
            "lock-keyhole",
            l("Sealed launch", "密封认购"),
            l("Deposit tiers · Settle on reveal", "标准押金 · 揭晓时成交"),
            <>
              <div className="launch-presets">
                {presets.map((preset, i) => (
                  <button
                    type="button"
                    key={i}
                    className={
                      timeline === describe(preset) ? "selected" : "gray"
                    }
                    aria-pressed={timeline === describe(preset)}
                    onClick={() => setWindows(preset)}
                  >
                    {describe(preset)}
                  </button>
                ))}
              </div>
              <div className="two">
                {active.map((w, i) => {
                  const label =
                    i === 0
                      ? l("Order window", "认购时长")
                      : l("Reveal window", "揭晓时长");
                  return (
                    <div key={i} className="launch-duration">
                      <label htmlFor={"window-" + i}>{label}</label>
                      <div className="field">
                        <input
                          id={"window-" + i}
                          inputMode="numeric"
                          maxLength={8}
                          value={w.value}
                          onChange={(e) =>
                            changeWindow(i, { value: e.target.value })
                          }
                        />
                        <select
                          aria-label={label + l(" unit", "单位")}
                          value={w.unit}
                          onChange={(e) =>
                            changeWindow(i, { unit: Number(e.target.value) })
                          }
                        >
                          {Object.entries(units).map(([key, name]) => (
                            <option key={key} value={key}>
                              {name}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  );
                })}
              </div>
              {validWindows ? (
                <div className="hint">
                  {l(
                    "Local estimate if confirmed now",
                    "按当前确认时间预估 · 本机时间",
                  )}
                  <KV label={l("Reveal opens", "开始揭晓")}>
                    {estimate(+commitSec)}
                  </KV>
                  <KV label={l("Trading opens", "公开交易")}>
                    {estimate(+commitSec + +revealSec)}
                  </KV>
                </div>
              ) : (
                <p className="error">
                  {l(
                    "Use a positive whole number for each window, up to 365 days.",
                    "各阶段时长需为正整数，最长 365 天。",
                  )}
                </p>
              )}
              <div className="two">
                {field(
                  l(
                    "Per participant / fixed tranche",
                    "个人上限占固定额度比例",
                  ),
                  maxPerUserPct,
                  setMaxPerUserPct,
                  "%",
                )}
                {field(
                  l("Fixed share of sale", "固定价占公售比例"),
                  sealedPct,
                  setSealedPct,
                  "%",
                )}
              </div>
              <b>{l("Who can participate?", "谁可以参与？")}</b>
              <div>
                {[l("Public", "公开"), l("ZK allowlist", "ZK 白名单")].map(
                  (v, i) => (
                    <button
                      key={i}
                      className={
                        "choice " + (zkEnabled === !!i ? "selected" : "")
                      }
                      onClick={() => setZkEnabled(!!i)}
                    >
                      <Icon
                        name={zkEnabled === !!i ? "circle-check" : "circle-dot"}
                      />
                      <span>
                        {v}
                        <small>
                          {i
                            ? l(
                                "Limit by eligible identity",
                                "按合资格身份限额",
                              )
                            : l("Limit by wallet", "按钱包限额")}
                        </small>
                      </span>
                    </button>
                  ),
                )}
              </div>
              {zkEnabled && (
                <>
                  <textarea
                    rows={4}
                    value={allowRaw}
                    placeholder={l(
                      "Poseidon identity commitments",
                      "身份承诺值",
                    )}
                    onChange={(e) => {
                      setAllowRaw(e.target.value);
                      setMerkleRoot(ethers.ZeroHash);
                      setLeafCount(0);
                    }}
                  />
                  <div className="tags">
                    <button
                      className="gray"
                      onClick={() =>
                        zkPass
                          ? appendCommitment(zkPass.commitmentDec)
                          : openVault()
                      }
                    >
                      {zkPass
                        ? l("Add my identity", "添加我的身份")
                        : l("Open vault to add identity", "打开保险库添加身份")}
                    </button>
                    <button
                      className="gray"
                      disabled={busy}
                      onClick={handleBuildMerkle}
                    >
                      {l("Build list", "生成名单")}
                    </button>
                    {health?.chainId === 31337 && (
                      <button onClick={handleAddDemoPeer}>
                        {l("Add test entry", "添加测试成员")}
                      </button>
                    )}
                  </div>
                  {leafCount > 0 && (
                    <small>
                      {leafCount} · {shortAddr(merkleRoot)}
                    </small>
                  )}
                </>
              )}
              <small>
                {l(
                  "Reveal order can affect fills above the fixed tranche.",
                  "超出固定价区间后，揭晓顺序会影响成交。",
                )}
              </small>
            </>,
            true,
          )}
          {group(
            "chart-pie",
            l("Supply & liquidity", "供应与流动性"),
            l("Sale, starting price and graduation", "公售、起价与毕业目标"),
            <div className="two">
              {field(l("Total supply", "总供应量"), maxSupply, setMaxSupply)}
              {field(l("Sale amount", "公售量"), saleAmount, setSaleAmount)}
              {field(
                l("Starting price", "起始单价"),
                fairPrice,
                setFairPrice,
                <Icon name="bnb" />,
              )}
              {field(
                l("Graduation target", "毕业目标"),
                raiseAmount,
                setRaiseAmount,
                <Icon name="bnb" />,
              )}
            </div>,
          )}
        </div>
        <aside className="side" id="action">
          <div className="panel">
            {cover && <img src={cover} className="cover" alt="" />}
            <div className="row">
              {image}
              <div>
                <h3 className="cut">{name || l("Token name", "代币名称")}</h3>
                <small>
                  {symbol || "TOKEN"} / <Bnb />
                </small>
              </div>
            </div>
            <p>{desc}</p>
            <div className="sep" />
            <KV label={l("Starting price", "起始单价")}>
              <Bnb>{fmtPrice(fairPrice)}</Bnb>
            </KV>
            <KV label={l("Fixed tranche", "固定价额度")}>
              <Bnb>{econ.fixedQuote}</Bnb>
            </KV>
            <KV label={l("Graduation", "毕业目标")}>
              <Bnb>{raiseAmount}</Bnb>
            </KV>
            <KV label={l("Personal limit", "个人上限")}>
              {econ.maxPerParticipant} {symbol}
            </KV>
            <KV label={l("Eligibility", "资格")}>
              {zkEnabled ? "ZK" : l("Public", "公开")}
            </KV>
            <KV label={l("Order / reveal", "认购 / 揭晓")}>{timeline}</KV>
            <div className="sep" />
            <Allocation
              supply={+maxSupply}
              sale={+saleAmount}
              fixed={+econ.sealedSupply}
              zh={zh}
            />
          </div>
          {econ.error && (
            <p className="notice" role="status">
              {econ.error}
            </p>
          )}
          <button className="wide primary" disabled={busy} onClick={review}>
            {busy
              ? "…"
              : walletAddr
                ? l("Review launch", "核对发射")
                : l("Connect to launch", "连接并发射")}
          </button>
        </aside>
      </div>
      {checking && (
        <Dialog
          title={l("Confirm launch", "确认发射")}
          close={() => setChecking(false)}
        >
          <h3>
            {name} · {symbol}
          </h3>
          <KV label={l("Creator", "发币人")}>{shortAddr(walletAddr)}</KV>
          <KV label={l("Network", "网络")}>{health?.network}</KV>
          <KV label={l("Supply / sale", "总量 / 公售")}>
            {maxSupply} / {saleAmount}
          </KV>
          <KV label={l("Launch fee / pre-buy", "发行费 / 预购")}>0 / 0 BNB</KV>
          <KV label={l("Target", "目标")}>
            <Bnb>{raiseAmount}</Bnb>
          </KV>
          <KV label={l("Access", "资格")}>
            {zkEnabled ? "ZK" : l("Public", "公开")}
          </KV>
          <KV label={l("Order / reveal", "认购 / 揭晓")}>{timeline}</KV>
          <KV label={l("Fixed-price supply", "固定价数量")}>
            {econ.sealedSupply} {symbol}
          </KV>
          <KV label={l("Starting price", "起始价")}>
            <Bnb>{fairPrice}</Bnb>
          </KV>
          <KV label={l("Participant cap", "个人累计上限")}>
            {econ.maxPerParticipant} {symbol}
          </KV>
          <p>
            {l(
              "Windows begin at confirmation. Orders fill in reveal order. Once the fixed tranche runs out, the price rises.",
              "认购从链上确认时开始。按揭晓顺序成交，固定价额度用完后沿曲线涨价。",
            )}
          </p>
          <p>{[website, twitter, telegram].filter(Boolean).join(" · ")}</p>
          <p>
            {l(
              "Sale proceeds seed liquidity at graduation. Verify fees in your wallet.",
              "募集款用于毕业组池。请在钱包内核对交易费用。",
            )}
          </p>
          <button
            className="primary wide"
            onClick={() => {
              setChecking(false);
              handleDeploy();
            }}
          >
            {l("Sign & launch", "签名发射")}
          </button>
        </Dialog>
      )}
    </div>
  );
}
