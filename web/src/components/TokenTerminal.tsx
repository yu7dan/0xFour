"use client";
import {
  reviewTrade,
  fresh,
  verifyTrade,
  type Quote,
  type ReviewedTrade,
  type TradeFill,
} from "@/lib/trade";
import { TradeTerms, TradeResult } from "./TradeResult";
import { OrderResult } from "./OrderResult";
import { verifyExit, submitWalletExit, checkDeposit } from "@/lib/orderCheck";
import { sealedTerms, pendingMinimums } from "@/lib/terms";
import React, { useEffect, useMemo, useState } from "react";
import { explorerLink } from "@/lib/network";
import { ethers } from "ethers";
import { DICT, Lang } from "@/lib/i18n";
import {
  ERC20_ABI,
  HealthInfo,
  localSigner,
  LocalReceipt,
  OPENFOUR_CORE_ABI,
  OPENFOUR_TOOLS_ABI,
  PCS_V2_ROUTER_ABI,
  STANDARD_BUCKETS,
  StealthPosition,
  TokenDetailResponse,
  ZEROXFOUR_ROUTER_ABI,
  ZkIdentityPass,
  apiGet,
  apiPost,
  fmtCompactNum,
  fmtCountdown,
  fmtPrice,
  friendlyError,
  generateBrowserGroth16Proof,
  prepareWitness,
  generateStealthDestination,
  shortAddr,
  signStealthExitOrder,
  walletRejected,
} from "@/lib/api";
import type { DeviceVault } from "@/lib/deviceVault";
import type { OrderWitness } from "@/lib/vaultBackup";
import {
  fundsReading,
  positionReading,
  tokenReading,
  type BalanceReading,
} from "@/lib/portfolio";
import { usePortfolio } from "@/lib/usePortfolio";
import { PublicRecord } from "./PublicRecord";
import { PriceChart } from "./PriceChart";
import {
  Avatar,
  Bar,
  Bnb,
  Icon,
  Stat,
  KV,
  Dialog,
  Copy,
  Badge,
  Allocation,
  Change,
  price,
  pct,
} from "./UI";
import { createPortal } from "react-dom";

import {
  StatusMap,
  orderStatus,
  verifiedStatus,
  unresolvedDeposits,
  reconcileReveal,
  projectLink,
  scheduleTime,
} from "@/lib/lifecycle";
import { OrderInfo, orderLabel, LateCost } from "./OrderInfo";
import { RefundDialog, type RefundReview } from "./RefundDialog";
interface Props {
  commitStatuses: StatusMap;
  penaltyBps?: bigint;
  onConnect: () => void;
  favorite: React.ReactNode;
  theme: string;
  lang: Lang;
  health: HealthInfo | null;
  detail: TokenDetailResponse;
  paused: boolean;
  blockTs: number;
  liveNowTs: number;
  wallOffset: number;
  walletAddr: string;
  zkPass: ZkIdentityPass | null;
  receipts: LocalReceipt[];
  stealthPositions: StealthPosition[];
  getSigner: () => Promise<ethers.Signer>;
  vault: DeviceVault | null;
  openVault: () => void;
  onRefresh: () => Promise<void>;
  onBack: () => void;
  focusOrder: string;
  onOrders: () => void;
  onBackup: (mode: "save") => void;
  notify: (msg: string, tone?: "ok" | "err") => void;
}

const SLIPPAGES = [
  { label: "0.5%", bps: 50n },
  { label: "1%", bps: 100n },
  { label: "3%", bps: 300n },
];

// A curve fill can migrate the token in the same block. Reset the form
// when the route changes but keep the verified fill on its original venue.
export function TokenTerminal(props: Props) {
  const [fill, setFill] = useState<TradeFill>();
  return (
    <>
      <TerminalStage
        {...props}
        key={props.detail.token.privacy?.lifecyclePhase}
        onFill={setFill}
      />
      {fill && (
        <TradeResult
          fill={fill}
          l={(en, zh) => (props.lang === "zh" ? zh : en)}
          token={props.detail.token}
          pool={fill.venue === "pool"}
          close={() => setFill(undefined)}
          backup={() => {
            setFill(undefined);
            props.onBackup("save");
          }}
        />
      )}
    </>
  );
}
function TerminalStage({
  onFill,
  commitStatuses,
  penaltyBps,
  onConnect,
  favorite,
  theme,
  lang,
  health,
  detail,
  paused,
  blockTs,
  liveNowTs,
  wallOffset,
  walletAddr,
  zkPass,
  receipts,
  stealthPositions,
  getSigner,
  vault,
  openVault,
  onRefresh,
  onBack,
  focusOrder,
  onOrders,
  onBackup,
  notify,
}: Props & { onFill: (fill: TradeFill) => void }) {
  const t = DICT[lang];
  const tk = detail.token;
  const p = tk.privacy;
  const phase = p?.lifecyclePhase ?? 2;

  const [tab, setTab] = useState(0);
  const [resultId, showResult] = useState("");
  const settled = receipts.find((r) => r.commitId === resultId);
  const [refundReview, reviewRefund] = useState<RefundReview>();
  const [submitting, setBusy] = useState(false);
  const busy = paused || submitting;
  const [provingStep, setProvingStep] = useState<string | null>(null);

  // Commit state

  const [actualSpend, setActualSpend] = useState<string>("");
  const [minTokens, setMin] = useState("");
  const [minExit, setExit] = useState("");
  const [useRelayerExit, setUseRelayerExit] = useState(true);
  const [exitPending, setExitPending] = useState("");
  const relayPaused =
    !!health?.relayStatus && !["ready", "busy"].includes(health.relayStatus);
  const [exitReview, setExitReview] = useState<{
    id: string;
    amount: bigint;
    raw: boolean;
    recipient: string;
    minimum: bigint;
    viaRelay: boolean;
  }>();

  const [exitReceipt, setExitReceipt] = useState<{
    owner: string;
    token: string;
    recipient: string;
    txHash: string;
    net: string;
    fee: string;
    raw: boolean;
  } | null>(null);
  const [modal, setModal] = useState<
    "order" | "swap" | "privacy" | "clock" | null
  >(null);
  const [saved, setSaved] = useState<{
    id: string;
    hash: string;
    recovered?: boolean;
  }>();
  const [interrupted, setInterrupted] = useState<{
    hash: string;
    spend: string;
    minimum: string;
  }>();
  const [depositTx, setDepositTx] = useState("");
  const [reviewedDrafts, reviewDrafts] = useState("");
  const depositLock = React.useRef(false);
  const [stealthOn, setStealthOn] = useState(false);

  // Reveal state
  const [useRelayerReveal, setUseRelayerReveal] = useState(true);
  const [witness, setWitness] = useState<OrderWitness>();
  const [eligibility, setEligibility] = useState<
    "checking" | "missing" | "failed" | "ready"
  >("checking");
  const [attempt, setAttempt] = useState(0);
  const [revealNote, setRevealNote] = useState<{
    id: string;
    message: string;
    canSwitch: boolean;
  }>();
  const [workingId, setWorkingId] = useState("");

  // Open Curve / Graduated Swap state
  const [railTab, setRailTab] = useState<"buy" | "sell" | "stealth">("buy");
  const [swapInput, setSwapInput] = useState("");
  const [slippageBps, setSlippageBps] = useState<bigint>(100n);
  const [quote, setQuote] = useState<Quote & { key: string }>();
  const [quoteFailed, setQuoteFailed] = useState("");
  const [review, setReview] = useState<ReviewedTrade>();
  const [swapNote, setSwapNote] = useState<{ text: string; hash?: string }>();
  const swapLock = React.useRef(false);
  const quoteKey = [
    tk.address,
    walletAddr,
    phase,
    railTab,
    swapInput,
    stealthOn,
  ].join("/");
  const latest =
    !paused &&
    quote?.key === quoteKey &&
    fresh(quote, Date.now()) &&
    quote.output * (10000n - slippageBps) >= 10000n
      ? reviewTrade(quote, slippageBps)
      : undefined;
  const quoteOutWei = latest?.output ?? 0n;
  const expired = !!review && !fresh(review, Date.now());
  const priceMoved = !!review && !!latest && latest.output < review.minimum;
  const noQuote =
    quoteFailed === quoteKey || (quote?.key === quoteKey && !latest);
  const updateRequired = expired || priceMoved || !latest;
  const [payoutAddr, setPayoutAddr] = useState<string>(walletAddr);

  useEffect(() => {
    setSwapNote(undefined);
    setReview(undefined);
    setQuote(undefined);
    setExitReview(undefined);
    setExitPending("");
    setUseRelayerExit(true);
    setPayoutAddr(walletAddr);
    setExit("");
    setExitReceipt(null);

    setModal(null);
    setSaved(undefined);
    setInterrupted(undefined);
    showResult("");
    setDepositTx("");
    reviewRefund(undefined);
    setRailTab((v) => (v === "stealth" ? "buy" : v));
  }, [walletAddr]);
  const tokenReceipts = useMemo(
    () =>
      receipts.filter(
        (r) => r.tokenAddress.toLowerCase() === tk.address.toLowerCase(),
      ),
    [receipts, tk.address],
  );
  const tokenStealthPositions = useMemo(
    () =>
      stealthPositions.filter(
        (s) => s.tokenAddress.toLowerCase() === tk.address.toLowerCase(),
      ),
    [stealthPositions, tk.address],
  );

  // A saved path can be used even if the original allowlist is offline.
  const needsPath =
    !!p?.zkEnabled &&
    (phase === 0 ||
      (phase === 1 &&
        tokenReceipts.some(
          (r) => !r.witness && commitStatuses[r.commitId] === 1,
        )));
  useEffect(() => {
    let cancelled = false;
    setWitness(undefined);
    setEligibility("checking");
    if (!needsPath || !p?.zkMerkleRoot || !zkPass) return;
    const root = p.zkMerkleRoot;
    apiGet<{ leaves: string[] }>(
      "/api/allowlist/" + root,
      AbortSignal.timeout(15000),
    )
      .then(async ({ leaves }) => {
        if (cancelled) return;
        if (!Array.isArray(leaves) || !leaves.length)
          throw Error("No allowlist");
        if (!leaves.includes(zkPass.commitmentDec)) {
          setEligibility("missing");
          return;
        }
        const proof = await prepareWitness(zkPass, leaves, root);
        if (!cancelled) {
          setWitness(proof);
          setEligibility("ready");
        }
      })
      .catch(() => {
        if (!cancelled) setEligibility("failed");
      });
    return () => {
      cancelled = true;
    };
  }, [needsPath, p?.zkMerkleRoot, zkPass, attempt]);

  function witnessFor(rec?: LocalReceipt) {
    const saved = rec?.witness ?? witness;
    if (!saved || !p?.zkMerkleRoot) return;
    if (!rec?.witness && saved.secretDec !== zkPass?.secretDec) return;
    if (BigInt(saved.rootDec) === BigInt(p.zkMerkleRoot)) return saved;
  }
  const zkEligible = !p?.zkEnabled || !!witnessFor();

  // One scope-pinned balance pass for the wallet (BNB and this token) and all
  // one-time positions. Failed reads stay unknown rather than becoming zero.
  const balanceTokens = useMemo(() => [{ address: tk.address }], [tk.address]);
  const holdings = usePortfolio(
    health,
    walletAddr,
    balanceTokens,
    tokenStealthPositions,
  );
  const bnbReading = fundsReading(holdings);
  const tokReading = tokenReading(holdings, tk.address);
  const balanceReading = railTab === "sell" ? tokReading : bnbReading;
  const readingsLoading =
    holdings.status === "loading" || holdings.status === "idle";
  const readingsProblem =
    holdings.status === "partial" || holdings.status === "unavailable";
  const readingAmount = (reading: BalanceReading) =>
    reading.state === "known"
      ? fmtCompactNum(ethers.formatEther(reading.value), 7)
      : reading.state === "loading"
        ? "…"
        : "—";
  // An exit only confirms when the reviewed amount still matches a confirmed
  // reading from the current scope.
  const exitBalance = exitReview
    ? positionReading(holdings, exitReview.id)
    : null;
  const exitConfirmed =
    !!exitReview &&
    exitBalance !== null &&
    exitBalance.state === "known" &&
    exitBalance.value === exitReview.amount;

  // Keep the form mounted through transient read failures. A prior quote
  // or confirmation must never become actionable after reconnecting.
  useEffect(() => {
    if (!paused) return;
    setQuote(undefined);
    setQuoteFailed("");
    setReview(undefined);
    setExitReview(undefined);
    reviewRefund(undefined);
    setModal(null);
  }, [paused]);

  // Live Quotes: OpenFourTools (Phase 2) OR PancakeSwap V2 Router (Phase 3)
  useEffect(() => {
    let cancelled = false;
    if (paused) return;
    async function runQuote() {
      if (
        !health ||
        (phase !== 2 && phase !== 3) ||
        railTab === "stealth" ||
        !/^\d*\.?\d{0,18}$/.test(swapInput) ||
        swapInput.length > 80 ||
        !Number(swapInput)
      )
        return;
      const sell = railTab === "sell";
      let rpc: ethers.JsonRpcProvider | undefined;
      try {
        const input = ethers.parseEther(swapInput),
          at = Date.now();
        let output: bigint,
          fee = 0n;
        if (phase === 2) {
          rpc = new ethers.JsonRpcProvider(health.rpcUrl, health.chainId, {
            cacheTimeout: -1,
          });
          const tools = new ethers.Contract(
            health.addresses.tools,
            OPENFOUR_TOOLS_ABI,
            rpc,
          );
          const actor =
            !sell && stealthOn
              ? health.addresses.router
              : walletAddr || ethers.ZeroAddress;
          const est = await tools[
            sell ? "estimateSell" : "estimateBuyByBudget"
          ].staticCall(tk.address, actor, input, 0n, "0x");
          output = BigInt(sell ? est.userReceives : est.tokenAmount);
          fee = BigInt(est.totalFee);
        } else {
          if (!tk.pcsPair) throw Error("Missing pool");
          const q = await apiGet<{ amountOut: string }>(
            "/api/pcs-quote?token=" +
              tk.address +
              "&side=" +
              railTab +
              "&amountIn=" +
              input.toString(),
          );
          output = BigInt(q.amountOut);
        }
        if (!cancelled) {
          setQuoteFailed("");
          setQuote({ key: quoteKey, input, output, fee, sell, at });
        }
      } catch {
        if (!cancelled) {
          setQuoteFailed(quoteKey);
          setQuote(undefined);
        }
      } finally {
        rpc?.destroy();
      }
    }
    const timer = setTimeout(runQuote, 160);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [health?.blockNumber, health?.rpcUrl, quoteKey, tk.pcsPair, paused]);

  const stateOf = (r: LocalReceipt) =>
    orderStatus(commitStatuses[r.commitId], p, blockTs);
  const drafts = unresolvedDeposits(tokenReceipts, commitStatuses);
  const draftKey = drafts.map((r) => r.commitHash).join("/");
  const pendingReceipts = tokenReceipts.filter(
    (r) => commitStatuses[r.commitId] === 1,
  );
  const pendingMinimum = pendingMinimums(tokenReceipts, commitStatuses, {
    tokenAddress: tk.address,
    committer: walletAddr,
    gated: !!p?.zkEnabled,
    zkSecretDec: p?.zkEnabled ? zkPass?.secretDec : undefined,
  });
  const terms = sealedTerms(
    actualSpend,
    minTokens,
    STANDARD_BUCKETS,
    tk,
    pendingMinimum,
  );
  const { bucket } = terms;
  const expiredReceipts = pendingReceipts.filter((r) =>
    ["refund", "soldOut"].includes(stateOf(r)),
  );
  const confirmed = tokenReceipts.find((r) => r.commitId === saved?.id);
  const reverted = interrupted && commitStatuses[interrupted.hash] === -2;
  useEffect(() => {
    if (!reverted || busy || !vault) return;
    setInterrupted(undefined);
    setDepositTx("");
    notify(
      lang === "zh"
        ? "链上交易已回退，押金未扣除。请在钱包中核对网络费。"
        : "Transaction reverted. No deposit was taken. Check the network fee in your wallet.",
      "err",
    );
  }, [reverted, busy, vault, notify, lang]);
  const recovered = pendingReceipts.find(
    (r) => r.commitHash === interrupted?.hash && r.commitId !== r.commitHash,
  );
  useEffect(() => {
    if (
      !interrupted ||
      !recovered?.depositTx ||
      !vault ||
      busy ||
      phase !== 0 ||
      (modal && modal !== "order")
    )
      return;
    setSaved({
      id: recovered.commitId,
      hash: recovered.depositTx,
      recovered: true,
    });
    setInterrupted(undefined);
    setDepositTx("");
    setModal(null);
    if (
      actualSpend === interrupted.spend &&
      minTokens === interrupted.minimum
    ) {
      setActualSpend("");
      setMin("");
    }
    notify(
      lang === "zh"
        ? "已核实押金，请勿重复提交。"
        : "Deposit verified. No need to resubmit.",
      "ok",
    );
  }, [
    interrupted,
    recovered,
    vault,
    busy,
    phase,
    modal,
    actualSpend,
    minTokens,
    notify,
    lang,
  ]);
  const focusReady =
    !!focusOrder && pendingReceipts.some((r) => r.commitId === focusOrder);
  useEffect(() => {
    if (!focusReady) return;
    const el = document.querySelector<HTMLElement>("[data-order-focus]");
    if (el) {
      el.focus({ preventScroll: true });
      el.scrollIntoView({ block: "center" });
    }
  }, [focusReady, focusOrder, phase]);

  const checkingOrders = tokenReceipts.some((r) =>
    ["checking", "unavailable"].includes(stateOf(r)),
  );

  async function handleCommit() {
    if (
      !health ||
      !vault ||
      !canOrder ||
      busy ||
      depositLock.current ||
      (draftKey && reviewedDrafts !== draftKey)
    )
      return;
    depositLock.current = true;
    let staged = "";
    setInterrupted(undefined);
    setDepositTx("");
    setBusy(true);
    try {
      const signer = await getSigner();
      const committer = await signer.getAddress();
      const router = new ethers.Contract(
        health.addresses.router,
        ZEROXFOUR_ROUTER_ABI,
        signer,
      );
      const bucketWei = ethers.parseEther(bucket);
      const spendWei = ethers.parseEther(actualSpend);
      const [fee, tierAllowed] = await Promise.all([
        router.timeoutPenaltyBps(),
        router.allowedBuckets(bucketWei),
      ]);
      if (fee !== penaltyBps || !tierAllowed) {
        await onRefresh();
        return notify(
          l(
            "The late fee or deposit tiers changed. Review the order again.",
            "逾期费率或押金档位已变动，请重新核对订单。",
          ),
          "err",
        );
      }
      if (spendWei <= 0n || spendWei > bucketWei) {
        throw new Error(
          lang === "zh"
            ? "真实投入必须大于 0 且 ≤ 存款档位"
            : "Hidden spend must be > 0 and <= bucket.",
        );
      }

      const stealth = stealthOn
        ? generateStealthDestination()
        : {
            stealthAddress: committer,
            stealthPrivateKey: "",
            ephemeralPubKey: "0x02",
            viewTag: "0x00",
          };

      const salt = ethers.hexlify(ethers.randomBytes(32));
      const minTokensOutWei = ethers.parseUnits(minTokens, 18);
      if (minTokensOutWei <= 0n) throw Error("Invalid minimum");
      const commitHash = ethers.keccak256(
        ethers.AbiCoder.defaultAbiCoder().encode(
          ["address", "address", "uint256", "uint256", "bytes32"],
          [tk.address, stealth.stealthAddress, spendWei, minTokensOutWei, salt],
        ),
      );

      // P0-2 & P0-5 Fix: Persist stealth key BEFORE broadcasting so it can never be lost!
      const position: StealthPosition | undefined = stealthOn
        ? {
            owner: walletAddr,
            id: `${tk.address.toLowerCase()}-${stealth.stealthAddress.toLowerCase()}`,
            tokenAddress: tk.address,
            tokenSymbol: tk.symbol,
            stealthAddress: stealth.stealthAddress,
            stealthPrivateKey: stealth.stealthPrivateKey,
            ephemeralPubKey: stealth.ephemeralPubKey,
            viewTag: stealth.viewTag,
            source: "reveal",
            createdAt: Date.now(),
          }
        : undefined;

      if (p?.zkEnabled && !witnessFor()) throw Error(t.zkPassStatusMissing);
      const draft: LocalReceipt = {
        ...(p?.zkEnabled ? { witness: witnessFor() } : {}),
        tokenAddress: tk.address,
        tokenSymbol: tk.symbol,
        commitId: commitHash,
        commitHash,
        committer,
        bucketBnb: bucket,
        actualSpendBnb: actualSpend,
        minTokensOutWei: minTokensOutWei.toString(),
        salt,
        stealthAddress: stealth.stealthAddress,
        stealthPrivateKey: stealth.stealthPrivateKey,
        ephemeralPubKey: stealth.ephemeralPubKey,
        viewTag: stealth.viewTag,
        revealed: false,
        createdAt: Date.now(),
      };
      await vault.saveReceipt(draft, position);
      vault.assertOpen();

      if (!(signer instanceof ethers.JsonRpcSigner))
        throw Error("Unsupported wallet");
      const request = await router.commitOrder.populateTransaction(
        tk.address,
        commitHash,
        { value: bucketWei },
      );
      vault.assertOpen();
      let hash: string;
      staged = commitHash;
      try {
        // Get the hash immediately. ethers.sendTransaction would poll the
        // wallet for the transaction before handing that hash back to us.
        hash = await signer.sendUncheckedTransaction(request);
      } catch (e) {
        if (walletRejected(e)) {
          await vault.recordSubmission(draft, { declined: true });
          staged = "";
        }
        throw e;
      }
      if (!ethers.isHexString(hash, 32)) throw Error("Missing deposit hash");
      setDepositTx(hash);
      await vault.recordSubmission(draft, { depositTx: hash });
      const rpc = new ethers.JsonRpcProvider(health.rpcUrl, health.chainId, {
        cacheTimeout: -1,
      });
      let commitId: string;
      try {
        const rec = await rpc.waitForTransaction(hash, 1, 45000);
        commitId = checkDeposit(health.addresses.router, draft, hash, rec);
      } finally {
        rpc.destroy();
      }
      await vault.saveReceipt({ ...draft, depositTx: hash, commitId });
      vault.assertOpen();
      staged = "";
      setSaved({ id: commitId, hash });
      setDepositTx("");
      setActualSpend("");
      setMin("");

      await onRefresh();
      holdings.reload();
    } catch (err: any) {
      if (staged) {
        setInterrupted({
          hash: staged,
          spend: actualSpend,
          minimum: minTokens,
        });
        notify(
          l(
            "Deposit not yet verified. Check wallet activity and History before retrying.",
            "押金尚未核实，请先核对钱包交易和订单历史，避免重复提交。",
          ),
          "err",
        );
      } else notify(friendlyError(err, lang === "zh"), "err");
    } finally {
      depositLock.current = false;
      setBusy(false);
    }
  }

  async function handleReveal(rec: LocalReceipt) {
    if (!health || !p || busy || !vault) return;
    setRevealNote(undefined);
    setWorkingId(rec.commitId);
    const provider = new ethers.JsonRpcProvider(health.rpcUrl, undefined, {
      cacheTimeout: -1,
    });
    setBusy(true);
    try {
      let zkPayload = {
        nullifierHash: ethers.ZeroHash,
        pA: ["0", "0"],
        pB: [
          ["0", "0"],
          ["0", "0"],
        ],
        pC: ["0", "0"],
      };

      if (p?.zkEnabled) {
        const saved = witnessFor(rec);
        if (!saved) throw new Error(t.zkPassStatusMissing);
        setProvingStep(t.zkProving);
        zkPayload = await generateBrowserGroth16Proof({
          witness: saved,
          root: p.zkMerkleRoot,
          tokenAddress: tk.address,
          stealthRecipient: rec.stealthAddress,
        });
        setProvingStep(null);
      }

      const actualSpendWei = ethers.parseEther(rec.actualSpendBnb);
      const minOutWei = BigInt(rec.minTokensOutWei || "1");

      const lookup = new ethers.Contract(
        health.addresses.router,
        ZEROXFOUR_ROUTER_ABI,
        provider,
      );
      const result = await reconcileReveal(
        async () => {
          const [onChain, block] = await Promise.all([
            lookup.commitments(rec.commitId),
            provider.getBlock("latest"),
          ]);
          if (
            !block ||
            onChain.bucketAmount !== ethers.parseEther(rec.bucketBnb)
          )
            return "unavailable";
          return orderStatus(verifiedStatus(rec, onChain), p, block.timestamp);
        },
        async () => {
          vault.assertOpen();
          if (useRelayerReveal) {
            await apiPost(
              "/api/relay/reveal",
              {
                commitId: rec.commitId,
                stealthRecipient: rec.stealthAddress,
                actualSpendWei: actualSpendWei.toString(),
                minTokensOutWei: minOutWei.toString(),
                salt: rec.salt,
                zk: zkPayload,
                ephemeralPubKey: rec.ephemeralPubKey,
                viewTag: rec.viewTag,
              },
              AbortSignal.timeout(30000),
            );
          } else {
            const signer = await getSigner();
            const router = new ethers.Contract(
              health.addresses.router,
              ZEROXFOUR_ROUTER_ABI,
              signer,
            );
            const tx = await router.revealAndBuy(
              rec.commitId,
              rec.stealthAddress,
              actualSpendWei,
              minOutWei,
              rec.salt,
              {
                nullifierHash: zkPayload.nullifierHash,
                pA: zkPayload.pA.map(BigInt),
                pB: zkPayload.pB.map((row) => row.map(BigInt)),
                pC: zkPayload.pC.map(BigInt),
              },
              rec.ephemeralPubKey,
              rec.viewTag,
            );
            await tx.wait();
          }
        },
      );
      if (result.state === "revealed") {
        await vault.saveReceipt({ ...rec, revealed: true });
        showResult(rec.commitId);
      } else if (result.state === "reveal") {
        const rejected = walletRejected(result.error);
        setRevealNote({
          id: rec.commitId,
          canSwitch: useRelayerReveal,
          message: rejected
            ? l(
                "Signature declined. Your order is still pending.",
                "已取消签名，订单仍待揭晓。",
              )
            : useRelayerReveal
              ? l(
                  "No confirmation on chain yet. The relay may still complete. Check activity before retrying. A wallet transaction costs gas.",
                  "链上仍待揭晓，中继交易可能仍在确认。重试前请检查动态，改用钱包提交需支付 Gas。",
                )
              : l(
                  "Order still pending. Check your wallet activity before trying again.",
                  "订单仍待揭晓，请先检查钱包中的交易状态再重试。",
                ),
        });
      } else {
        notify(
          result.state === "unavailable" || result.state === "unconfirmed"
            ? l(
                "Could not verify this order. No automatic retry.",
                "暂时无法核实这笔订单，系统不会自动重试。",
              )
            : l(
                "Order status changed. Refreshing…",
                "订单状态已变化，正在刷新…",
              ),
          "err",
        );
      }
      await onRefresh();
      holdings.reload();
    } catch {
      notify(
        l(
          "Could not prepare the reveal. Your receipt is still saved.",
          "准备揭晓失败，本地凭证已保留。",
        ),
        "err",
      );
    } finally {
      provider.destroy();
      setWorkingId("");
      setProvingStep(null);
      setBusy(false);
    }
  }

  async function handleSwap() {
    const trade = review;
    if (
      !health ||
      busy ||
      swapLock.current ||
      !trade ||
      updateRequired ||
      balanceUnavailable ||
      insufficient ||
      !fresh(trade, Date.now()) ||
      trade.sell !== selling ||
      trade.input !== ethers.parseEther(swapInput) ||
      (pool && !tk.pcsPair) ||
      ![2, 3].includes(phase)
    )
      return;
    swapLock.current = true;
    setBusy(true);
    setSwapNote(undefined);
    const rpc = new ethers.JsonRpcProvider(health.rpcUrl, health.chainId, {
      cacheTimeout: -1,
    });
    rpc.pollingInterval = 1500;
    let submitted = false;
    let approval = false;
    let hash = "";
    let oneTime: string | undefined;
    try {
      const signer = await getSigner();
      if (!(signer instanceof ethers.JsonRpcSigner))
        throw Error("Unsupported wallet");
      const userAddr = await signer.getAddress();
      const { input, minimum } = trade;
      const route = pool ? health.pcsRouter : health.addresses.core;
      async function send(tx: ethers.TransactionRequest, approve = false) {
        if (!fresh(trade!, Date.now())) throw Error("Expired quote");
        approval = approve;
        setSwapNote({
          text: approve
            ? l(
                "Approve only this amount in your wallet.",
                "请在钱包中授权本次卖出数量。",
              )
            : l("Review the swap in your wallet.", "请在钱包中核对兑换。"),
        });
        submitted = true;
        hash = await (signer as ethers.JsonRpcSigner).sendUncheckedTransaction(
          tx,
        );
        if (!ethers.isHexString(hash, 32)) {
          hash = "";
          throw Error("Invalid hash");
        }
        setSwapNote({
          text: approve
            ? l("Checking token approval…", "正在核对授权…")
            : l("Verifying swap…", "正在核对兑换…"),
          hash,
        });
        const receipt = await rpc.waitForTransaction(hash, 1, 60000);
        if (!receipt) throw Error("Missing receipt");
        if (receipt.status === 0) {
          submitted = false;
          throw Error("Reverted");
        }
        return receipt;
      }
      if (trade.sell) {
        const erc20 = new ethers.Contract(tk.address, ERC20_ABI, rpc);
        if ((await erc20.allowance(userAddr, route)) < input) {
          const r = await send(
            await erc20.approve.populateTransaction(route, input),
            true,
          );
          if (
            r.status !== 1 ||
            r.hash !== hash ||
            r.from.toLowerCase() !== userAddr.toLowerCase() ||
            r.to?.toLowerCase() !== tk.address.toLowerCase() ||
            (await erc20.allowance(userAddr, route)) < input
          )
            throw Error("Approval not verified");
          approval = false;
          hash = "";
          submitted = false;
        }
      }
      let tx: ethers.TransactionRequest;
      if (pool) {
        const pcs = new ethers.Contract(
          health.pcsRouter,
          PCS_V2_ROUTER_ABI,
          signer,
        );
        const path = [health.addresses.wrappedNative, tk.address];
        const deadline = BigInt(blockTs + 600);
        tx = trade.sell
          ? await pcs.swapExactTokensForETHSupportingFeeOnTransferTokens.populateTransaction(
              input,
              minimum,
              path.reverse(),
              userAddr,
              deadline,
            )
          : await pcs.swapExactETHForTokensSupportingFeeOnTransferTokens.populateTransaction(
              minimum,
              path,
              userAddr,
              deadline,
              { value: input },
            );
      } else if (!trade.sell && stealthOn) {
        if (!vault) throw Error("Vault locked");
        const s = generateStealthDestination();
        oneTime = s.stealthAddress;
        await vault.savePosition({
          owner: walletAddr,
          id: [tk.address, oneTime].join("-").toLowerCase(),
          tokenAddress: tk.address,
          tokenSymbol: tk.symbol,
          stealthAddress: oneTime,
          stealthPrivateKey: s.stealthPrivateKey,
          ephemeralPubKey: s.ephemeralPubKey,
          viewTag: s.viewTag,
          source: "stealth_buy",
          createdAt: Date.now(),
        });
        const router = new ethers.Contract(
          health.addresses.router,
          ZEROXFOUR_ROUTER_ABI,
          signer,
        );
        tx = await router.stealthBuy.populateTransaction(
          tk.address,
          oneTime,
          minimum,
          s.ephemeralPubKey,
          s.viewTag,
          { value: input },
        );
        vault.assertOpen();
      } else {
        const core = new ethers.Contract(
          health.addresses.core,
          OPENFOUR_CORE_ABI,
          signer,
        );
        tx = trade.sell
          ? await core.sell.populateTransaction(
              tk.address,
              input,
              minimum,
              0n,
              "0x",
            )
          : await core.buyByBudget.populateTransaction(
              tk.address,
              input,
              minimum,
              0n,
              "0x",
              { value: input },
            );
      }
      const receipt = await send(tx);
      const fill = verifyTrade(
        health,
        trade,
        {
          hash,
          token: tk.address,
          trader: userAddr,
          pair: pool ? tk.pcsPair : null,
          oneTime,
        },
        receipt,
      );
      setSwapNote(undefined);
      setSwapInput("");
      setQuote(undefined);
      onFill(fill);
      await Promise.allSettled([onRefresh()]);
      holdings.reload();
    } catch (err: any) {
      const text =
        err?.message === "Expired quote"
          ? l(
              "Quote expired. Review the latest amounts before swapping.",
              "报价已过期，请重新核对交易。",
            )
          : err?.message === "Reverted"
            ? l(
                "Transaction reverted. Check the network fee in your wallet.",
                "交易已回退，请在钱包核对网络费。",
              )
            : err?.code === "INSUFFICIENT_FUNDS"
              ? l(
                  "Not enough funds for this amount and gas.",
                  "余额不足以支付交易金额和网络费。",
                )
              : err?.action === "estimateGas"
                ? l(
                    "Could not simulate this transaction. Check your limits and refresh the quote.",
                    "交易预估未通过，请核对额度并刷新报价。",
                  )
                : submitted && !walletRejected(err)
                  ? approval
                    ? l(
                        "Approval unverified. No swap requested. Check wallet activity.",
                        "授权尚未核实，未发起兑换。请核对钱包记录。",
                      )
                    : l(
                        "Swap unverified. Check wallet activity before trying again.",
                        "兑换结果尚未核实，请先核对钱包记录，避免重复提交。",
                      )
                  : friendlyError(err, lang === "zh");
      setSwapNote({ text, hash });
    } finally {
      rpc.destroy();
      swapLock.current = false;
      setBusy(false);
    }
  }
  function reviewExit(pos: StealthPosition, raw: boolean) {
    if (!health || !vault || busy) return;
    const held = positionReading(holdings, pos.id);
    if (held.state !== "known" || held.value <= 0n) {
      notify(
        l(
          "Balance not confirmed. Retry before selling or withdrawing.",
          "余额尚未确认，请重试后再卖出或提取。",
        ),
        "err",
      );
      return;
    }
    try {
      const recipient = ethers.getAddress(payoutAddr.trim());
      if (
        [
          ethers.ZeroAddress,
          tk.address,
          health.addresses.router,
          pos.stealthAddress,
        ].some((a) => a.toLowerCase() === recipient.toLowerCase())
      )
        throw Error("Invalid recipient");
      const minimum = raw ? 0n : ethers.parseEther(minExit);
      if (!raw && minimum <= 0n) throw Error("Invalid minimum");
      setExitReview({
        id: pos.id,
        amount: held.value,
        viaRelay: useRelayerExit,
        raw,
        recipient,
        minimum,
      });
    } catch {
      notify(
        l(
          "Check the receiving wallet and minimum amount.",
          "请检查收款钱包和最低接收量。",
        ),
        "err",
      );
    }
  }
  async function handleStealthExit() {
    if (!health || !vault || !exitReview || busy) return;
    const pos = tokenStealthPositions.find((p) => p.id === exitReview.id);
    if (!pos) return;
    const {
      amount: bal,
      raw: withdrawRawTokens,
      viaRelay,
      recipient: targetPayout,
      minimum,
    } = exitReview;
    if (bal <= 0n || (viaRelay && relayPaused)) return;
    setBusy(true);
    setExitReview(undefined);
    const provider = new ethers.JsonRpcProvider(health.rpcUrl, health.chainId, {
      cacheTimeout: -1,
    });
    let signed = false;
    try {
      const router = new ethers.Contract(
        health.addresses.router,
        ZEROXFOUR_ROUTER_ABI,
        provider,
      );
      if (
        (await router.stealthBalances(pos.tokenAddress, pos.stealthAddress)) !==
        bal
      ) {
        holdings.reload();
        return notify(
          l(
            "Balance changed. Review your position again.",
            "余额变动，请重新核对持仓。",
          ),
          "err",
        );
      }
      const nonce = BigInt(await router.stealthNonces(pos.stealthAddress));
      const latest = await provider.getBlock("latest");
      const deadline = BigInt(
        (latest?.timestamp ?? Math.floor(Date.now() / 1000)) + 900,
      );

      const order = {
        token: pos.tokenAddress,
        stealthOwner: pos.stealthAddress,
        amount: bal.toString(),
        minBnbOut: minimum.toString(),
        payoutRecipient: targetPayout,
        relayerFeeBps: withdrawRawTokens || !viaRelay ? 0 : 50,
        nonce: nonce.toString(),
        deadline: deadline.toString(),
        withdrawRawTokens,
      };
      if (!vault) throw Error("Vault locked");
      vault.assertOpen();
      const signature = await signStealthExitOrder({
        chainId: health.chainId,
        routerAddress: health.addresses.router,
        stealthPrivateKey: pos.stealthPrivateKey,
        order,
      });

      vault.assertOpen();
      let txHash: string;
      if (viaRelay) {
        signed = true;
        ({ txHash } = await apiPost<{ txHash: string }>(
          "/api/relay/stealth-exit",
          { order, signature },
          AbortSignal.timeout(30000),
        ));
      } else {
        const signer = await getSigner();
        txHash = await submitWalletExit(
          health,
          signer,
          walletAddr,
          order,
          signature,
          () => vault.assertOpen(),
          (hash) => {
            signed = true;
            setExitPending(hash);
          },
        );
      }
      const settled = await verifyExit(health, txHash, order, signature);
      setExitPending("");
      setExitReceipt({
        owner: walletAddr,
        token: tk.address,
        recipient: targetPayout,
        txHash,
        ...settled,
        raw: withdrawRawTokens,
      });
      setExit("");
      setSwapInput("");
      setQuote(undefined);
      setRailTab("buy");
      notify(
        withdrawRawTokens
          ? `${t.toastStealthWithdrew} (${shortAddr(targetPayout)})`
          : `${l("Sale confirmed", "卖出已确认")} (+${Number(settled.net).toFixed(5)} BNB → ${shortAddr(targetPayout)})`,
        "ok",
      );
      await onRefresh();
      holdings.reload();
    } catch (err: any) {
      if (!signed && walletRejected(err)) {
        notify(l("Wallet submission cancelled.", "已取消钱包提交。"), "err");
      } else if (signed) {
        notify(
          l(
            "Exit unverified. Check activity before signing again.",
            "暂未核实退出结果，请先检查交易记录，避免重复签名。",
          ),
          "err",
        );
        await Promise.allSettled([onRefresh()]);
        holdings.reload();
      } else notify(friendlyError(err, lang === "zh"), "err");
    } finally {
      provider.destroy();
      setBusy(false);
    }
  }

  async function handleTestSniper() {
    if (paused || !health) return;
    setBusy(true);
    try {
      const sniper = await localSigner(health, 4);
      const core = new ethers.Contract(
        health.addresses.core,
        OPENFOUR_CORE_ABI,
        sniper,
      );
      await core.buyByBudget.staticCall(
        tk.address,
        ethers.parseEther("0.2"),
        1n,
        0n,
        "0x",
        {
          value: ethers.parseEther("0.2"),
        },
      );
      notify(t.toastSniperOpen, "err");
    } catch (error) {
      if (
        ethers.isError(error, "CALL_EXCEPTION") &&
        error.data
          ?.toLowerCase()
          .includes(ethers.id("SealedWindowActive(uint64)").slice(2, 10))
      )
        notify(t.toastSniperBlocked, "ok");
      else
        notify(
          l(
            "Could not confirm the early-buy restriction.",
            "未能核实提前购买限制。",
          ),
          "err",
        );
    } finally {
      setBusy(false);
    }
  }

  async function handleAdvanceWindow() {
    if (paused || !p) return;
    setBusy(true);
    try {
      let delta = 305;
      if (blockTs < p.commitEnd) delta = p.commitEnd - blockTs + 5;
      else if (blockTs < p.revealEnd) delta = p.revealEnd - blockTs + 5;
      await apiPost("/api/dev/advance-time", { seconds: delta });
      await onRefresh();
      notify(`${t.toastTimeAdvanced} (+${delta}s)`, "ok");
    } catch (err: any) {
      notify(friendlyError(err, lang === "zh"), "err");
    } finally {
      setBusy(false);
    }
  }

  const copyText = (val: string) => {
    navigator.clipboard?.writeText(val);
    notify(t.copied, "ok");
  };

  const progressPct = Math.min(
    100,
    (parseFloat(tk.totalRaised) /
      Math.max(0.0001, parseFloat(tk.raiseAmount))) *
      100,
  );
  // Any stored one-time account opens the tab, even while its balance is
  // unreadable, so a failed read never hides the exit controls.
  const stealthTabVisible = tokenStealthPositions.length > 0;

  const countdownTarget =
    phase === 0 ? p?.commitEnd : phase === 1 ? p?.revealEnd : null;
  const countdownText = countdownTarget
    ? fmtCountdown(countdownTarget, liveNowTs)
    : null;

  // Percent shortcuts only make sense from a confirmed balance. An unreadable
  // balance must never be treated as zero.
  const setPctInput = (pct: number) => {
    if (balanceReading.state !== "known") return;
    if (railTab === "buy") {
      const b = balanceReading.value;
      const avail =
        b > ethers.parseEther("0.01") ? b - ethers.parseEther("0.01") : 0n;
      const val = (avail * BigInt(pct)) / 100n;
      setSwapInput(ethers.formatEther(val));
    } else {
      const val = (balanceReading.value * BigInt(pct)) / 100n;
      setSwapInput(ethers.formatUnits(val, 18));
    }
  };

  const zh = lang === "zh",
    l = (a: string, b: string) => (zh ? b : a),
    sealed = phase < 2,
    selling = railTab === "sell",
    pool = phase === 3;
  const px = price(tk),
    a = sealed ? actualSpend : swapInput,
    valid = a.length <= 80 && /^\d*\.?\d{0,18}$/.test(a) && +a > 0;
  // A trade that depends on the wallet balance stays blocked until that
  // balance is confirmed on the same pinned block.
  const balanceUnavailable = !sealed && balanceReading.state !== "known";
  const insufficient =
    !!walletAddr &&
    !sealed &&
    balanceReading.state === "known" &&
    valid &&
    ethers.parseEther(a) > balanceReading.value;
  const amount = (n: bigint | null) =>
    n == null ? "—" : fmtCompactNum(ethers.formatEther(n), 7);
  const bnb = <Bnb />,
    coin = (
      <>
        <Avatar token={tk} size={20} />
        {tk.symbol}
      </>
    );
  const formattedTime = (n: number) => scheduleTime(n, wallOffset, zh);
  const eligibilityInfo =
    eligibility === "failed" ? (
      <>
        <p role="alert">
          {l(
            "Could not verify the allowlist. Try again before depositing.",
            "暂时无法核验白名单，请重试后再认购。",
          )}
        </p>
        <button className="gray" onClick={() => setAttempt((n) => n + 1)}>
          {l("Retry verification", "重新核验")}
        </button>
      </>
    ) : eligibility === "missing" ? (
      <p>{t.zkPassStatusMissing}</p>
    ) : zkEligible ? (
      <p>
        {t.zkPassStatusOk}{" "}
        {l(
          "Your receipt will include the private proof inputs. Back it up after confirmation.",
          "凭证会保存生成证明所需的私密资料，请在认购成功后加密备份。",
        )}
      </p>
    ) : (
      <p>{l("Verifying allowlist…", "正在核验白名单…")}</p>
    );
  const needsVault =
    !!walletAddr &&
    !vault &&
    (sealed || (phase === 2 && !selling && stealthOn));
  const canOrder =
    valid &&
    phase === 0 &&
    penaltyBps !== undefined &&
    terms.valid &&
    zkEligible &&
    Math.max(liveNowTs, blockTs) < (p?.commitEnd ?? 0);
  const pendingMinText = fmtCompactNum(
    ethers.formatEther(terms.pendingMinimum),
    6,
  );
  const participantCapText = fmtCompactNum(
    ethers.formatEther(terms.participantCap),
    6,
  );
  const show = () =>
    document.getElementById("action")?.scrollIntoView({ behavior: "smooth" });
  const mobile =
    typeof document !== "undefined" ? document.getElementById("mobile") : null;
  const change = (v: "buy" | "sell" | "stealth") => {
    if (!busy && railTab !== v) {
      setSwapInput("");
      setQuote(undefined);
      setRailTab(v);
    }
  };
  const networkLink = (src?: string) =>
    src && /^https?:\/\//i.test(src) ? src : undefined;
  const summary = sealed ? (
    <>
      <KV label={l("Public deposit", "公开押金")}>
        <Bnb>{bucket || "—"}</Bnb>
      </KV>
      <KV label={l("Budget", "预算")}>
        <Bnb>{actualSpend}</Bnb>
      </KV>
      <KV label={l("Creator buy fee", "项目买入费")}>
        {tk.buyFeeBps === undefined ? "—" : tk.buyFeeBps / 100 + "%"}
      </KV>
      <KV label={l("Current late fee", "当前逾期费率")}>
        {penaltyBps === undefined ? "—" : Number(penaltyBps) / 100 + "%"}
      </KV>
      {penaltyBps !== undefined && bucket && (
        <LateCost bucket={bucket} bps={penaltyBps} zh={zh} />
      )}
      <KV label={l("Minimum tokens", "最少获得")}>
        {minTokens} {tk.symbol}
      </KV>
      <KV
        label={
          wallOffset !== 0
            ? l("Reveal deadline · est. local", "预计揭晓截止 · 本机时间")
            : l("Reveal deadline", "揭晓截止")
        }
      >
        {formattedTime(p!.revealEnd)}
      </KV>
    </>
  ) : latest ? (
    <TradeTerms trade={latest} token={tk} l={l} pool={pool} />
  ) : null;
  const dest = !selling && !pool && stealthOn;
  const form = (
    <fieldset className="trade-input" disabled={busy}>
      <div className="amount">
        <div className="between">
          <small>
            {sealed ? l("Order budget", "认购预算") : l("You pay", "支付")}
          </small>
          <small>
            {l("Balance", "余额")} {readingAmount(balanceReading)}
          </small>
        </div>
        <div className="between">
          <input
            aria-label="Amount"
            inputMode="decimal"
            placeholder="0.00"
            value={a}
            onChange={(e) => {
              if (sealed) setActualSpend(e.target.value);
              else {
                setQuote(undefined);
                setSwapInput(e.target.value);
              }
            }}
          />
          <span className="currency">{selling ? coin : bnb}</span>
        </div>
        <div className="quick">
          {selling
            ? [10, 25, 50, 100].map((n) => (
                <button
                  key={n}
                  disabled={balanceReading.state !== "known"}
                  onClick={() => setPctInput(n)}
                >
                  {n === 100 ? "Max" : n + "%"}
                </button>
              ))
            : (sealed
                ? ["0.05", "0.1", "0.5", "1"]
                : ["0.1", "0.5", "1", "Max"]
              ).map((x) => (
                <button
                  key={x}
                  disabled={
                    !sealed &&
                    x === "Max" &&
                    balanceReading.state !== "known"
                  }
                  onClick={() =>
                    sealed
                      ? setActualSpend(x)
                      : x === "Max"
                        ? setPctInput(100)
                        : setSwapInput(x)
                  }
                >
                  {x}
                </button>
              ))}
        </div>
      </div>
      {balanceUnavailable && (
        <p role="status" className="notice">
          {l(
            "Wallet balance could not be read. Retry before trading.",
            "暂时无法读取钱包余额，请重试后再交易。",
          )}{" "}
          <button type="button" className="mini gray" onClick={holdings.reload}>
            {l("Retry", "重试")}
          </button>
        </p>
      )}
      {!sealed && (
        <button
          className="flip"
          aria-label="Reverse"
          onClick={() => change(selling ? "buy" : "sell")}
        >
          <Icon name="arrow-down" />
        </button>
      )}
      <div className="amount">
        <small>
          {sealed
            ? l("Deposit tier · public", "锁定档位 · 公开")
            : l("You receive", "预计获得")}
        </small>
        <div className="between">
          <output>
            {sealed ? (valid ? bucket || "—" : "0.0") : amount(quoteOutWei)}
          </output>
          <span className="currency">{selling || sealed ? bnb : coin}</span>
        </div>
      </div>
      {!selling && !pool && (
        <div className="between section">
          <small>{l("Receive in", "接收方式")}</small>
          <div className="switch slips">
            {[l("Wallet", "钱包"), l("One-time", "一次性")].map((s, i) => (
              <button
                key={s}
                onClick={() => setStealthOn(!!i)}
                className={stealthOn === !!i ? "current" : ""}
              >
                {s}
              </button>
            ))}
          </div>
        </div>
      )}
      {dest && (
        <div className="hint">
          {l(
            "Router custody. This browser holds your one-time key. Back up before clearing site data.",
            "Router 托管，密钥保存在当前浏览器。清理数据前请备份。",
          )}
        </div>
      )}
      {sealed ? (
        <>
          <div className="section">
            <label>
              {l("Minimum tokens at reveal", "揭晓时最少获得")}
              <input
                type="number"
                min="0"
                placeholder={l("Enter a limit", "输入最低接收数量")}
                value={minTokens}
                onChange={(e) => setMin(e.target.value)}
              />
            </label>
          </div>
          {!minTokens.trim() && (
            <p className="hint">
              {l(
                "Enter a minimum token amount to enable order review.",
                "请输入最少获得数量，以启用订单核对。",
              )}
            </p>
          )}
          {valid && bucket ? (
            <div className="sealed-terms">
              <KV label={l("Upper bound before fees", "费前理论上限")}>
                {fmtCompactNum(ethers.formatEther(terms.ceiling), 6)}{" "}
                {tk.symbol}
              </KV>
              {terms.pendingMinimum > 0n && (
                <KV label={l("Pending order minimums", "已有订单最低接收量合计")}>
                  {pendingMinText} {tk.symbol}
                </KV>
              )}
              {!terms.tooSmall && (
                <div className="quick">
                  {[90, 95, 99].map((n) => (
                    <button
                      key={n}
                      onClick={() =>
                        setMin(
                          ethers.formatEther(
                            (terms.ceiling * BigInt(n)) / 100n,
                          ),
                        )
                      }
                    >
                      {n}%
                    </button>
                  ))}
                </div>
              )}
              <KV label={l("Unused at full spend", "足额成交剩余")}>
                <Bnb>{terms.change}</Bnb>
              </KV>
              {terms.capExceeded ? (
                <p className="error">
                  {l(
                    `Pending minimums total ${pendingMinText} of ${participantCapText} ${tk.symbol}. This order can require at most ${ethers.formatEther(terms.remainingCap)} ${tk.symbol}. Lower the minimum if there is room.`,
                    `已有订单的最低接收量合计 ${pendingMinText}，个人上限为 ${participantCapText} ${tk.symbol}。本单最低接收量不能超过 ${ethers.formatEther(terms.remainingCap)} ${tk.symbol}。`,
                  )}
                </p>
              ) : terms.tooSmall ? (
                <p className="error">
                  {l(
                    "Budget below the project minimum",
                    "预算低于项目最低购买要求",
                  )}{" "}
                  · {tk.minPurchase} {tk.symbol}
                </p>
              ) : terms.tooHigh ? (
                <p className="error">
                  {l(
                    "Minimum exceeds the upper bound.",
                    "最低接收量超过理论上限。",
                  )}
                </p>
              ) : terms.low ? (
                <p className="notice">
                  {l(
                    "This limit accepts less than half of the upper bound.",
                    "该设置允许以低于理论上限一半的数量成交。",
                  )}
                </p>
              ) : null}
              <p>
                {l(
                  "Calculated locally at the starting price. Earlier fills, fees and your cumulative cap can reduce output. An unmet minimum prevents reveal.",
                  "按起始价在本机估算。先成交的订单、费用和累计限额会影响数量。未达到最低接收量时无法揭晓。",
                )}
              </p>
              <p className="hint">
                {l(
                  "Pending minimums include only confirmed orders saved on this device. Earlier fills may consume more of the cap, and orders on another device may be absent.",
                  "仅统计本机保存的已确认订单。先揭晓的订单可能占用更多额度，其他设备上的订单可能未计入。",
                )}
              </p>
            </div>
          ) : valid ? (
            <p className="error">
              {l("Maximum deposit 2 BNB", "押金档位最高 2 BNB")}
            </p>
          ) : null}
          {p?.zkEnabled &&
            (vault ? (
              eligibilityInfo
            ) : (
              <p>
                {l(
                  "Open your vault to verify eligibility.",
                  "打开保险库核验白名单资格。",
                )}
              </p>
            ))}
        </>
      ) : (
        <>
          <div className="between section">
            <small>{l("Slippage", "滑点")}</small>
            <div className="switch slips">
              {SLIPPAGES.map((v) => (
                <button
                  key={v.label}
                  className={v.bps === slippageBps ? "current" : ""}
                  onClick={() => setSlippageBps(v.bps)}
                >
                  {v.label}
                </button>
              ))}
            </div>
          </div>
          {insufficient ? (
            <p role="status" className="error">
              {l("Insufficient wallet balance", "钱包余额不足")}
            </p>
          ) : valid && quoteOutWei > 0n ? (
            summary
          ) : valid && noQuote ? (
            <p className="notice" role="status">
              {l(
                "Quote unavailable. Check the amount or try again on the next block.",
                "暂无可用报价，请检查数量或等待下一区块。",
              )}
            </p>
          ) : valid && !paused ? (
            <p>{l("Waiting for a valid quote", "等待有效报价")}</p>
          ) : null}
        </>
      )}
      <button
        className="wide primary"
        disabled={
          busy ||
          (!!walletAddr &&
            !needsVault &&
            (sealed
              ? !canOrder
              : !valid ||
                balanceUnavailable ||
                insufficient ||
                quoteOutWei <= 0n))
        }
        onClick={() =>
          !walletAddr
            ? onConnect()
            : needsVault
              ? openVault()
              : sealed
                ? (reviewDrafts(""), setModal("order"))
                : latest && (setReview(latest), setModal("swap"))
        }
      >
        {paused
          ? l("Trading paused", "暂停交易")
          : busy
            ? "…"
            : !walletAddr
              ? l("Connect wallet", "连接钱包")
              : needsVault
                ? l("Open vault", "打开保险库")
                : sealed
                  ? penaltyBps === undefined
                    ? l("Checking late fee…", "正在核对逾期费率…")
                    : l("Review order", "核对认购")
                  : l("Review swap", "核对交易")}
      </button>
      <div className="hint">
        {sealed
          ? l(
              "Reveal before the deadline. Each order counts toward the same " +
                (p?.zkEnabled ? "identity" : "wallet") +
                " cap. Orders that cannot fill may incur a late fee.",
              "请按时揭晓。同一" +
                (p?.zkEnabled ? "身份" : "钱包") +
                "的订单累计占用额度。无法成交的订单逾期后可能扣费。",
            )
          : pool
            ? "PancakeSwap V2"
            : "OpenFour"}
      </div>
    </fieldset>
  );
  const orderRows = (rows: LocalReceipt[]) =>
    rows.map((r) => (
      <div
        key={r.commitId}
        data-order-focus={focusOrder === r.commitId ? true : undefined}
        tabIndex={-1}
        className="note section"
      >
        <Copy value={r.commitId} />
        <KV label={l("Budget", "认购金额")}>
          <Bnb>{r.actualSpendBnb}</Bnb>
        </KV>
        <OrderInfo
          state={stateOf(r)}
          receipt={r}
          privacy={p}
          penaltyBps={penaltyBps}
          now={liveNowTs}
          wallOffset={wallOffset}
          zh={zh}
        />
        {stateOf(r) === "reveal" ? (
          <>
            {p?.zkEnabled &&
              (r.witness && witnessFor(r) ? (
                <p>
                  {l(
                    "Using the ZK path saved with this order.",
                    "本次揭晓使用认购时保存的 ZK 资格路径。",
                  )}
                </p>
              ) : r.witness ? (
                <p role="alert">
                  {l(
                    "Saved path does not match this launch.",
                    "保存的资格路径与本次发行不匹配。",
                  )}
                </p>
              ) : (
                eligibilityInfo
              ))}
            {revealNote?.id === r.commitId && (
              <div role="status">
                <p>{revealNote.message}</p>
                {revealNote.canSwitch && useRelayerReveal && (
                  <button
                    className="gray wide"
                    disabled={busy}
                    onClick={() => {
                      setUseRelayerReveal(false);
                      setRevealNote(undefined);
                    }}
                  >
                    {l("Switch to wallet", "改用钱包揭晓")}
                  </button>
                )}
              </div>
            )}
            <button
              className="primary wide"
              disabled={
                busy ||
                (relayPaused && useRelayerReveal) ||
                (!!p?.zkEnabled && !witnessFor(r)) ||
                liveNowTs >= (p?.revealEnd ?? 0)
              }
              onClick={() => handleReveal(r)}
            >
              {workingId === r.commitId
                ? provingStep || l("Checking on chain…", "正在核对链上状态…")
                : useRelayerReveal
                  ? l("Reveal & buy", "揭晓并购买")
                  : l("Reveal with wallet", "用钱包签名揭晓")}
            </button>
          </>
        ) : stateOf(r) === "refund" ? (
          <button
            className="primary wide"
            disabled={busy || penaltyBps == null}
            onClick={() =>
              penaltyBps != null &&
              reviewRefund({ receipt: r, fee: penaltyBps })
            }
          >
            {l("Refund expired deposit", "退回逾期押金")}
          </button>
        ) : (
          <small>{orderLabel(stateOf(r), zh)}</small>
        )}
      </div>
    ));
  function chainRecord(value: string) {
    const href = explorerLink(health?.chainId, value);
    if (!href) return <Copy value={value} />;
    const title = l("View on BscScan", "在 BscScan 查看");
    return (
      <span className="inline">
        <Copy value={value} />
        <a
          className="ico gray"
          href={href}
          title={title}
          aria-label={title}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
        >
          <Icon name="external-link" size={14} />
        </a>
      </span>
    );
  }
  const tabs = [
    l("Activity", "动态"),
    l("Allocation", "发行分配"),
    l("Privacy", "隐私"),
    ...(pool ? [l("Pool", "池子")] : []),
  ];
  return (
    <>
      {paused && (
        <div className="notice between" role="status">
          <span>
            {l(
              "Updates paused. Showing the last available data. Your input is preserved.",
              "行情更新中断，当前显示上次数据。已保留输入，恢复后请重新核对。",
            )}
          </span>
          <button className="mini gray" onClick={onRefresh}>{l("Retry", "重试")}</button>
        </div>
      )}
      {health && settled && vault && (
        <OrderResult
          key={settled.commitId}
          receipt={settled}
          health={health}
          zh={zh}
          close={() => showResult("")}
        />
      )}
      {refundReview && health && vault && (
        <RefundDialog
          review={refundReview}
          health={health}
          vault={vault}
          getSigner={getSigner}
          onRefresh={onRefresh}
          zh={zh}
          close={() => reviewRefund(undefined)}
        />
      )}
      <div className="between crumb">
        <button className="gray" onClick={onBack}>
          <Icon name="arrow-left" />
          {l("Markets", "市场")}
        </button>
        <div className="row">
          <button
            className="ico gray"
            title={l("Copy project link", "复制项目链接")}
            aria-label={l("Copy project link", "复制项目链接")}
            onClick={async () => {
              try {
                const link = new URL(
                  projectLink(tk.address),
                  window.location.origin + window.location.pathname,
                );
                await navigator.clipboard.writeText(link.href);
                notify(
                  health?.chainId === 31337
                    ? l(
                        "Local link copied · works on this device",
                        "已复制本地链接，仅此设备可访问",
                      )
                    : l("Link copied", "已复制项目链接"),
                );
              } catch {
                notify(
                  l("Copy the link from the address bar", "请从地址栏复制链接"),
                  "err",
                );
              }
            }}
          >
            <Icon name="share-2" />
          </button>
          {favorite}
          {health?.chainId === 31337 && sealed && (
            <button className="gray" onClick={() => setModal("clock")}>
              <Icon name="timer" />
              {l("Fork clock", "分叉时钟")}
            </button>
          )}
        </div>
      </div>
      <div className="grid">
        <div className="stack mainstack">
          <section className="panel between identity">
            <div className="id">
              <Avatar token={tk} size={52} chain />
              <div>
                <div className="tags">
                  <b className="titlecoin">{tk.symbol}</b>
                  <span className="muted cut">{tk.name}</span>
                </div>
                <div className="tags">
                  <span className="pill">
                    <Icon name="bnb" size={13} />
                    BNB Chain
                  </span>
                  {chainRecord(tk.address)}
                  {(
                    [
                      ["globe", tk.metadata?.website],
                      ["xbrand", tk.metadata?.twitter],
                      ["telegram", tk.metadata?.telegram],
                    ] as const
                  ).map(
                    ([icon, url]) =>
                      networkLink(url) && (
                        <a
                          key={icon}
                          className="btn gray mini"
                          title={url}
                          href={url}
                          target="_blank"
                          rel="noreferrer"
                        >
                          <Icon name={icon} />
                        </a>
                      ),
                  )}
                </div>
              </div>
            </div>
            <div className="stats">
              <Stat
                label={
                  sealed ? l("Starting price", "发行起价") : l("Price", "价格")
                }
              >
                <Bnb>{px ? fmtPrice(px) : "—"}</Bnb>
              </Stat>
              {sealed ? (
                <>
                  <Stat label={l("Fixed tranche", "固定价额度")}>
                    {fmtCompactNum(tk.sealedSupplyCap)}
                  </Stat>
                  <Stat label={l("Access", "资格")}>
                    {p?.zkEnabled ? "ZK" : l("Public", "公开")}
                  </Stat>
                </>
              ) : (
                <>
                  <Stat label="FDV">
                    <Bnb>{px ? fmtCompactNum(px * +tk.maxSupply, 4) : "—"}</Bnb>
                  </Stat>
                  <Stat label="24h">
                    <Change value={tk.change24h} />
                  </Stat>
                  <Stat
                    label={
                      pool
                        ? l("Pool vol · 24h", "池内成交 · 24h")
                        : l("Curve vol · 24h", "曲线成交 · 24h")
                    }
                  >
                    <Bnb>
                      {tk.volume24h == null
                        ? "—"
                        : fmtCompactNum(tk.volume24h, 6)}
                    </Bnb>
                  </Stat>
                </>
              )}
            </div>
          </section>
          {sealed && p ? (
            <>
              <section className="panel salehero">
                <img className="visual" src="/seal.svg" alt="" />
                <Badge token={tk} zh={zh} />
                <div className="section muted">
                  {phase
                    ? l("Reveal closes in", "距揭晓截止")
                    : l("Orders close in", "距认购截止")}
                </div>
                <div className="big">{countdownText}</div>
                <b>
                  {tk.commitCount}{" "}
                  {l(
                    tk.commitCount === 1 ? "sealed order" : "sealed orders",
                    "笔密封订单",
                  )}
                </b>
                {wallOffset !== 0 && (
                  <small className="schedule-note">
                    {l("Estimated local times", "以下为本机预计时间")}
                  </small>
                )}
                <div className="timeline">
                  {[
                    l("Orders open", "开放认购"),
                    l("Reveal starts", "开始揭晓"),
                    l("Trading starts", "开放交易"),
                  ].map((s, i) => (
                    <div key={s} className={i <= phase ? "on" : ""}>
                      {s}
                      <small>
                        {i
                          ? formattedTime(i === 1 ? p.commitEnd : p.revealEnd)
                          : tk.launchTimestamp
                            ? formattedTime(tk.launchTimestamp)
                            : "#" + tk.blockNumber}
                      </small>
                    </div>
                  ))}
                </div>
              </section>
              <section className="panel">
                <h3>{l("Launch terms", "发射规则")}</h3>
                <p>{tk.metadata?.description}</p>
                {tk.metadata?.cover && (
                  <img className="cover" src={tk.metadata.cover} alt="" />
                )}
                <div className="stats">
                  <Stat label={l("Personal limit", "个人限额")}>
                    {fmtCompactNum(p.maxPerParticipant)} {tk.symbol}
                  </Stat>
                  <Stat label={l("Revealed", "已揭晓")}>{p.revealCount}</Stat>
                  <Stat label={l("Graduation target", "毕业目标")}>
                    <Bnb>{tk.raiseAmount}</Bnb>
                  </Stat>
                </div>
                <div className="notice section">
                  {l(
                    "Orders execute on reveal. Once the fixed tranche sells out, the price rises along the curve.",
                    "订单在揭晓时执行。固定价额度售完后，成交价格沿曲线上升。",
                  )}
                </div>
              </section>
            </>
          ) : (
            <section className="panel noPad chartbox">
              <div className="pad">
                {pool ? (
                  <div className="between">
                    <span className="inline">
                      <Icon name="pcs" size={24} /> PancakeSwap V2
                    </span>
                    <button
                      className="mini gray"
                      onClick={() => {
                        setTab(3);
                        document.getElementById("records")?.scrollIntoView();
                      }}
                    >
                      {l("Migration", "迁移凭证")} ↗
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="between">
                      <b>OpenFour · {pct(progressPct)}</b>
                      <Bnb>
                        {fmtCompactNum(tk.totalRaised, 6)} /{" "}
                        {Number(tk.raiseAmount)}
                      </Bnb>
                    </div>
                    <Bar value={progressPct} />
                  </>
                )}
              </div>
              <PriceChart
                pool={pool}
                candles={detail.candles || []}
                zh={zh}
                theme={theme}
              />
            </section>
          )}
          <section id="records" className="panel noPad">
            <div className="tabs pad">
              {tabs.map((s, i) => (
                <button
                  key={s}
                  className={tab === i ? "selected" : ""}
                  onClick={() => setTab(i)}
                >
                  {s}
                </button>
              ))}
            </div>
            {tab === 0 ? (
              <div className="scroll">
                <table>
                  <thead>
                    <tr>
                      {[
                        l("Block", "区块"),
                        l("Event", "事件"),
                        l("Amount", "数量"),
                        l("Details", "详情"),
                        l("Transaction", "交易"),
                      ].map((x) => (
                        <th key={x}>{x}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {detail.activity.map((x) => (
                      <tr key={x.id}>
                        <td>{x.blockNumber}</td>
                        <td
                          className={
                            x.kind === "buy"
                              ? "up"
                              : x.kind === "sell"
                                ? "down"
                                : ""
                          }
                        >
                          {x.kind}
                        </td>
                        <td>{x.amountPrimary}</td>
                        <td>{x.amountSecondary}</td>
                        <td>{chainRecord(x.txHash)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!detail.activity.length && (
                  <div className="empty">{l("No events yet", "暂无记录")}</div>
                )}
              </div>
            ) : (
              <div className="pad">
                {tab === 1 ? (
                  <Allocation
                    supply={+tk.maxSupply}
                    sale={+tk.saleAmount}
                    fixed={+tk.sealedSupplyCap}
                    zh={zh}
                  />
                ) : tab === 2 ? (
                  <>
                    <KV label="Router">
                      {chainRecord(p?.authorizedRouter || "")}
                    </KV>
                    <KV label="Merkle root">
                      {p?.zkEnabled ? <Copy value={p.zkMerkleRoot} /> : "—"}
                    </KV>
                    {health && (
                      <PublicRecord detail={detail} health={health} zh={zh} />
                    )}
                    {health?.chainId === 31337 && phase === 0 && (
                      <button onClick={handleTestSniper}>
                        {l("Test early buy", "测试提前购买")}
                      </button>
                    )}
                  </>
                ) : (
                  <>
                    <KV label={l("Pair", "交易对")}>
                      {chainRecord(tk.pcsPair || "")}
                    </KV>
                    <KV label={l("Pool reserves", "池内储备")}>
                      {tk.poolTokens && tk.poolQuote ? (
                        <>
                          {fmtCompactNum(+tk.poolTokens)} {tk.symbol} ·{" "}
                          <Bnb>{fmtCompactNum(+tk.poolQuote, 4)}</Bnb>
                        </>
                      ) : (
                        "—"
                      )}
                    </KV>
                    <KV label={l("Migration tx", "迁移交易")}>
                      {chainRecord(tk.migrationTxHash || "")}
                    </KV>
                    <KV label={l("Raised", "募集")}>
                      <Bnb>{fmtCompactNum(tk.totalRaised, 6)}</Bnb>
                    </KV>
                  </>
                )}
              </div>
            )}
          </section>
        </div>
        <aside className="stack side">
          <div id="action" className="stack">
            {!sealed && expiredReceipts.length > 0 && (
              <section className="panel">{orderRows(expiredReceipts)}</section>
            )}
            <section className="panel">
              {sealed ? (
                <>
                  <h2>
                    {phase === 0
                      ? l("Place sealed order", "密封认购")
                      : l("Reveal orders", "揭晓订单")}
                  </h2>
                  {phase === 0 ? (
                    <>
                      {busy && depositTx && (
                        <p role="status" className="notice">
                          {l("Confirming deposit", "正在核对押金")}{" "}
                          <Copy value={depositTx} />
                        </p>
                      )}
                      {!busy && drafts.length > 0 && (
                        <div className="notice section">
                          <b>
                            {l(
                              "Previous deposit not verified",
                              "有押金尚未核实",
                            )}
                          </b>
                          <p>
                            {l(
                              "Check your wallet and History before placing another order.",
                              "再次认购前请核对钱包交易和资产历史。",
                            )}
                          </p>
                          {drafts.map(
                            (d) =>
                              d.depositTx && (
                                <KV
                                  key={d.commitHash}
                                  label={l("Deposit transaction", "押金交易")}
                                >
                                  <Copy value={d.depositTx} />
                                </KV>
                              ),
                          )}
                        </div>
                      )}
                      {pendingReceipts.length > 0 && (
                        <div className="order-saved">
                          <button className="wide gray" onClick={onOrders}>
                            <Icon name="bell" />
                            {l("Saved orders", "已认购")} ·{" "}
                            {pendingReceipts.length} <Icon name="arrow-right" />
                          </button>
                          {orderRows(
                            pendingReceipts.filter(
                              (r) => r.commitId === focusOrder,
                            ),
                          )}
                        </div>
                      )}
                      {form}
                    </>
                  ) : !walletAddr ? (
                    <button className="primary wide" onClick={onConnect}>
                      {l("Connect wallet", "连接钱包")}
                    </button>
                  ) : !vault ? (
                    <button className="wide primary" onClick={openVault}>
                      {l("Open vault to see orders", "打开保险库查看订单")}
                    </button>
                  ) : pendingReceipts.length ? (
                    <>
                      <label className="row">
                        <input
                          type="checkbox"
                          checked={useRelayerReveal}
                          disabled={busy}
                          onChange={(e) =>
                            setUseRelayerReveal(e.target.checked)
                          }
                        />
                        {l("Use relayer", "通过中继揭晓")}
                      </label>
                      {relayPaused && useRelayerReveal && (
                        <p role="status" className="notice">
                          {l(
                            "Relayer unavailable. Check activity, then turn off the relayer to reveal with your wallet.",
                            "中继暂不可用。请先核对交易记录，再关闭中继，使用钱包揭晓。",
                          )}
                        </p>
                      )}
                      <p>
                        {l(
                          useRelayerReveal
                            ? "Your budget and recipient go to the relayer and become public on reveal."
                            : "Your wallet pays gas. The budget and recipient become public.",
                          useRelayerReveal
                            ? "中继会收到预算和接收地址，揭晓后两者公开。"
                            : "钱包需支付 Gas。预算与接收地址在揭晓后公开。",
                        )}
                      </p>
                    </>
                  ) : checkingOrders ? (
                    <p>{l("Checking on-chain orders…", "正在核对链上订单…")}</p>
                  ) : (
                    <p>
                      {l(
                        "No orders awaiting reveal. Public trading opens after the deadline.",
                        "暂无待揭晓订单，截止后开放交易。",
                      )}
                    </p>
                  )}

                  {orderRows(pendingReceipts)}
                </>
              ) : (
                <>
                  <div className="switch">
                    <button
                      className={railTab === "buy" ? "buy" : ""}
                      onClick={() => change("buy")}
                    >
                      {l("Buy", "买入")}
                    </button>
                    <button
                      className={selling ? "sell" : ""}
                      onClick={() => change("sell")}
                    >
                      {l("Sell", "卖出")}
                    </button>
                    {stealthTabVisible && (
                      <button
                        className={railTab === "stealth" ? "current" : ""}
                        onClick={() => change("stealth")}
                      >
                        {l("One-time", "一次性")}
                      </button>
                    )}
                  </div>
                  {swapNote && (
                    <div className="notice section" role="status">
                      {swapNote.text}{" "}
                      {swapNote.hash && <Copy value={swapNote.hash} />}
                      {!busy && (
                        <button
                          className="mini"
                          onClick={() => setSwapNote(undefined)}
                        >
                          {l("Dismiss", "收起")}
                        </button>
                      )}
                    </div>
                  )}
                  {walletAddr && !vault && (
                    <button className="wide gray" onClick={openVault}>
                      {l(
                        "Open vault for private positions",
                        "打开保险库查看一次性账户",
                      )}
                    </button>
                  )}
                  {exitReceipt &&
                    exitReceipt.owner === walletAddr &&
                    exitReceipt.token === tk.address && (
                      <div className="note section" role="status">
                        <div className="between">
                          <b>
                            {exitReceipt.raw
                              ? l("Withdrawal complete", "提取成功")
                              : l("Sale complete", "卖出成功")}
                          </b>
                          <button
                            className="mini"
                            onClick={() => setExitReceipt(null)}
                          >
                            {l("Dismiss", "收起")}
                          </button>
                        </div>
                        <KV label={l("Received", "实际到账")}>
                          {exitReceipt.raw ? (
                            exitReceipt.net + " " + tk.symbol
                          ) : (
                            <Bnb>{exitReceipt.net}</Bnb>
                          )}
                        </KV>
                        {!exitReceipt.raw && (
                          <KV label={l("Relay fee", "中继费")}>
                            <Bnb>{exitReceipt.fee}</Bnb>
                          </KV>
                        )}
                        <KV label={l("Recipient", "收款地址")}>
                          {chainRecord(exitReceipt.recipient)}
                        </KV>
                        <KV label={l("Transaction", "交易哈希")}>
                          {chainRecord(exitReceipt.txHash)}
                        </KV>
                      </div>
                    )}
                  {exitPending && (
                    <KV label={l("Check transaction", "请核对交易")}>
                      {chainRecord(exitPending)}
                    </KV>
                  )}
                  {railTab !== "stealth" ? (
                    form
                  ) : (
                    <div className="section exit-fields">
                      <fieldset className="exit-mode">
                        <legend>{l("Submit with", "提交方式")}</legend>
                        <div>
                          {[true, false].map((relay) => (
                            <button
                              type="button"
                              key={String(relay)}
                              className={
                                relay === useRelayerExit ? "selected" : "gray"
                              }
                              disabled={busy}
                              aria-pressed={relay === useRelayerExit}
                              onClick={() => setUseRelayerExit(relay)}
                            >
                              {relay
                                ? l("Relayer", "中继")
                                : l("My wallet", "我的钱包")}
                            </button>
                          ))}
                        </div>
                      </fieldset>
                      {useRelayerExit && relayPaused && (
                        <p role="status" className="notice">
                          {l(
                            "Relayer unavailable. Check activity before switching to your wallet.",
                            "中继暂不可用，请先核对交易记录再切换到钱包。",
                          )}
                        </p>
                      )}
                      <label>
                        {l("Recipient", "收款地址")}
                        <input
                          value={payoutAddr}
                          onChange={(e) => setPayoutAddr(e.target.value)}
                        />
                      </label>
                      <label>
                        {l(
                          "Minimum BNB before relay fee",
                          "扣除中继费前最低 BNB",
                        )}
                        <input
                          value={minExit}
                          onChange={(e) => setExit(e.target.value)}
                        />
                      </label>
                      <p>
                        {l(
                          useRelayerExit
                            ? "Full balance · 0.5% relay fee on sales. Withdrawals carry no relay fee."
                            : "Your wallet pays gas. The submitting wallet is publicly linked to the one-time account.",
                          useRelayerExit
                            ? "全额操作 · 卖出收取 0.5% 中继费，提取代币不收中继费。"
                            : "钱包支付网络费，提交钱包与一次性账户将在链上公开关联。",
                        )}
                      </p>
                      {readingsLoading && tokenStealthPositions.length > 0 && (
                        <p role="status">
                          {l(
                            "Loading one-time balances…",
                            "正在读取一次性账户余额…",
                          )}
                        </p>
                      )}
                      {!readingsLoading && (
                        <>
                          {readingsProblem && tokenStealthPositions.length > 0 && (
                            <p role="alert" className="notice">
                              {l(
                                "One-time balances could not all be read. Retry before selling or withdrawing.",
                                "部分一次性账户余额读取失败，请在卖出或提取前重试。",
                              )}{" "}
                              <button
                                type="button"
                                className="mini gray"
                                onClick={holdings.reload}
                              >
                                {l("Retry balances", "重试读取余额")}
                              </button>
                            </p>
                          )}
                          {tokenStealthPositions.map((pos) => {
                            const held = positionReading(holdings, pos.id);
                            if (held.state === "known" && held.value === 0n)
                              return null;
                            const known = held.state === "known";
                            return (
                              <div key={pos.id}>
                                <KV label={shortAddr(pos.stealthAddress)}>
                                  {known
                                    ? `${fmtCompactNum(ethers.formatEther(held.value), 7)} ${tk.symbol}`
                                    : held.state === "loading"
                                      ? "…"
                                      : `— ${tk.symbol} · ${l("balance unreadable", "余额未确认")}`}
                                </KV>
                                <button
                                  className="gray"
                                  disabled={
                                    busy ||
                                    !known ||
                                    (useRelayerExit && relayPaused) ||
                                    !(+minExit > 0)
                                  }
                                  onClick={() => reviewExit(pos, false)}
                                >
                                  {l("Sell all", "全部卖出")}
                                </button>
                                <button
                                  disabled={
                                    busy ||
                                    !known ||
                                    (useRelayerExit && relayPaused)
                                  }
                                  onClick={() => reviewExit(pos, true)}
                                >
                                  {l("Withdraw tokens", "提取代币")}
                                </button>
                              </div>
                            );
                          })}
                          {!tokenStealthPositions.length && (
                            <p>
                              {l(
                                "No one-time accounts for this project.",
                                "此项目暂无一次性账户。",
                              )}
                            </p>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </>
              )}
            </section>
          </div>
          <section className="panel">
            <h3>{l("Token info", "代币信息")}</h3>
            <KV label={l("Contract", "合约")}>{chainRecord(tk.address)}</KV>
            <KV label={l("Creator", "创建人")}>{chainRecord(tk.creator)}</KV>
            <KV label={l("Supply", "总量")}>{fmtCompactNum(tk.maxSupply)}</KV>
            {!sealed && <p>{tk.metadata?.description}</p>}
            <button className="mini violet" onClick={() => setModal("privacy")}>
              <Icon name="shield-check" />
              {l("What stays private?", "哪些信息会公开？")}
            </button>
          </section>
        </aside>
      </div>
      {mobile && !paused &&
        createPortal(
          <div className="cta row">
            {sealed ? (
              <button className="primary" onClick={show}>
                {phase ? l("Reveal", "揭晓") : l("Order", "认购")}
              </button>
            ) : (
              <>
                <button
                  className="mobileBuy"
                  onClick={() => {
                    change("buy");
                    show();
                  }}
                >
                  {l("Buy", "买入")}
                </button>
                <button
                  className="mobileSell"
                  onClick={() => {
                    change("sell");
                    show();
                  }}
                >
                  {l("Sell", "卖出")}
                </button>
              </>
            )}
          </div>,
          mobile,
        )}
      {saved && confirmed && vault && p && (
        <Dialog
          title={
            saved.recovered
              ? l("Order recovered", "已找回认购回执")
              : l("Deposit confirmed", "押金已确认")
          }
          close={() => setSaved(undefined)}
        >
          <div className="receipt-hero">
            <Avatar token={tk} size={42} chain />
            <div>
              <strong>
                {tk.symbol} · {l("Sealed order", "密封认购")}
              </strong>
              <small>
                {l(
                  "Receipt saved in your encrypted vault",
                  "凭证已存入本机加密保险库",
                )}
              </small>
            </div>
          </div>
          <KV label={l("Public deposit", "公开押金")}>
            <Bnb>{confirmed.bucketBnb}</Bnb>
          </KV>
          <KV label={l("Private budget", "个人预算")}>
            <Bnb>{confirmed.actualSpendBnb}</Bnb>
          </KV>
          <KV label={l("Transaction", "交易哈希")}>
            <Copy value={saved.hash} />
          </KV>
          <div className="receipt-next">
            <strong>
              {l("Come back to reveal and buy", "下一步 · 回来揭晓并购买")}
            </strong>
            <OrderInfo
              receipt={confirmed}
              privacy={p}
              state={orderStatus(1, p, blockTs)}
              now={liveNowTs}
              wallOffset={wallOffset}
              zh={zh}
              penaltyBps={penaltyBps}
            />
          </div>
          <p>
            {l(
              "No tokens have been purchased yet. Return to Portfolio → Orders with the same wallet. Back up your vault before changing devices.",
              "尚未买入代币。请用同一钱包回到「资产 → 订单」揭晓。更换设备前请先备份保险库。",
            )}
          </p>
          <button
            className="gray wide"
            onClick={() => {
              setSaved(undefined);
              onBackup("save");
            }}
          >
            <Icon name="shield-check" />
            {l("Back up my vault", "备份我的保险库")}
          </button>
          <button className="primary wide" onClick={onOrders}>
            {l("View my orders", "查看我的订单")} <Icon name="arrow-right" />
          </button>
        </Dialog>
      )}
      {exitReview && vault && (
        <Dialog
          title={
            exitReview.raw
              ? l("Review withdrawal", "核对提取")
              : l("Review full sale", "核对全部卖出")
          }
          close={() => setExitReview(undefined)}
        >
          <KV label={l("Amount", "数量")}>
            {ethers.formatEther(exitReview.amount)} {tk.symbol}
          </KV>
          <p>{l("Receiving wallet", "收款钱包")}</p>
          <strong className="payout-address">{exitReview.recipient}</strong>
          <KV label={l("Submitted by", "提交方")}>
            {exitReview.viaRelay ? l("Relayer", "中继") : shortAddr(walletAddr)}
          </KV>
          {!exitReview.viaRelay && (
            <p className="notice">
              {l(
                "Your wallet pays network gas and becomes publicly linked to this one-time account.",
                "钱包另付网络费，提交地址将与一次性账户公开关联。",
              )}
            </p>
          )}
          {exitReview.viaRelay && relayPaused && (
            <p role="alert">
              {l(
                "Relayer unavailable. Close to change the submission method.",
                "中继暂不可用。请关闭窗口切换提交方式。",
              )}
            </p>
          )}
          {!exitReview.raw && (
            <>
              <KV label={l("Minimum before fee", "扣费前最低金额")}>
                <Bnb>{ethers.formatEther(exitReview.minimum)}</Bnb>
              </KV>
              <KV label={l("Relay fee", "中继费")}>
                {exitReview.viaRelay ? "0.5%" : "0%"}
              </KV>
              <KV label={l("Minimum after fee", "最低到账")}>
                <Bnb>
                  {ethers.formatEther(
                    exitReview.minimum -
                      (exitReview.viaRelay
                        ? (exitReview.minimum * 50n) / 10000n
                        : 0n),
                  )}
                </Bnb>
              </KV>
            </>
          )}
          <p>
            {l(
              "This signs with the one-time key in your vault. The recipient will be public. The signature expires after 15 minutes.",
              "本次操作使用保险库内的一次性密钥签名，收款地址会公开。签名在 15 分钟后失效。",
            )}
          </p>
          {!exitConfirmed && (
            <p role="alert" className="notice">
              {l(
                "Balance changed or could not be confirmed. Close and review the position again.",
                "余额已变化或尚未确认，请关闭后重新核对持仓。",
              )}
            </p>
          )}
          <button
            className="wide primary"
            disabled={
              busy || (exitReview.viaRelay && relayPaused) || !exitConfirmed
            }
            onClick={handleStealthExit}
          >
            {exitReview.raw
              ? l("Sign & withdraw", "签名提取")
              : l("Sign & sell", "签名卖出")}
          </button>
        </Dialog>
      )}
      {modal && (
        <Dialog
          title={
            modal === "privacy"
              ? l("Privacy", "隐私")
              : modal === "clock"
                ? l("Local fork only", "仅本地分叉")
                : l("Review", "核对交易")
          }
          close={() => setModal(null)}
        >
          {modal === "privacy" ? (
            <p>
              {l(
                "The payer and deposit are public. Revealing publishes the budget and recipient. Split ZK orders on a project share a public identifier. Proof inputs and one-time keys are stored in your encrypted vault. Use Portfolio to create an encrypted backup.",
                "付款人与押金公开，揭晓会关联金额、接收人和订单。同一项目的多笔 ZK 订单可通过公开标识关联。证明资料与一次性密钥保存在本地加密保险库中。请在资产页创建加密备份。",
              )}
            </p>
          ) : modal === "clock" ? (
            <>
              <p>
                {l(
                  "Advance all local projects to the next deadline. Pending orders may expire.",
                  "推进整条本地分叉的时钟，可能令待办订单逾期。",
                )}
              </p>
              <button
                className="primary wide"
                onClick={() => {
                  setModal(null);
                  handleAdvanceWindow();
                }}
              >
                {l("Advance", "推进")}
              </button>
            </>
          ) : (
            <>
              {modal === "swap" && review ? (
                <div className="trade-review">
                  <div className="receipt-hero">
                    <Avatar token={tk} size={40} chain />
                    <div>
                      <strong>
                        {selling ? l("Sell", "卖出") : l("Buy", "买入")}{" "}
                        {tk.symbol}
                      </strong>
                      <small>{pool ? "PancakeSwap V2" : "OpenFour"}</small>
                    </div>
                  </div>
                  <TradeTerms
                    trade={review}
                    token={tk}
                    pool={pool}
                    l={l}
                    full
                  />
                  {selling && health && (
                    <>
                      <KV label={l("Approval target", "授权合约")}>
                        <Copy
                          value={
                            pool ? health.pcsRouter : health.addresses.core
                          }
                        />
                      </KV>
                      <p className="hint">
                        {l(
                          "If required, approve this amount first. Confirm the swap separately. Approval alone does not sell any tokens.",
                          "如需授权，先授权本次数量，再单独确认卖出。仅授权不会卖出代币。",
                        )}
                      </p>
                    </>
                  )}
                  {balanceUnavailable ? (
                    <p role="status" className="notice">
                      {l(
                        "Wallet balance could not be read. Close and retry before confirming.",
                        "暂时无法读取钱包余额，请关闭并重试后再确认。",
                      )}
                    </p>
                  ) : insufficient ? (
                    <p role="status" className="error">
                      {l("Insufficient wallet balance", "钱包余额不足")}
                    </p>
                  ) : !latest ? (
                    <p role="status" className="notice">
                      {l("Waiting for a valid quote", "等待有效报价")}
                    </p>
                  ) : priceMoved ? (
                    <p role="status" className="notice">
                      {l(
                        "The current quote is below your minimum. Refresh and review before continuing.",
                        "最新报价已低于你核对的最低获得量，请刷新后重新核对。",
                      )}
                    </p>
                  ) : expired ? (
                    <p role="status" className="notice">
                      {l(
                        "Quote expired. Refresh to review new amounts.",
                        "报价已过期，请刷新并核对新金额。",
                      )}
                    </p>
                  ) : (
                    <p className="hint">
                      {l(
                        "The minimum stays fixed for this review. Network fees are separate.",
                        "本次核对的最低获得量保持不变。网络费另计。",
                      )}
                    </p>
                  )}
                </div>
              ) : (
                summary
              )}
              {sealed && draftKey && (
                <label className="notice row">
                  <input
                    type="checkbox"
                    checked={reviewedDrafts === draftKey}
                    onChange={(e) =>
                      reviewDrafts(e.target.checked ? draftKey : "")
                    }
                  />
                  {l(
                    "I checked the previous unverified deposit and intend to place a separate order.",
                    "我已核对上笔未确认的押金，确定要另下一单。",
                  )}
                </label>
              )}
              {sealed && terms.capExceeded && (
                <p role="alert" className="error">
                  {l(
                    "Pending orders saved on this device plus this order's minimum exceed your participant cap. Lower the minimum or wait for existing orders to settle.",
                    "本机保存的待揭晓订单最低接收量与本单最低接收量合计超过个人累计限额。请降低最低接收量或等待已有订单完成。",
                  )}
                </p>
              )}
              {sealed && (
                <p className="notice">
                  {l(
                    "Keep this browser's receipt until you reveal. Orders fill in reveal order. After the fixed tranche, the curve price rises. Unfilled orders incur the timeout fee at expiry. Wallets rejecting BNB receive WBNB.",
                    "请保留本浏览器的凭证直到揭晓。订单按揭晓顺序成交，固定额度用完后价格沿曲线上升。未成交订单逾期退款会扣费。拒收 BNB 的钱包改收 WBNB。",
                  )}
                </p>
              )}
              {sealed && (
                <p className="hint">
                  {l(
                    "The cap check covers only confirmed pending orders saved on this device. Earlier fills may consume more of the cap, and orders on another device may be absent.",
                    "限额核对仅涵盖本机保存的已确认待揭晓订单。此前成交可能占用更多额度，其他设备上的订单可能未计入。",
                  )}
                </p>
              )}
              <p>
                {dest
                  ? l("One-time Router account", "一次性 Router 账户")
                  : shortAddr(walletAddr)}
              </p>
              <button
                className="primary wide"
                disabled={
                  busy ||
                  (modal === "order"
                    ? !sealed ||
                      !canOrder ||
                      (!!draftKey && draftKey !== reviewedDrafts)
                    : sealed || !review || !latest || insufficient)
                }
                onClick={() => {
                  if (
                    modal === "swap" &&
                    review &&
                    (updateRequired || !fresh(review, Date.now()))
                  ) {
                    if (latest) setReview(latest);
                    return;
                  }
                  setModal(null);
                  if (modal === "order") handleCommit();
                  else handleSwap();
                }}
              >
                {modal === "swap" && updateRequired
                  ? l("Refresh quote", "刷新报价")
                  : l("Confirm", "确认")}
              </button>
            </>
          )}
        </Dialog>
      )}
    </>
  );
}
