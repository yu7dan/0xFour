"use client";
import { durationSeconds } from "@/lib/terms";
import React, { useMemo, useRef, useState } from "react";
import { ethers } from "ethers";
import { DICT, Lang } from "@/lib/i18n";
import {
  HealthInfo,
  OPENFOUR_CORE_ABI,
  ZkIdentityPass,
  apiPost,
  fmtCompactNum,
  fmtPrice,
  friendlyError,
  getBrowserPoseidon,
  shortAddr,
  uploadLogoFile,
} from "@/lib/api";

import { Allocation, Avatar, Bnb, Dialog, Icon, KV } from "./UI";
interface Props {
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
  const [checking, setChecking] = useState(false);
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

  // Live economics & ZeroXFourPresetValidator pre-flight calculation
  const econ = useMemo(() => {
    const ms = parseFloat(maxSupply) || 0;
    const sa = parseFloat(saleAmount) || 0;
    const ra = parseFloat(raiseAmount) || 0;
    const fp = parseFloat(fairPrice) || 0;
    const sp = Math.min(90, Math.max(5, parseFloat(sealedPct) || 40));
    const mp = Math.min(100, Math.max(5, parseFloat(maxPerUserPct) || 50));

    const sealedSupply = Math.floor((sa * sp) / 100);
    const maxPerParticipant = Math.floor((sealedSupply * mp) / 100);
    const lpTokens = Math.max(0, ms - sa);
    const lpPct = ms > 0 ? (lpTokens / ms) * 100 : 0;

    const avgPrice = sa > 0 ? ra / sa : 0;
    const sealedQuote = sealedSupply * fp;
    const bondSupply = Math.max(1, sa - sealedSupply);
    const endPrice =
      bondSupply > 0 ? (2 * (ra - sealedQuote)) / bondSupply - fp : 0;
    const mult = fp > 0 && endPrice > fp ? endPrice / fp : 0;

    let error: string | null = null;
    if (!name.trim() || !symbol.trim())
      error =
        lang === "zh"
          ? "请填写代币名称与代号"
          : "Token name and symbol are required.";
    else if (sa <= 0 || ms <= 0 || sa >= ms)
      error =
        lang === "zh"
          ? "公售量必须小于总供应量（需预留 PCS V2 LP）"
          : "Sale supply must be strictly less than Max Supply (for PCS V2 LP reserve).";
    else if (maxPerParticipant < 100)
      error =
        lang === "zh"
          ? "个人上限不能低于最低购买量 100 枚。"
          : "The participant cap must cover the 100-token minimum.";
    else if (ra < 0.1)
      error =
        lang === "zh"
          ? "毕业募集目标至少为 0.1 BNB"
          : "Raise target must be at least 0.1 BNB.";
    else if (fp <= 0 || sealedQuote >= ra || endPrice <= fp) {
      error =
        lang === "zh"
          ? `固定价格须严格低于均价 (${fmtPrice(avgPrice)} BNB) 以形成上升曲线`
          : `Fair price must be strictly below average price (${fmtPrice(avgPrice)} BNB) for a rising bonding curve.`;
    }

    return {
      sealedSupply,
      maxPerParticipant,
      lpTokens,
      lpPct,
      avgPrice,
      endPrice,
      mult,
      error,
    };
  }, [
    maxSupply,
    saleAmount,
    raiseAmount,
    fairPrice,
    sealedPct,
    maxPerUserPct,
    name,
    symbol,
    lang,
  ]);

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
      notify(friendlyError(err, lang === "zh"), "err");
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
      const res = await apiPost<{ merkleRoot: string; leafCount: number }>(
        "/api/allowlist",
        { entries: allowRaw },
      );
      setMerkleRoot(res.merkleRoot);
      setLeafCount(res.leafCount);
      notify(
        `${t.merkleRootReady}: ${shortAddr(res.merkleRoot)} (${res.leafCount})`,
        "ok",
      );
    } catch (err: any) {
      notify(friendlyError(err, lang === "zh"), "err");
    } finally {
      setBusy(false);
    }
  }

  async function handleDeploy() {
    if (!health || econ.error) return;
    setBusy(true);
    try {
      const signer = await getSigner();
      const caller = await signer.getAddress();

      let root = ethers.ZeroHash;
      if (zkEnabled) {
        if (merkleRoot === ethers.ZeroHash) {
          const built = await apiPost<{
            merkleRoot: string;
            leafCount: number;
          }>("/api/allowlist", { entries: allowRaw });
          root = built.merkleRoot;
          setMerkleRoot(root);
          setLeafCount(built.leafCount);
        } else {
          root = merkleRoot;
        }
      }

      const metaRes = await apiPost<{ tokenUri: string }>("/api/metadata", {
        name,
        symbol,
        description: desc,
        image: logoUrl,
        cover,
        website: link(website, ""),
        twitter: link(twitter, "x.com/"),
        telegram: link(telegram, "t.me/"),
      });

      const signed = await apiPost<{
        coreAddress: string;
        createArgs: string;
        signature: string;
        value: string;
      }>("/api/create-sign", {
        caller,
        name,
        symbol,
        tokenUri: metaRes.tokenUri,
        maxSupply,
        saleAmount,
        raiseAmount,
        sealedSupplyCap: String(econ.sealedSupply),
        fairPrice,
        maxPurchase: saleAmount,
        maxBuyAmount: saleAmount,
        commitDuration: Number(commitSec),
        revealDuration: Number(revealSec),
        zkMerkleRoot: root,
        maxPerParticipant: String(econ.maxPerParticipant),
      });

      if (
        signed.coreAddress.toLowerCase() !== health.addresses.core.toLowerCase()
      )
        throw Error("Unexpected deployment address");
      const core = new ethers.Contract(
        signed.coreAddress,
        OPENFOUR_CORE_ABI,
        signer,
      );
      const tx = await core.createToken(signed.createArgs, signed.signature, {
        value: BigInt(signed.value),
      });
      const receipt = await tx.wait();
      const topic = ethers.id(
        "TokenCreated(uint256,uint256,address,address,string,string,uint256,uint256,uint256,uint256,address,address,address,address,address,address,address,string,uint256,bytes)",
      );
      const created = receipt.logs.find(
        (v: ethers.Log) => v.topics[0] === topic,
      )?.topics[3];
      notify(`${t.toastDeployed} ($${symbol.toUpperCase()})`, "ok");
      await onDeployed(
        created ? ethers.getAddress(ethers.dataSlice(created, 12)) : undefined,
      );
    } catch (err: any) {
      notify(friendlyError(err, lang === "zh"), "err");
    } finally {
      setBusy(false);
    }
  }

  function link(s: string, prefix: string) {
    if (!s.trim()) return "";
    const val = s
      .trim()
      .replace(/^https?:\/\//i, "")
      .replace(/^@/, "");
    const url = new URL(
      "https://" + (val.startsWith(prefix) ? "" : prefix) + val,
    );
    if (
      !url.hostname.includes(".") ||
      url.username ||
      url.password ||
      (prefix && url.hostname !== prefix.slice(0, -1))
    )
      throw Error(l("Check social links", "请检查社交链接"));
    return url.href;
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
          <h3>{l("Project", "项目资料")}</h3>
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
              <Bnb>{fmtPrice(econ.sealedSupply * +fairPrice)}</Bnb>
            </KV>
            <KV label={l("Graduation", "毕业目标")}>
              <Bnb>{raiseAmount}</Bnb>
            </KV>
            <KV label={l("Personal limit", "个人上限")}>
              {fmtCompactNum(econ.maxPerParticipant)} {symbol}
            </KV>
            <KV label={l("Eligibility", "资格")}>
              {zkEnabled ? "ZK" : l("Public", "公开")}
            </KV>
            <KV label={l("Order / reveal", "认购 / 揭晓")}>{timeline}</KV>
            <div className="sep" />
            <Allocation
              supply={+maxSupply}
              sale={+saleAmount}
              fixed={econ.sealedSupply}
              zh={zh}
            />
          </div>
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
          <KV label={l("Target", "目标")}>
            <Bnb>{raiseAmount}</Bnb>
          </KV>
          <KV label={l("Access", "资格")}>
            {zkEnabled ? "ZK" : l("Public", "公开")}
          </KV>
          <KV label={l("Order / reveal", "认购 / 揭晓")}>{timeline}</KV>
          <KV label={l("Fixed-price supply", "固定价数量")}>
            {fmtCompactNum(econ.sealedSupply)} {symbol}
          </KV>
          <KV label={l("Starting price", "起始价")}>
            <Bnb>{fairPrice}</Bnb>
          </KV>
          <KV label={l("Participant cap", "个人累计上限")}>
            {fmtCompactNum(econ.maxPerParticipant)} {symbol}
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
