import { reviewMode } from "../lib/review.js";
import { useEffect, useRef, useState } from "react";
import { formatEther, getAddress, isAddress, parseEther, toHex, type Hex } from "viem";
import { reader, checkAccount, prepareCreation, OrderError, type CreationReview } from "../lib/orders.js";
import {
  sameFees,
  needsFunding,
  creationCall,
  firstDraftError,
  validateDraft,
  IssueError,
  loginMessage,
  type Draft,
  type Terms,
} from "../lib/issue.js";
import { openCreationCall, sameOpenSettings, type OpenIssueTerms } from "../lib/openIssue.js";
import { useTradingAccount, stateLabel } from "./TradingAccount.js";
import { Icon } from "./UI.js";
import { LaunchSuccess, MyLaunches } from "./LaunchResults.js";
import { LaunchWallet, type CreatorSelection } from "./LaunchWallet.js";
import { IssueFunding } from "./Assets.js";
import { ReceiptRecovery } from "./ReceiptRecovery.js";

import { IssueModes, TaxControls, SocialFields, ModeSummary } from "./IssueSettings.js";
import { draftFields, draftKey, type IssueEngine } from "../lib/issueDraft.ts";
import { taxProblem, taxPayload } from "../lib/launchSettings.js";
import { usePublicDestination } from "./PublicDestination.js";
const initial: Draft = {
  label: "Meme",
  tax: null,
  feePlan: false,
  deboxUrl: "",
  name: "",
  symbol: "",
  desc: "",
  webUrl: "",
  twitterUrl: "",
  telegramUrl: "",
  logo: "",
  preSale: "0",
};
async function api<T>(suffix: string, signal: AbortSignal, body?: object): Promise<T> {
  const res = await fetch("/api/spot/issue" + suffix, {
    method: body ? "POST" : "GET",
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(55000)]),
    ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const json = await res.json();
  if (!res.ok) throw new IssueError(json.error || "官方接口暂时不可用。");
  return json;
}
async function crop(file: File) {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 5 * 1024 * 1024)
    throw Error();
  const bmp = await createImageBitmap(file);
  try {
    const side = Math.min(bmp.width, bmp.height);
    if (side < 64 || Math.max(bmp.width, bmp.height) > 8192) throw Error();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = Math.min(512, side);
    canvas
      .getContext("2d")!
      .drawImage(
        bmp,
        (bmp.width - side) / 2,
        (bmp.height - side) / 2,
        side,
        side,
        0,
        0,
        canvas.width,
        canvas.height,
      );
    return canvas.toDataURL("image/png");
  } finally {
    bmp.close();
  }
}
type Workspace = { draft: Draft; engine: IssueEngine; submitted?: { hash: string; draft: Draft } };
type StudioProps = { active: boolean; openLogin?: () => void };
export function IssueStudio({ active, openLogin }: StudioProps) {
  const { member } = useTradingAccount();
  const workspaces = useRef(new Map<string, Workspace>());
  useEffect(() => {
    if (!member) workspaces.current.clear();
  }, [member]);
  return (
    <LaunchWallet active={active} openLogin={openLogin}>
      {(creator) => (
        <Editor key={creator.address ?? "guest"} active={active} openLogin={openLogin} creator={creator}
          workspaces={workspaces.current} />
      )}
    </LaunchWallet>
  );
}

function Editor({ active, creator, openLogin, workspaces }: StudioProps & {
  creator: CreatorSelection; workspaces: Map<string, Workspace>;
}) {
  const { session: wallet, member, sign, withWallet, signing, activities: rows, history, accountWallets = [], message } =
    useTradingAccount();
  const session = wallet && wallet.account === creator.address && wallet.kind === "embedded" ? wallet : null;
  const activities = session ? rows : [];
  const storageKey = draftKey(session?.account);
  const saved = workspaces.get(storageKey);
  const [draft, update] = useState(saved?.draft ?? initial);
  const [engine, chooseEngine] = useState<IssueEngine>(saved?.engine ?? "Classic");
  const [submitted, setSubmitted] = useState(saved?.submitted);
  const [sharedConsent, consent] = useState(false);
  const [showLaunches, viewLaunches] = useState(false);
  const [balanceVersion, refreshBalance] = useState(0);
  const accepted = !creator.shared || sharedConsent;
  useEffect(() => {
    if (draft !== initial || engine !== "Classic" || submitted) workspaces.set(storageKey, { draft, engine, submitted });
    else workspaces.delete(storageKey);
  }, [workspaces, storageKey, draft, engine, submitted]);
  const [hasCopy, setCopy] = useState(false);
  const [guestCopy, setGuestCopy] = useState(false);
  const [copyNote, notifyCopy] = useState("");
  useEffect(() => {
    notifyCopy("");
    try {
      setCopy(!!sessionStorage.getItem(storageKey));
      setGuestCopy(!!session && (workspaces.has(draftKey()) || !!sessionStorage.getItem(draftKey())));
    } catch {
      setCopy(false);
      setGuestCopy(!!session && workspaces.has(draftKey()));
    }
  }, [storageKey]);
  const [plan, setPlan] = useState<Terms | OpenIssueTerms>();
  const [termsError, setTermsError] = useState("");
  const [revision, reload] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, stage] = useState("");
  const [error, warn] = useState("");
  const [review, setReview] = useState<CreationReview>();
  const [balance, setBalance] = useState<bigint>();
  const [now, clock] = useState(Date.now);
  const ttl = review ? Math.max(0, Math.ceil((review.created + 30000 - now) / 1000)) : 0;
  const [trackedHash, setTrackedHash] = useState(submitted?.hash ?? "");
  const [acknowledged, acknowledge] = useState<string[]>([]);
  const request = useRef<AbortController | null>(null);
  const logoId = useRef(0);
  const open = engine === "OpenFour";
  const selectedDraft = open ? { ...draft, tax: null } : draft;
  const terms = plan && !("presetId" in plan) ? plan : undefined;
  const openTerms = plan && "presetId" in plan ? plan : undefined;
  const createFee = openTerms ? parseEther(openTerms.createFee) : 0n;
  const taxError = selectedDraft.tax && taxProblem(selectedDraft.tax);
  const royalty = usePublicDestination(session?.account, "tax",
    selectedDraft.tax?.recipientRate ? selectedDraft.tax.recipientAddress : "", accountWallets);
  const pendingCreate = activities.find((a) => a.action === "create" && a.status === "pending");
  const unresolved = activities.find(
    (a) => a.action === "create" && a.status === "unverified" && !acknowledged.includes(a.hash),
  );
  const recent = activities.find((a) => a.action === "create" && a.status === "confirmed" && a.token);
  const receipt =
    pendingCreate ?? activities.find((a) => a.action === "create" && a.hash === trackedHash &&
      a.status !== "review" && a.status !== "replaced") ?? unresolved;
  const shownEngine = receipt ? (receipt.source ?? "Classic") : engine;
  const funding = needsFunding(balance, draft.preSale, createFee);
  const confirmed = receipt?.status === "confirmed" && isAddress(receipt.token);
  const disabled = creator.busy || signing;
  const paused = activities.find((a) => a.action === "create" && a.status === "review");
  useEffect(() => {
    setBalance(undefined);
    if (!active || !session) return;
    const wallet = session;
    let alive = true,
      timer: number;
    async function refresh() {
      try {
        const next = await reader(wallet).getBalance({ address: wallet.account });
        if (alive) setBalance(next);
      } catch {
        if (alive) setBalance(undefined);
      }
      if (alive) timer = window.setTimeout(refresh, 15000);
    }
    void refresh();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [active, session, balanceVersion]);
  useEffect(() => {
    if (!review) return;
    const timer = setInterval(() => clock(Date.now()), 500);
    return () => clearInterval(timer);
  }, [review]);
  const locked = creator.busy || !!busy || !!review || receipt?.status === "pending" || receipt?.status === "unverified";
  useEffect(() => {
    const ctrl = new AbortController();
    setLoading(true);
    setPlan(undefined);
    setTermsError("");
    api<Terms | OpenIssueTerms>(open ? "/openfour" : "", ctrl.signal)
      .then((data) => {
        if (!ctrl.signal.aborted) setPlan(data);
      })
      .catch((error: unknown) => {
        if (!ctrl.signal.aborted)
          setTermsError(error instanceof IssueError ? error.message : "暂时无法读取发行模板。");
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });
    return () => ctrl.abort();
  }, [revision, open]);
  useEffect(() => {
    stage("");
    setReview(undefined);
    return () => {
      request.current?.abort();
      logoId.current++;
    };
  }, [session]);
  useEffect(() => {
    if (pendingCreate && pendingCreate.hash !== trackedHash) {
      setTrackedHash(pendingCreate.hash);
    }
  }, [pendingCreate, trackedHash]);
  useEffect(() => {
    if (!active && !signing) {
      request.current?.abort();
      setReview(undefined);
      stage("");
    }
  }, [active, signing]);
  function manageDraft(action: "save" | "restore" | "remove" | "guest") {
    if (locked || receipt) return;
    try {
      if (action === "remove") {
        sessionStorage.removeItem(storageKey);
        setCopy(false);
        notifyCopy("已删除暂存副本，当前表单保持不变。");
      } else if (action === "save") {
        if (taxError) return notifyCopy(taxError);
        sessionStorage.setItem(storageKey, JSON.stringify(draftFields(engine, selectedDraft)));
        setCopy(true);
        notifyCopy("已在此标签页暂存，刷新后可手动恢复。");
      } else {
        const guest = action === "guest" && workspaces.get(draftKey());
        const raw = guest || JSON.parse(sessionStorage.getItem(action === "guest" ? draftKey() : storageKey) ?? "null");
        const saved = draftFields(raw.engine, raw.draft);
        setPlan(undefined);
        setLoading(true);
        warn("");
        chooseEngine(saved.engine);
        update(saved.draft);
        reload((v) => v + 1);
        notifyCopy("草稿已恢复。请核对发行钱包、首购金额和最新模板，重新签名预览。");
      }
    } catch {
      notifyCopy("无法处理暂存草稿，请检查浏览器存储空间或删除旧副本。");
    }
  }
  function patch(values: Partial<Draft>) {
    if (locked) return;
    notifyCopy("");
    warn("");
    update((prev) => ({ ...prev, ...values }));
  }
  function change(k: keyof Draft, v: string) {
    patch({ [k]: v });
  }
  async function select(file?: File) {
    if (!file || locked) return;
    const id = ++logoId.current;
    stage("正在处理图片…");
    try {
      const logo = await crop(file);
      if (id === logoId.current) change("logo", logo);
    } catch {
      if (id === logoId.current) warn("请选择 5 MB 以内的 PNG、JPG 或 WebP，边长 64–8192 像素。");
    } finally {
      if (id === logoId.current) stage("");
    }
  }
  async function prepare() {
    if (reviewMode || !session || !plan || locked || signing || !accepted || !royalty.allowed) return;
    const hit = firstDraftError(selectedDraft);
    if (hit) {
      warn(hit.message);
      const target = document.getElementById(hit.fieldId);
      target?.scrollIntoView({ behavior: "smooth", block: "center" });
      if (target instanceof HTMLElement) {
        const focusable = target.matches("input,textarea,select,button")
          ? target
          : target.querySelector<HTMLElement>("input,textarea,select,button");
        focusable?.focus({ preventScroll: true });
      }
      return;
    }
    const c = (request.current = new AbortController()),
      signal = c.signal;
    warn("");
    try {
      validateDraft(selectedDraft);
      stage("正在核对 BNB 余额…");
      await checkAccount(session);
      const latest = await reader(session).getBalance({ address: session.account });
      signal.throwIfAborted();
      setBalance(latest);
      if (needsFunding(latest, draft.preSale, createFee))
        throw new OrderError("请为发行、首购和网络费预留 BNB。");
      await checkAccount(session);
      const { nonce } = await api<{ nonce: string }>("/nonce", signal, { account: session.account });
      await checkAccount(session);
      await royalty.recheck();
      signal.throwIfAborted();
      stage("请在钱包签署 Four.meme 验证消息…");
      const signature = await withWallet(session, () =>
        session.provider.request({
          method: "personal_sign",
          params: [toHex(loginMessage(nonce)), session.account],
        }),
      );
      await checkAccount(session);
      await royalty.recheck();
      signal.throwIfAborted();
      stage("正在上传图片并获取发行参数…");
      const reply = await api<{ createArg: Hex; signature: Hex; terms: Terms | OpenIssueTerms }>(
        open ? "/openfour/prepare" : "/prepare",
        signal,
        {
          nonce,
          account: session.account,
          embedded: session.kind === "embedded",
          signature,
          draft: { ...selectedDraft, tax: selectedDraft.tax ? taxPayload(selectedDraft.tax) : null },
          terms: plan,
        },
      );
      signal.throwIfAborted();
      let call;
      if (open && "presetId" in reply.terms && sameOpenSettings(openTerms, reply.terms)) {
        call = openCreationCall(selectedDraft, reply.terms, reply);
      } else if (!open && !("presetId" in reply.terms) && sameFees(terms, reply.terms)) {
        call = creationCall(selectedDraft, reply.terms, reply);
      } else {
        throw new IssueError("官方模板参数已更新，请重新核对。");
      }
      setPlan(reply.terms);
      stage("正在模拟发行并估算网络费…");
      const ready = await prepareCreation(session, call);
      signal.throwIfAborted();
      clock(Date.now());
      setReview(ready);
    } catch (e) {
      if (!signal.aborted && e instanceof IssueError && e.message.includes("已更新，请重新核对"))
        reload((n) => n + 1);
      if (!signal.aborted)
        warn(
          e instanceof OrderError || e instanceof IssueError
            ? e.message
            : (e as { code?: number })?.code === 4001
              ? "已取消钱包签名。发行资料已保留。"
              : "签名验证未完成或链上模拟失败。尚未发送交易，可重试。",
        );
    } finally {
      if (!signal.aborted) stage("");
    }
  }
  async function submit() {
    if (reviewMode || !session || !review || busy || disabled || !accepted || !royalty.allowed) return;
    const c = (request.current = new AbortController());
    stage("请在钱包确认发行交易…");
    warn("");
    try {
      const hash = await sign(session, review, c.signal, royalty.recheck);
      if (hash && !c.signal.aborted) {
        setTrackedHash(hash);
        setSubmitted({ hash, draft: selectedDraft });
        // Only clear the identical submitted copy. A different saved draft is independent.
        try {
          const copy = sessionStorage.getItem(storageKey);
          if (copy === JSON.stringify(draftFields(engine, selectedDraft))) {
            sessionStorage.removeItem(storageKey);
            setCopy(false);
            notifyCopy("");
          }
        } catch {
          /* A storage error must not mask the transaction hash. */
        }
      }
    } catch (e) {
      if (!c.signal.aborted)
        warn(
          e instanceof OrderError
            ? e.message
            : (e as { code?: number })?.code === 4001
              ? "已取消发行交易。发行资料已保留。"
              : "未收到交易哈希。请先核对钱包活动，避免重复发行。",
        );
    } finally {
      if (!c.signal.aborted) {
        setReview(undefined);
        stage("");
      }
    }
  }
  return (
    <section className="launch-page">
      <header className="launch-header">
        <div>
          <span className="launch-kicker">ISSUE STUDIO · BSC</span>
          <h1>发行代币</h1>
          <p>配置发行方式、代币资料与开盘参数，发行预览会同步更新。</p>
        </div>
        {session && !reviewMode && (
          <button className="launch-history-toggle" aria-expanded={showLaunches} onClick={() => viewLaunches(!showLaunches)}>
            <Icon name="rocket" /> 我的发行 <Icon name="chevron-down" />
          </button>
        )}
      </header>
      <div className="launch-shell">
        {!reviewMode && creator.controls(locked || !!receipt)}
        {message && !session && <small role="alert" className="launch-alert">{message}</small>}
        {showLaunches && active && session && (
          <section className="launch-history"><MyLaunches account={session.account} activities={activities} /></section>
        )}
        <section
          aria-label="密封发射"
          style={{
            marginBottom: 16,
            padding: 16,
            borderRadius: 14,
            border: "1px solid var(--edge)",
            background: "linear-gradient(135deg, color-mix(in srgb, var(--lime) 8%, var(--card)), var(--card))",
          }}
        >
          <div className="cat-line" style={{ alignItems: "flex-start", gap: 12 }}>
            <div>
              <h2 style={{ margin: 0 }}>密封发射</h2>
              <p style={{ margin: "5px 0 0", fontSize: 13, lineHeight: 1.6 }}>
                限时认购、统一清算、等额分配与隐私领币。当前主网版本只展示流程说明，隔离 BSC Testnet 服务接入完成前不会接受资金。
              </p>
            </div>
            <span className="pill sealed">准备中</span>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", marginTop: 12 }}>
            <a className="gray" href="#/docs/launch">
              <Icon name="lock-keyhole" size={15} />
              查看密封发射流程
            </a>
            <small style={{ color: "var(--muted)", lineHeight: 1.5 }}>
              已验收 V3 合约与分叉流程；主网权限、独立服务和资金前置条件仍未满足。
            </small>
          </div>
        </section>
        <div className={receipt ? "launch-layout launch-receipt" : "launch-layout"}>
        <fieldset className="launch-form" disabled={locked || !!receipt} hidden={!!receipt}>
          <IssueModes
            key={revision}
            draft={selectedDraft}
            change={patch}
            engine={engine}
            selectEngine={(mode) => {
              if (mode === engine) return;
              notifyCopy("");
              setPlan(undefined);
              setTermsError("");
              setLoading(true);
              warn("");
              chooseEngine(mode);
            }}
          />
            <div className="issue-block">
              <h2>发行草稿</h2>
              <div className="cat-draft-controls">
                <button type="button" onClick={() => manageDraft("save")}>
                  {hasCopy ? "更新暂存" : "暂存草稿"}
                </button>
                {hasCopy && (
                  <>
                    <button type="button" onClick={() => manageDraft("restore")}>
                      恢复草稿
                    </button>
                    <button type="button" onClick={() => manageDraft("remove")}>
                      删除暂存
                    </button>
                  </>
                )}
                {guestCopy && (
                  <button type="button" onClick={() => manageDraft("guest")}>导入访客草稿</button>
                )}
              </div>
              <small role="status">
                {copyNote ||
                  `草稿按钱包分开，切换后可继续编辑。手动暂存会在本标签页保存未加密副本，刷新后可恢复。恢复将覆盖当前输入。`}
              </small>
            </div>
          {selectedDraft.tax && (
            <TaxControls
              tax={selectedDraft.tax}
              address={session?.account}
              privacyNotice={royalty.taxNotice}
              update={(tax) => patch({ tax })}
            />
          )}
          {royalty.notice}
          <div className="issue-block">
            <h2>代币资料</h2>
            <label
              id="issue-logo"
              className="cat-file"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (!receipt) void select(e.dataTransfer.files[0]);
              }}
            >
              {draft.logo ? (
                <img src={draft.logo} alt="代币图标" />
              ) : (
                <span>
                  <Icon name="image" size={32} />
                </span>
              )}
              <div>
                <strong>{draft.logo ? "更换图片" : "点击或拖入代币图片"}</strong>
                <small>
                  PNG、JPG、WebP · 最大 5 MB
                  <br />
                  自动居中裁成正方形
                </small>
              </div>
              <Icon name="upload" size={19} />
              <input
                aria-label="上传代币图片"
                type="file"
                accept="image/png,image/jpeg,image/webp"
                onChange={(e) => {
                  void select(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
            </label>
            <div className="cat-name-fields">
              <label>
                代币名称
                <input
                  id="issue-name"
                  placeholder="完整名称"
                  maxLength={48}
                  value={draft.name}
                  onChange={(e) => change("name", e.target.value)}
                />
              </label>
              <label>
                简称
                <input
                  id="issue-symbol"
                  placeholder="交易代码"
                  maxLength={24}
                  value={draft.symbol}
                  onChange={(e) => change("symbol", e.target.value)}
                />
              </label>
            </div>
            <label>
              简介
              <textarea
                id="issue-desc"
                rows={4}
                maxLength={500}
                placeholder="用几句话讲讲这个 Meme 的故事"
                value={draft.desc}
                onChange={(e) => change("desc", e.target.value)}
              />
            </label>
          </div>
          <SocialFields draft={draft} change={patch} />
        </fieldset>
        <aside className="cat-panel">
          <div className="cat-line">
            <h2>{receipt ? "发行进度" : "发行预览"}</h2>
            <small>BNB · {shownEngine}</small>
          </div>
          {!receipt && recent && (
            <a className="cat-resume" href={"#/bsc/" + recent.token}>
              上次已确认发行 · {recent.token.slice(0, 6)}…{recent.token.slice(-4)} · 查看代币
            </a>
          )}
          {!receipt && (
            <div className="cat-issue-preview">
              {draft.logo ? <img src={draft.logo} alt="" /> : <Icon name="image" size={42} />}
              <div>
                <bdi>{draft.symbol || "代币简称"}</bdi>
                <small>{draft.name || "代币名称"}</small>
              </div>
            </div>
          )}
          {!receipt && (
            <>
              <div className="cat-line">
                <span>总供应 / 内盘</span>
                <b>{open ? (openTerms ? `${openTerms.supply} / ${openTerms.sale}` : "—") : "10 亿 / 80%"}</b>
              </div>
              <div className="cat-line">
                <span>毕业目标</span>
                <b>{plan ? plan.target + " BNB" : "—"}</b>
              </div>
              {!open && (
                <div className="cat-line">
                  <span>平台基础买费 / 卖费</span>
                  <b>
                    {terms ? formatEther(parseEther(terms.feeBuy) * 100n) + "% / " + formatEther(parseEther(terms.feeSell) * 100n) + "%" : "—"}
                  </b>
                </div>
              )}
              <div className="cat-line">
                <span>发行费</span>
                <b>{plan ? (openTerms?.createFee ?? "0") + " BNB" : "—"}</b>
              </div>
              <ModeSummary draft={selectedDraft} creatorIncentives={open} />
            </>
          )}
          {session && !confirmed && (
            <small className="cat-addr">
              公开发行地址
              <br />
              {session.account}
            </small>
          )}
          {session && !receipt && balance !== undefined && (
            <div className="cat-line">
              <span>钱包余额</span>
              <b>{formatEther(balance)} BNB</b>
            </div>
          )}
          {session && !reviewMode && !receipt && !review && active && (
            <>
              <small>{funding ? "发行钱包余额不足。" : ""}请为首购、发行费和 BSC 网络费预留原生 BNB。Hinkal 可见双方地址，另收协议费，到账需等待。</small>
              <IssueFunding s={session} disabled={disabled || locked} updated={() => refreshBalance((v) => v + 1)} />
              <button className="launch-refresh" disabled={disabled || locked} onClick={() => refreshBalance((v) => v + 1)}>
                <Icon name="refresh-cw" />刷新发行钱包余额
              </button>
            </>
          )}
          {receipt ? (
            <>
              {confirmed && session ? (
                <LaunchSuccess key={receipt.hash} active={active} owner={session.account} address={getAddress(receipt.token)}
                  receipt={receipt} submitted={submitted?.hash === receipt.hash ? submitted.draft : undefined} />
              ) : (
                <>
                  <h2>{stateLabel[receipt.status]}</h2>
                  <a href={"https://bscscan.com/tx/" + receipt.hash} target="_blank" rel="noreferrer">
                    查看交易 <Icon name="arrow-up-right" />
                  </a>
                  <code>{receipt.hash}</code>
                </>
              )}
              {receipt.status === "pending" && (
                <small role="status">
                  发行交易已广播，正在等待 3 次区块确认。请勿重复发行。
                  {history.saved
                    ? "可在本浏览器登录同一钱包，继续查看进度。"
                    : "记录仅在当前标签页。关闭前请先保存交易哈希或开启本机记录。"}
                </small>
              )}
              {receipt.status === "pending" && history.saved && creator.shared && (
                <a href="#/wallet">前往交易活动核对进度 <Icon name="arrow-right" /></a>
              )}
              {session && receipt.status === "pending" && <ReceiptRecovery s={session} row={receipt} />}
              {receipt.status === "unverified" && (
                <small role="alert">
                  未匹配到发行事件。请先在 BscScan 确认代币是否已创建，避免重复发行。
                </small>
              )}
              {(receipt.status === "failed" || receipt.status === "unverified") && (
                <button
                  onClick={() => {
                    if (receipt.status === "unverified") acknowledge((known) => [...known, receipt.hash]);
                    setTrackedHash("");
                    setSubmitted(undefined);
                  }}
                >
                  {receipt.status === "unverified" ? "我已核对，返回编辑" : "返回编辑"}
                </button>
              )}
              {receipt.status === "confirmed" && (
                <button
                  onClick={() => {
                    setTrackedHash("");
                    setSubmitted(undefined);
                    consent(false);
                    update(initial);
                  }}
                >
                  再发一枚
                </button>
              )}
              {!history.saved && creator.shared && (
                <a className="cat-resume" href="#/wallet">
                  在我的资产开启本机记录 <Icon name="arrow-right" />
                </a>
              )}
              {history.warning && <small role="alert">{history.warning}</small>}
            </>
          ) : (
            <>
              {session && paused && <ReceiptRecovery s={session} row={paused} />}
              {review ? (
                <>
                  <div className="cat-line">
                    <span>交易附带金额</span>
                    <b>{formatEther(review.value)} BNB</b>
                  </div>
                  <div className="cat-line">
                    <span>预计网络费</span>
                    <b>≈ {formatEther(review.gasEstimate)} BNB</b>
                  </div>
                  <div className="cat-line launch-total">
                    <span>预计总支出</span>
                    <b>≈ {formatEther(review.value + review.gasEstimate)} BNB</b>
                  </div>
                  <small className="cat-issue-stage">
                    阶段 2/2 · 即将广播 BSC 主网交易（支出 {formatEther(review.value)} BNB + 网络费），发行信息将公开。
                  </small>
                  <button
                    className="cat-cta"
                    disabled={disabled || !!busy || (!!ttl && (!accepted || !royalty.allowed))}
                    onClick={ttl ? submit : () => setReview(undefined)}
                  >
                    {busy || (ttl ? "确认发行 · " + ttl + " 秒" : "核对已过期，返回预览")}
                  </button>
                  <button disabled={!!busy} onClick={() => setReview(undefined)}>
                    返回修改
                  </button>
                </>
              ) : (
                <>
                  {!plan && !loading && (
                    <div>
                      {termsError && <small role="alert">{termsError}</small>}
                      <button onClick={() => reload((n) => n + 1)}>重新获取模板</button>
                    </div>
                  )}
                  {reviewMode ? (
                    <small>
                      仅查询所选引擎的公开配置。可试填草稿，图片不会上传，预览期间无法提交。
                    </small>
                  ) : !session ? (
                    member ? (
                      <small>在上方选择发行钱包，再核对创建者地址。</small>
                    ) : (
                      <>
                        <small className="cat-login-hint">登录后可导入访客草稿。钱包之间不共享草稿。</small>
                        {openLogin && <button className="cat-cta" onClick={openLogin}>登录并选择发行钱包</button>}
                      </>
                    )
                  ) : funding ? (
                    <small role="status">充值到账后请重新核对余额，发行需手动签名。</small>
                  ) : (
                    <>
                      {creator.shared && (
                        <label className="launch-consent">
                          <input type="checkbox" checked={sharedConsent} disabled={disabled || locked}
                            onChange={(e) => consent(e.target.checked)} />
                          我确认使用交易钱包公开发行，接受发行与交易历史关联
                        </label>
                      )}
                      <small className="cat-issue-stage">
                        阶段 1/2 · 签署 Four.meme 验证消息后，将上传图片、资料与创建者地址。此步不发送链上交易。
                      </small>
                      <button
                        className="cat-cta"
                        disabled={!plan || locked || disabled || !accepted || !royalty.allowed}
                        onClick={prepare}
                      >
                        {busy || (loading ? "读取官方模板…" : "签名并预览费用")}
                      </button>
                    </>
                  )}
                </>
              )}
              {error && (
                <div role="alert" className="cat-alert">
                  {error}
                </div>
              )}
            </>
          )}
        </aside>
      </div>
      </div>
    </section>
  );
}
