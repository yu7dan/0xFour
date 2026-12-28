import React, { useMemo, useState } from "react";
import { formatEther, type Address } from "viem";
import { DEFAULT_PLANS, TESTNET_PLANS, type Plan, type SDK } from "@0xfour/sdk";
import {
  API_BASE,
  apiGet,
  apiPost,
  uploadLogoFile,
  type ServiceHealth,
  type TokenMetadata,
} from "../lib/marketApi.js";
import { Bnb, Icon, KV } from "./UI.js";

interface LaunchPresetOption {
  plan: Plan;
  defaultCapWei: bigint;
  titleEn: string;
  titleZh: string;
  badgeEn?: string;
  badgeZh?: string;
  descEn: string;
  descZh: string;
}

const PRESET_OPTIONS: readonly LaunchPresetOption[] = [
  {
    plan: TESTNET_PLANS[0]!, // testnet-partial-001
    defaultCapWei: 12_000_000_000_000_000n, // 0.012 BNB
    titleEn: "Testnet Fair Launch (Partial Fill)",
    titleZh: "测试网标准档（内盘交易）",
    badgeEn: "Recommended",
    badgeZh: "推荐",
    descEn: "0.01 BNB/ticket · 3 min window · 0.05 BNB curve target · 0.012 BNB cap (3 tickets -> uniform fill + OpenFour trading)",
    descZh: "0.01 BNB/票 · 3 分钟认购 · 0.05 BNB 曲线目标 · 0.012 BNB 结算上限（3 票成团后自动转入内盘买卖）",
  },
  {
    plan: TESTNET_PLANS[1]!, // testnet-grad-001
    defaultCapWei: 30_000_000_000_000_000n, // 0.03 BNB
    titleEn: "Testnet Instant Graduation (PCS V2)",
    titleZh: "测试网毕业档（3 票直通 PCS）",
    badgeEn: "Auto-Graduate",
    badgeZh: "自动毕业",
    descEn: "0.01 BNB/ticket · 3 min window · 0.015 BNB curve target · 0.03 BNB cap (3 tickets -> atomic PCS V2 graduation)",
    descZh: "0.01 BNB/票 · 3 分钟认购 · 0.015 BNB 曲线目标 · 0.03 BNB 上限（3 票满额即单笔自动毕业至 PancakeSwap V2）",
  },
  {
    plan: DEFAULT_PLANS[0]!, // micro-001
    defaultCapWei: 30_000_000_000_000_000n,
    titleEn: "Micro Launch (0.01 BNB)",
    titleZh: "轻量发射（0.01 BNB/票）",
    descEn: "0.01 BNB/ticket · 5 min window · 1.0 BNB curve target · up to 256 tickets",
    descZh: "0.01 BNB/票 · 5 分钟认购 · 1.0 BNB 曲线目标 · 上限 256 票",
  },
  {
    plan: DEFAULT_PLANS[1]!, // standard-005
    defaultCapWei: 150_000_000_000_000_000n,
    titleEn: "Standard Launch (0.05 BNB)",
    titleZh: "社区标准发射（0.05 BNB/票）",
    descEn: "0.05 BNB/ticket · 10 min window · 2.0 BNB curve target · up to 256 tickets",
    descZh: "0.05 BNB/票 · 10 分钟认购 · 2.0 BNB 曲线目标 · 上限 256 票",
  },
];

function normalizeHttps(raw: string): string {
  const s = raw.trim();
  if (!s) return "";
  if (/^https?:\/\//i.test(s)) return s;
  return `https://${s}`;
}

function isLoopbackHost(hostname: string): boolean {
  return hostname === "127.0.0.1" || hostname === "localhost";
}

/**
 * Strictly validates that `tokenUri` returned by `/api/metadata` matches the single canonical
 * expected origin and exact `/api/metadata/<24hex>.json` path (no extra segments, query, or hash).
 * Supports both public same-origin HTTPS and local Vite dev proxy (`localhost:3000` -> `127.0.0.1:8787`).
 */
export function validatePublishedMetadataUri(
  tokenUri: string,
  opts: { apiBase: string; pageOrigin: string; healthPublicBase?: string }
): string {
  let parsedUri: URL;
  let expectedOrigin: string;
  try {
    parsedUri = new URL(tokenUri);
    if (opts.apiBase) {
      expectedOrigin = new URL(opts.apiBase, opts.pageOrigin).origin;
    } else if (opts.healthPublicBase) {
      const pageUrl = new URL(opts.pageOrigin);
      const healthUrl = new URL(opts.healthPublicBase);
      expectedOrigin =
        isLoopbackHost(pageUrl.hostname) && isLoopbackHost(healthUrl.hostname)
          ? healthUrl.origin
          : pageUrl.origin;
    } else {
      expectedOrigin = new URL(opts.pageOrigin).origin;
    }
  } catch {
    throw new Error("invalid_metadata_uri");
  }

  if (
    parsedUri.origin !== expectedOrigin ||
    !/^\/api\/metadata\/[a-f0-9]{24}\.json$/.test(parsedUri.pathname) ||
    parsedUri.search !== "" ||
    parsedUri.hash !== ""
  ) {
    throw new Error("metadata_uri_origin_or_path_mismatch");
  }
  return parsedUri.pathname;
}

export function LaunchStudio({
  sdk,
  health,
  walletAddr,
  onConnect,
  onDeployed,
  zh,
  notify,
}: {
  sdk: SDK;
  health: ServiceHealth | null;
  walletAddr: Address | null;
  onConnect: () => void;
  onDeployed: (token: Address) => Promise<void>;
  zh: boolean;
  notify: (msg: string, tone?: "ok" | "err") => void;
}) {
  const l = (en: string, cn: string) => (zh ? cn : en);

  const [logoUrl, setLogoUrl] = useState("");
  const [logoMeta, setLogoMeta] = useState<{ width: number; height: number } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  const [name, setName] = useState("");
  const [symbol, setSymbol] = useState("");
  const [description, setDescription] = useState("");
  const [website, setWebsite] = useState("");
  const [twitter, setTwitter] = useState("");
  const [telegram, setTelegram] = useState("");
  const [presetId, setPresetId] = useState(PRESET_OPTIONS[0]!.plan.planId);
  const [showLinks, setShowLinks] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [busy, setBusy] = useState(false);
  const [stageText, setStageText] = useState("");

  const activePreset = useMemo(
    () => PRESET_OPTIONS.find((p) => p.plan.planId === presetId) ?? PRESET_OPTIONS[0]!,
    [presetId]
  );

  const endTimeLabel = useMemo(() => {
    const endMs = Date.now() + Number(activePreset.plan.windowSeconds) * 1000;
    return new Date(endMs).toLocaleTimeString(zh ? "zh-CN" : "en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  }, [activePreset, zh]);

  async function processFile(file: File) {
    if (!file.type.startsWith("image/")) {
      notify(l("Please choose a PNG, JPEG, or WebP image.", "请选择 PNG / JPG / WebP 图片文件。"), "err");
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      notify(l("Image must be 2MB or smaller.", "图片体积不能超过 2MB。"), "err");
      return;
    }
    setUploading(true);
    try {
      const up = await uploadLogoFile(file);
      setLogoUrl(up.url);
      setLogoMeta({ width: up.width, height: up.height });
      notify(l("Logo uploaded and EXIF stripped.", "Logo 上传成功（已自动剥离 EXIF 信息）。"), "ok");
    } catch (err) {
      notify(err instanceof Error ? err.message : l("Upload failed", "图片上传失败"), "err");
    } finally {
      setUploading(false);
    }
  }

  async function handleDeploy(e: React.FormEvent) {
    e.preventDefault();
    if (!walletAddr) {
      onConnect();
      return;
    }
    const cleanName = name.trim();
    const cleanSymbol = symbol.trim().toUpperCase();
    const cleanDesc = description.trim();
    if (!logoUrl) {
      notify(l("Please upload a token logo image first.", "请先上传代币 Logo 图片。"), "err");
      return;
    }
    if (!cleanName || !cleanSymbol) {
      notify(l("Token name and ticker symbol are required.", "请填写代币名称与代码。"), "err");
      return;
    }

    setBusy(true);
    try {
      setStageText(l("Publishing immutable metadata...", "正在生成不可篡改元数据..."));
      const metaReq = {
        name: cleanName,
        symbol: cleanSymbol,
        description: cleanDesc,
        image: logoUrl,
        website: normalizeHttps(website),
        twitter: normalizeHttps(twitter),
        telegram: normalizeHttps(telegram),
      };
      const pub = await apiPost<{ tokenUri: string; metadata: TokenMetadata }>("/api/metadata", metaReq);

      // Strict canonical origin + path validation & mandatory read-back verification before wallet signature
      let metaPath: string;
      try {
        metaPath = validatePublishedMetadataUri(pub.tokenUri, {
          apiBase: API_BASE,
          pageOrigin: window.location.origin,
          healthPublicBase: health?.publicBase,
        });
      } catch {
        throw new Error(l("Unexpected metadata URI returned by server.", "服务端返回的元数据 URI 路径或域名不符合规范，已中止签名。"));
      }
      const verified = await apiGet<TokenMetadata>(metaPath);
      if (
        verified.image !== logoUrl ||
        verified.name !== cleanName ||
        verified.symbol.toUpperCase() !== cleanSymbol
      ) {
        throw new Error(l("Metadata verification mismatch.", "元数据回读核对不一致，已中止签名。"));
      }

      setStageText(l("Requesting issuer signature & wallet confirmation...", "正在请求发行签名并唤起钱包确认..."));
      const created = await sdk.create(
        {
          name: cleanName,
          symbol: cleanSymbol,
          iconURI: pub.tokenUri,
          planId: activePreset.plan.planId,
          capWei: activePreset.defaultCapWei,
        },
        {
          onProgress: (st) => {
            if (st === "signing") setStageText(l("Sign createToken in your wallet...", "请在钱包中确认创建交易..."));
            if (st === "broadcast") setStageText(l("Transaction broadcast — waiting for confirmations...", "交易已广播，等待链上确认..."));
            if (st === "confirming") setStageText(l("Confirming on BSC Testnet (3 blocks)...", "正在等待 BSC Testnet 确认..."));
          },
        }
      );

      notify(
        l(`Launched $${cleanSymbol}! Opening launch room...`, `🎉 $${cleanSymbol} 创建成功！正在进入发射房间...`),
        "ok"
      );
      await onDeployed(created.token);
    } catch (err) {
      notify(err instanceof Error ? err.message : l("Token creation failed", "发币失败"), "err");
    } finally {
      setBusy(false);
      setStageText("");
    }
  }

  return (
    <div className="legacy-columns" style={{ "--columns": "minmax(0, 1.35fr) minmax(300px, 0.85fr)", gap: 20, alignItems: "start" } as React.CSSProperties}>
      <form className="stack" style={{ gap: 16 }} onSubmit={handleDeploy}>
        <div className="panel">
          <div className="between" style={{ marginBottom: 14 }}>
            <div>
              <h2>{l("Create a Private Fair Launch Token", "发起隐私公平发射代币")}</h2>
              <p style={{ margin: "4px 0 0" }}>
                {l(
                  "Upload a logo, name your token, and pick a launch preset. Creators never need a claim voucher.",
                  "上传 Logo、填写名称与简介、选一档隐私发射规则即可一键发币。发币过程完全无需领币券。"
                )}
              </p>
            </div>
            <span className="pill sealed">01 · {l("Identity", "代币身份")}</span>
          </div>

          <div className="legacy-columns" style={{ "--columns": "148px minmax(0, 1fr)", gap: 16, alignItems: "start" } as React.CSSProperties}>
            <label
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                const f = e.dataTransfer.files?.[0];
                if (f) void processFile(f);
              }}
              style={{
                width: 148,
                height: 148,
                borderRadius: 14,
                border: `1.5px dashed ${dragOver ? "var(--accent)" : "var(--line)"}`,
                background: dragOver ? "var(--tint)" : "var(--soft)",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                textAlign: "center",
                cursor: "pointer",
                position: "relative",
                overflow: "hidden",
                padding: 10,
              }}
            >
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                style={{ display: "none" }}
                disabled={uploading || busy}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void processFile(f);
                }}
              />
              {logoUrl ? (
                <img
                  src={logoUrl}
                  alt="Token logo"
                  style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" }}
                />
              ) : (
                <>
                  <Icon name="upload" size={22} />
                  <b style={{ fontSize: 12.5, marginTop: 6 }}>
                    {uploading ? l("Uploading...", "上传中...") : l("Drop or choose logo", "拖放或选择 Logo")}
                  </b>
                  <small style={{ fontSize: 11, marginTop: 3 }}>PNG/JPG/WebP ≤ 2MB</small>
                </>
              )}
            </label>

            <div className="stack" style={{ gap: 12 }}>
              <div className="legacy-columns" style={{ "--columns": "1fr 1fr", gap: 10 } as React.CSSProperties}>
                <div>
                  <label style={{ display: "block", marginBottom: 5 }}>
                    {l("Token Name *", "代币名称 *")}
                  </label>
                  <input
                    maxLength={32}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={l("e.g. Four Phantom", "例如：Four Phantom")}
                    required
                  />
                </div>
                <div>
                  <label style={{ display: "block", marginBottom: 5 }}>
                    {l("Ticker Symbol *", "代币代码 *")}
                  </label>
                  <input
                    maxLength={12}
                    value={symbol}
                    onChange={(e) => setSymbol(e.target.value.toUpperCase())}
                    placeholder={l("e.g. FOURP", "例如：FOURP")}
                    required
                  />
                </div>
              </div>

              <div>
                <div className="between" style={{ marginBottom: 5 }}>
                  <label>{l("Description", "简介描述")}</label>
                  <small>{description.length} / 200</small>
                </div>
                <textarea
                  rows={3}
                  maxLength={200}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder={l(
                    "Describe your token idea or community meme...",
                    "一句话介绍你的代币理念或社区故事..."
                  )}
                />
              </div>
            </div>
          </div>

          <div style={{ marginTop: 14, paddingTop: 12, borderTop: "1px solid var(--line)" }}>
            <button type="button" className="gray mini" onClick={() => setShowLinks((v) => !v)}>
              <Icon name="globe" size={13} />
              {showLinks
                ? l("Hide social links", "收起社交链接")
                : l("Add social links (optional: Website / X / Telegram)", "添加社交链接（选填：官网 / X / Telegram）")}
            </button>
            {showLinks && (
              <div className="legacy-columns" style={{ "--columns": "repeat(3, 1fr)", gap: 10, marginTop: 10 } as React.CSSProperties}>
                <input
                  value={website}
                  onChange={(e) => setWebsite(e.target.value)}
                  placeholder="https://website..."
                />
                <input
                  value={twitter}
                  onChange={(e) => setTwitter(e.target.value)}
                  placeholder="https://x.com/..."
                />
                <input
                  value={telegram}
                  onChange={(e) => setTelegram(e.target.value)}
                  placeholder="https://t.me/..."
                />
              </div>
            )}
          </div>
        </div>

        <div className="panel">
          <div className="between" style={{ marginBottom: 12 }}>
            <h3>{l("Privacy Fair Launch Preset", "隐私公平发射档位")}</h3>
            <span className="pill sealed">02 · {l("Rules", "规则")}</span>
          </div>

          <div className="legacy-columns" style={{ "--columns": "1fr 1fr", gap: 10 } as React.CSSProperties}>
            {PRESET_OPTIONS.map((opt) => {
              const active = opt.plan.planId === presetId;
              return (
                <button
                  key={opt.plan.planId}
                  type="button"
                  onClick={() => setPresetId(opt.plan.planId)}
                  style={{
                    textAlign: "left",
                    display: "block",
                    padding: 14,
                    borderRadius: 12,
                    border: `1.5px solid ${active ? "var(--accent)" : "var(--line)"}`,
                    background: active ? "var(--tint)" : "var(--soft)",
                    whiteSpace: "normal",
                  }}
                >
                  <div className="between" style={{ marginBottom: 4 }}>
                    <b>{zh ? opt.titleZh : opt.titleEn}</b>
                    {opt.badgeEn && (
                      <span className="pill live">{zh ? opt.badgeZh : opt.badgeEn}</span>
                    )}
                  </div>
                  <div style={{ fontSize: 15, fontWeight: 700, color: "var(--accent)", marginBottom: 4 }}>
                    {formatEther(opt.plan.d)} BNB / {l("ticket", "票")}
                  </div>
                  <small style={{ display: "block", lineHeight: 1.45 }}>
                    {zh ? opt.descZh : opt.descEn}
                  </small>
                </button>
              );
            })}
          </div>

          <div style={{ marginTop: 12 }}>
            <button type="button" className="gray mini" onClick={() => setShowAdvanced((v) => !v)}>
              {showAdvanced ? l("Hide verified parameters", "收起校验参数") : l("Inspect verified preset parameters", "查看经校验的预设参数")}
            </button>
            {showAdvanced && (
              <div style={{ marginTop: 10, padding: 12, borderRadius: 10, background: "var(--soft)" }}>
                <KV label={l("Settlement budget cap", "单笔结算预算上限")}>
                  <Bnb>{formatEther(activePreset.defaultCapWei)}</Bnb>
                </KV>
                <KV label={l("Curve graduation raise target", "内盘毕业募集目标")}>
                  <Bnb>{formatEther(activePreset.plan.raiseAmount)}</Bnb>
                </KV>
                <KV label={l("Minimum participants", "最低成团票数")}>3 {l("tickets (else 100% refund)", "票（不足自动取消全退）")}</KV>
                <KV label={l("Pre-buy / anti-sniper", "预买与防抢跑")}>
                  {l("0 pre-buy · External curve buys locked until settlement", "禁止预买 · 认购期链上锁定防夹子")}
                </KV>
              </div>
            )}
          </div>
        </div>
      </form>

      {/* Right sticky card preview + pre-sign confirmation */}
      <aside className="panel" style={{ position: "sticky", top: 84 }}>
        <div className="between" style={{ marginBottom: 12 }}>
          <small style={{ textTransform: "uppercase", letterSpacing: "0.06em" }}>
            {l("Live Market Preview", "广场卡片实时预览")}
          </small>
          <span className="pill sealed">{l("Private Launch", "隐私发射")}</span>
        </div>

        <div className="tile" style={{ cursor: "default", marginBottom: 14 }}>
          <div className="between">
            <span className="asset">
              <span className="avatar" style={{ width: 44, height: 44 }}>
                {logoUrl ? (
                  <img className="avatarImg" src={logoUrl} alt="" />
                ) : (
                  (symbol.trim() || "0x").slice(0, 2).toUpperCase()
                )}
                <Icon name="bnb" size={14} />
              </span>
              <span className="resize">
                <b className="cut">{symbol.trim() || "SYMBOL"}</b>
                <small className="cut">{name.trim() || l("Your token name", "你的代币名称")}</small>
              </span>
            </span>
            <span className="pill sealed">{l("Open", "认购中")}</span>
          </div>
          <p style={{ fontSize: 12.5, margin: "10px 0 0" }}>
            {description.trim() ||
              l("Your token description appears on the launchpad card.", "填写的简介会直接展示在广场和发射房间。")}
          </p>
          {logoMeta && (
            <small style={{ display: "block", marginTop: 6 }}>
              {l("Sanitized image", "已去 EXIF 图片")}: {logoMeta.width}×{logoMeta.height}
            </small>
          )}
        </div>

        <KV label={l("Quote asset", "募集币种")}>BNB (BSC Testnet)</KV>
        <KV label={l("Ticket price", "单票面额")}>
          <Bnb>{formatEther(activePreset.plan.d)}</Bnb>
        </KV>
        <KV label={l("Estimated window close", "预计关窗结算")}>
          {endTimeLabel} ({Number(activePreset.plan.windowSeconds) / 60}m)
        </KV>
        <KV label={l("Creation fee", "创建服务费")}>0 BNB (+ gas)</KV>
        <KV label={l("Oversubscription", "超额认购处理")}>
          {l("Equal pro-rata refund", "等比例原路退回原钱包")}
        </KV>
        <KV label={l("Issuer service", "发行签名服务")}>
          {health?.issuerEnabled ? (
            <span className="up">{l("Online", "在线")}</span>
          ) : (
            <span className="down">{l("Offline", "离线")}</span>
          )}
        </KV>

        {stageText && (
          <div style={{ marginTop: 10, padding: 10, borderRadius: 10, background: "var(--tint)", color: "var(--accent)", fontSize: 12.5 }}>
            {stageText}
          </div>
        )}

        <button
          type="button"
          className="primary wide"
          disabled={busy || uploading}
          onClick={(e) => void handleDeploy(e)}
        >
          <Icon name="rocket" />
          {!walletAddr
            ? l("Connect wallet to launch", "连接钱包发起发射")
            : busy
              ? l("Deploying on BSC Testnet...", "正在 BSC Testnet 创建中...")
              : l("Create & Launch on BSC Testnet", "签名创建并发起隐私发射")}
        </button>

        <small style={{ display: "block", marginTop: 10, lineHeight: 1.5 }}>
          {l(
            "Public on-chain: token metadata, ticket count, uniform settlement price. Private: which deposit ticket is claimed to a fresh 0-BNB address.",
            "链上公开：代币信息、参与总票数与统一成交均价；链上保密：领币时隐藏消耗的原始认购票。"
          )}
        </small>
      </aside>
    </div>
  );
}
