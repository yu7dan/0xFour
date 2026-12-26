/**
 * `@0xfour/sdk/trading`: Post-settlement OpenFour bonding-curve & Graduated PancakeSwap V2 trading sub-entry.
 * Strictly decoupled from `@0xfour/openfour-widget` (widget never imports this entry).
 *
 * Security invariants:
 * - Never executes trades before `ZeroXFourLaunchPool` settles (`status === 2`), nor while `paused` / `MigratePending` / `Terminal` / `SoldOut` / `Cancelled`.
 * - Enforces fresh quotes (`maxQuoteAgeMs`, default 30s) and re-verifies on-chain venue right before signing so a mid-quote graduation or pause aborts cleanly.
 * - Uses EXACT ERC-20 `approve(spender, amountInWei)` for sells (NEVER infinite MaxUint256 approval).
 * - Uses chain block timestamp for PCS V2 swap deadlines (immune to skewed client clocks).
 */
import {
  getAddress,
  isAddress,
  zeroAddress,
  type Address,
  type Hash,
  type PublicClient,
  type WalletClient,
} from "viem";
import {
  CORE_ABI,
  ERC20_ABI,
  PCS_V2_FACTORY_ABI,
  PCS_V2_PAIR_ABI,
  PCS_V2_ROUTER_ABI,
  POOL_ABI,
  REGISTRY_ABI,
  TOOLS_ABI,
  VAULT_ABI,
} from "./abis.js";

export type TradeVenue = "openfour" | "pcsV2" | "disabled";
export type TradeSide = "buy" | "sell";
export type TradeStage = "approving" | "signing" | "confirming" | "done";

export type TradingErrorCode =
  | "invalidInput"
  | "walletRequired"
  | "wrongChain"
  | "tradingDisabled"
  | "staleQuote"
  | "venueChanged"
  | "insufficientBalance"
  | "quoteFailed"
  | "approvalFailed"
  | "swapFailed";

function sanitizeTradingErrorDetail(err: unknown, fallback: string): string {
  if (!err) return fallback;
  const raw =
    typeof err === "object" && "shortMessage" in err && typeof (err as { shortMessage?: unknown }).shortMessage === "string"
      ? (err as { shortMessage: string }).shortMessage
      : err instanceof Error
        ? err.message
        : String(err);
  const cleaned = raw
    .replace(/https?:\/\/[^\s"'`]+/gi, "[redacted-url]")
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .slice(0, 160);
  return cleaned || fallback;
}

export class TradingError extends Error {
  readonly code: TradingErrorCode;
  readonly detail?: string;

  constructor(code: TradingErrorCode, detail?: string) {
    super(detail ? `0xFour trading error (${code}): ${detail}` : `0xFour trading error: ${code}`);
    this.name = "TradingError";
    this.code = code;
    this.detail = detail;
  }
}

export interface VenueStatus {
  token: Address;
  venue: TradeVenue;
  reason?: string;
  core: Address;
  tools: Address;
  vault?: Address;
  pair?: Address;
  vaultPhase?: number;
  poolStatus?: number;
}

export interface TradeQuote {
  token: Address;
  venue: "openfour" | "pcsV2";
  side: TradeSide;
  amountInWei: bigint;
  expectedOutWei: bigint;
  minOutWei: bigint;
  feeWei: bigint;
  executionPriceWei: bigint;
  slippageBps: number;
  quotedAtMs: number;
  blockNumber: bigint;
  spender?: Address;
  pair?: Address;
}

export interface TradeBalances {
  nativeWei: bigint;
  tokenWei: bigint;
  allowanceOpenFourWei: bigint;
  allowancePcsV2Wei: bigint;
}

export interface TradeResult {
  hash: Hash;
  block: bigint;
  venue: "openfour" | "pcsV2";
  approveHash?: Hash;
}

export interface TradingConfig {
  chainId: number;
  registry: Address;
  pool: Address;
  pcsV2Router: Address;
  pcsV2Factory: Address;
  wrappedNative: Address;
  publicClient: PublicClient;
  wallet?: WalletClient;
  nowMs?: () => number;
}

export interface TradingClient {
  resolveVenue(token: Address): Promise<VenueStatus>;
  getBalances(token: Address, owner: Address): Promise<TradeBalances>;
  quote(params: {
    token: Address;
    side: TradeSide;
    amountInWei: bigint;
    slippageBps: number;
    trader?: Address;
  }): Promise<TradeQuote>;
  execute(
    quote: TradeQuote,
    opts?: {
      expectedAccount?: Address;
      deadlineSeconds?: number;
      maxQuoteAgeMs?: number;
      onStage?: (stage: TradeStage, hash?: Hash) => void;
    }
  ): Promise<TradeResult>;
}

const BPS_DENOMINATOR = 10_000n;
const MAX_SLIPPAGE_BPS = 5_000;
const DEFAULT_MAX_QUOTE_AGE_MS = 30_000;
const DEFAULT_DEADLINE_SECONDS = 300;

export function applySlippage(amountOutWei: bigint, slippageBps: number): bigint {
  if (amountOutWei <= 0n) return 0n;
  const bps = BigInt(Math.max(0, Math.min(MAX_SLIPPAGE_BPS, Math.floor(slippageBps))));
  const minOut = (amountOutWei * (BPS_DENOMINATOR - bps)) / BPS_DENOMINATOR;
  return minOut > 0n ? minOut : 1n;
}

export function createTradingClient(config: TradingConfig): TradingClient {
  const registry = getAddress(config.registry);
  const pool = getAddress(config.pool);
  const pcsV2Router = getAddress(config.pcsV2Router);
  const pcsV2Factory = getAddress(config.pcsV2Factory);
  const wrappedNative = getAddress(config.wrappedNative);
  const pub = config.publicClient;
  const nowMs = config.nowMs ?? (() => Date.now());

  let cachedInfra: { core: Address; tools: Address } | null = null;

  async function resolveInfra(): Promise<{ core: Address; tools: Address }> {
    if (cachedInfra) return cachedInfra;
    const [core, tools] = await Promise.all([
      pub.readContract({
        address: registry,
        abi: REGISTRY_ABI,
        functionName: "openFourCore",
      }) as Promise<Address>,
      pub.readContract({
        address: registry,
        abi: REGISTRY_ABI,
        functionName: "openFourTool",
      }) as Promise<Address>,
    ]);
    cachedInfra = { core: getAddress(core), tools: getAddress(tools) };
    return cachedInfra;
  }

  async function resolveVenue(tokenRaw: Address): Promise<VenueStatus> {
    if (!isAddress(tokenRaw) || tokenRaw.toLowerCase() === zeroAddress) {
      throw new TradingError("invalidInput", "invalid_token_address");
    }
    const token = getAddress(tokenRaw);
    const { core, tools } = await resolveInfra();

    const [coreInfo, launchRaw] = await Promise.all([
      pub.readContract({
        address: core,
        abi: CORE_ABI,
        functionName: "tokens",
        args: [token],
      }) as Promise<readonly unknown[]>,
      pub.readContract({
        address: pool,
        abi: POOL_ABI,
        functionName: "getLaunch",
        args: [token],
      }) as Promise<Record<string, unknown>>,
    ]);

    const exists = Boolean(coreInfo[17]);
    const paused = Boolean(coreInfo[18]);
    const vaultRaw = coreInfo[10] as Address | undefined;
    const quoteAsset = coreInfo[9] as Address | undefined;
    const poolStatus = Number(launchRaw.status ?? 0);

    if (!exists || !vaultRaw || vaultRaw.toLowerCase() === zeroAddress) {
      return { token, venue: "disabled", reason: "token_not_found", core, tools, poolStatus };
    }
    const vault = getAddress(vaultRaw);

    if (paused) {
      return { token, venue: "disabled", reason: "token_paused", core, tools, vault, poolStatus };
    }
    if (poolStatus === 3) {
      return { token, venue: "disabled", reason: "launch_cancelled", core, tools, vault, poolStatus };
    }
    if (poolStatus !== 2) {
      return { token, venue: "disabled", reason: "launch_not_settled", core, tools, vault, poolStatus };
    }
    if (quoteAsset && getAddress(quoteAsset).toLowerCase() !== wrappedNative.toLowerCase()) {
      return { token, venue: "disabled", reason: "unsupported_quote_asset", core, tools, vault, poolStatus };
    }

    const vaultPhase = Number(
      await pub.readContract({
        address: vault,
        abi: VAULT_ABI,
        functionName: "phase",
      })
    );

    // 1 = Trading on OpenFour bonding curve
    if (vaultPhase === 1) {
      return { token, venue: "openfour", core, tools, vault, vaultPhase, poolStatus };
    }

    // 2 = MigratePending, 4 = Terminal, 5 = SoldOut -> temporarily or permanently disabled
    if (vaultPhase === 2) {
      return { token, venue: "disabled", reason: "migration_pending", core, tools, vault, vaultPhase, poolStatus };
    }
    if (vaultPhase === 4 || vaultPhase === 5 || vaultPhase === 0) {
      return { token, venue: "disabled", reason: `vault_phase_${vaultPhase}`, core, tools, vault, vaultPhase, poolStatus };
    }

    // 3 = Migrated -> verify real PancakeSwap V2 pair & non-zero reserves!
    if (vaultPhase === 3) {
      const pairRaw = (await pub.readContract({
        address: pcsV2Factory,
        abi: PCS_V2_FACTORY_ABI,
        functionName: "getPair",
        args: [token, wrappedNative],
      })) as Address;
      if (!pairRaw || pairRaw.toLowerCase() === zeroAddress) {
        return { token, venue: "disabled", reason: "pcs_pair_missing", core, tools, vault, vaultPhase, poolStatus };
      }
      const pair = getAddress(pairRaw);
      const reserves = (await pub.readContract({
        address: pair,
        abi: PCS_V2_PAIR_ABI,
        functionName: "getReserves",
      })) as readonly [bigint, bigint, number];
      if (BigInt(reserves[0]) <= 0n || BigInt(reserves[1]) <= 0n) {
        return { token, venue: "disabled", reason: "pcs_empty_reserves", core, tools, vault, pair, vaultPhase, poolStatus };
      }
      return { token, venue: "pcsV2", core, tools, vault, pair, vaultPhase, poolStatus };
    }

    return { token, venue: "disabled", reason: "unsupported_phase", core, tools, vault, vaultPhase, poolStatus };
  }

  async function getBalances(tokenRaw: Address, ownerRaw: Address): Promise<TradeBalances> {
    if (!isAddress(tokenRaw) || !isAddress(ownerRaw)) {
      throw new TradingError("invalidInput", "invalid_address");
    }
    const token = getAddress(tokenRaw);
    const owner = getAddress(ownerRaw);
    const { core } = await resolveInfra();

    const [nativeWei, tokenWei, allowanceOpenFourWei, allowancePcsV2Wei] = await Promise.all([
      pub.getBalance({ address: owner }),
      pub.readContract({
        address: token,
        abi: ERC20_ABI,
        functionName: "balanceOf",
        args: [owner],
      }) as Promise<bigint>,
      pub.readContract({
        address: token,
        abi: ERC20_ABI,
        functionName: "allowance",
        args: [owner, core],
      }) as Promise<bigint>,
      pub.readContract({
        address: token,
        abi: ERC20_ABI,
        functionName: "allowance",
        args: [owner, pcsV2Router],
      }) as Promise<bigint>,
    ]);

    return {
      nativeWei: BigInt(nativeWei),
      tokenWei: BigInt(tokenWei),
      allowanceOpenFourWei: BigInt(allowanceOpenFourWei),
      allowancePcsV2Wei: BigInt(allowancePcsV2Wei),
    };
  }

  async function quote(params: {
    token: Address;
    side: TradeSide;
    amountInWei: bigint;
    slippageBps: number;
    trader?: Address;
  }): Promise<TradeQuote> {
    if (params.amountInWei <= 0n) {
      throw new TradingError("invalidInput", "amount_must_be_positive");
    }
    if (
      !Number.isFinite(params.slippageBps) ||
      params.slippageBps < 0 ||
      params.slippageBps > MAX_SLIPPAGE_BPS
    ) {
      throw new TradingError("invalidInput", "slippage_out_of_range");
    }

    const vs = await resolveVenue(params.token);
    if (vs.venue === "disabled") {
      throw new TradingError("tradingDisabled", vs.reason);
    }

    const blockNumber = await pub.getBlockNumber();
    const trader = params.trader && isAddress(params.trader) ? getAddress(params.trader) : zeroAddress;

    if (vs.venue === "openfour") {
      try {
        if (params.side === "buy") {
          const sim = await pub.simulateContract({
            address: vs.tools,
            abi: TOOLS_ABI,
            functionName: "estimateBuyByBudget",
            args: [vs.token, trader, params.amountInWei, 0n, "0x"],
          });
          const res = sim.result as {
            totalFee: bigint;
            tokenAmount: bigint;
            executionPrice: bigint;
          };
          const expectedOutWei = BigInt(res.tokenAmount);
          if (expectedOutWei <= 0n) {
            throw new TradingError("quoteFailed", "zero_output");
          }
          return {
            token: vs.token,
            venue: "openfour",
            side: "buy",
            amountInWei: params.amountInWei,
            expectedOutWei,
            minOutWei: applySlippage(expectedOutWei, params.slippageBps),
            feeWei: BigInt(res.totalFee),
            executionPriceWei: BigInt(res.executionPrice),
            slippageBps: Math.floor(params.slippageBps),
            quotedAtMs: nowMs(),
            blockNumber,
          };
        }

        const sim = await pub.simulateContract({
          address: vs.tools,
          abi: TOOLS_ABI,
          functionName: "estimateSell",
          args: [vs.token, trader, params.amountInWei, 0n, "0x"],
        });
        const res = sim.result as {
          totalFee: bigint;
          userReceives: bigint;
          executionPrice: bigint;
        };
        const expectedOutWei = BigInt(res.userReceives);
        if (expectedOutWei <= 0n) {
          throw new TradingError("quoteFailed", "zero_output");
        }
        return {
          token: vs.token,
          venue: "openfour",
          side: "sell",
          amountInWei: params.amountInWei,
          expectedOutWei,
          minOutWei: applySlippage(expectedOutWei, params.slippageBps),
          feeWei: BigInt(res.totalFee),
          executionPriceWei: BigInt(res.executionPrice),
          slippageBps: Math.floor(params.slippageBps),
          quotedAtMs: nowMs(),
          blockNumber,
          spender: vs.core,
        };
      } catch (err) {
        if (err instanceof TradingError) throw err;
        throw new TradingError("quoteFailed", sanitizeTradingErrorDetail(err, "openfour_quote_reverted"));
      }
    }

    // Graduated PancakeSwap V2 quote
    try {
      const path: readonly Address[] =
        params.side === "buy" ? [wrappedNative, vs.token] : [vs.token, wrappedNative];
      const amounts = (await pub.readContract({
        address: pcsV2Router,
        abi: PCS_V2_ROUTER_ABI,
        functionName: "getAmountsOut",
        args: [params.amountInWei, path],
      })) as readonly bigint[];
      const expectedOutWei = BigInt(amounts[amounts.length - 1] ?? 0n);
      if (expectedOutWei <= 0n) {
        throw new TradingError("quoteFailed", "zero_pcs_output");
      }
      const executionPriceWei =
        params.side === "buy"
          ? (params.amountInWei * 10n ** 18n) / expectedOutWei
          : (expectedOutWei * 10n ** 18n) / params.amountInWei;
      return {
        token: vs.token,
        venue: "pcsV2",
        side: params.side,
        amountInWei: params.amountInWei,
        expectedOutWei,
        minOutWei: applySlippage(expectedOutWei, params.slippageBps),
        feeWei: 0n,
        executionPriceWei,
        slippageBps: Math.floor(params.slippageBps),
        quotedAtMs: nowMs(),
        blockNumber,
        ...(params.side === "sell" ? { spender: pcsV2Router } : {}),
        pair: vs.pair,
      };
    } catch (err) {
      if (err instanceof TradingError) throw err;
      throw new TradingError("quoteFailed", sanitizeTradingErrorDetail(err, "pcs_quote_failed"));
    }
  }

  async function execute(
    q: TradeQuote,
    opts?: {
      expectedAccount?: Address;
      deadlineSeconds?: number;
      maxQuoteAgeMs?: number;
      onStage?: (stage: TradeStage, hash?: Hash) => void;
    }
  ): Promise<TradeResult> {
    if (!config.wallet) {
      throw new TradingError("walletRequired", "connect_wallet_first");
    }
    const maxAge = opts?.maxQuoteAgeMs ?? DEFAULT_MAX_QUOTE_AGE_MS;
    if (nowMs() - q.quotedAtMs > maxAge) {
      throw new TradingError("staleQuote", "quote_expired_refresh_before_trading");
    }

    const walletChainId = await config.wallet.getChainId();
    if (walletChainId !== config.chainId) {
      throw new TradingError("wrongChain", `expected_${config.chainId}_got_${walletChainId}`);
    }

    const accounts = config.wallet.account
      ? [config.wallet.account.address]
      : await config.wallet.getAddresses();
    const accountAddr = accounts[0];
    if (!accountAddr) {
      throw new TradingError("walletRequired", "no_active_account");
    }
    const account = getAddress(accountAddr);
    if (opts?.expectedAccount && getAddress(opts.expectedAccount).toLowerCase() !== account.toLowerCase()) {
      throw new TradingError("walletRequired", "wallet_account_changed");
    }
    const writeAccount = config.wallet.account ?? account;

    // Mandatory pre-sign venue & phase re-check (prevents signing OpenFour tx right after graduation or pause!)
    const liveVenue = await resolveVenue(q.token);
    if (liveVenue.venue === "disabled") {
      throw new TradingError("tradingDisabled", liveVenue.reason);
    }
    if (liveVenue.venue !== q.venue) {
      throw new TradingError("venueChanged", `venue_switched_from_${q.venue}_to_${liveVenue.venue}`);
    }

    // Check balance right before signing
    if (q.side === "buy") {
      const bal = await pub.getBalance({ address: account });
      if (bal < q.amountInWei) {
        throw new TradingError("insufficientBalance", "insufficient_bnb_balance");
      }
    } else {
      const bal = (await pub.readContract({
        address: q.token,
        abi: ERC20_ABI,
        functionName: "balanceOf",
        args: [account],
      })) as bigint;
      if (BigInt(bal) < q.amountInWei) {
        throw new TradingError("insufficientBalance", "insufficient_token_balance");
      }
    }

    // Exact ERC-20 approval for sells (NEVER infinite MaxUint256!)
    let approveHash: Hash | undefined;
    if (q.side === "sell") {
      const spender = q.venue === "openfour" ? liveVenue.core : pcsV2Router;
      const allowance = (await pub.readContract({
        address: q.token,
        abi: ERC20_ABI,
        functionName: "allowance",
        args: [account, spender],
      })) as bigint;

      if (BigInt(allowance) < q.amountInWei) {
        opts?.onStage?.("approving");
        try {
          approveHash = await config.wallet.writeContract({
            address: q.token,
            abi: ERC20_ABI,
            functionName: "approve",
            args: [spender, q.amountInWei],
            account: writeAccount,
            chain: config.wallet.chain,
          });
          const appReceipt = await pub.waitForTransactionReceipt({ hash: approveHash });
          if (appReceipt.status !== "success") {
            throw new TradingError("approvalFailed", "approve_tx_reverted");
          }
        } catch (err) {
          if (err instanceof TradingError) throw err;
          throw new TradingError("approvalFailed", sanitizeTradingErrorDetail(err, "approve_rejected"));
        }
      }
    }

    opts?.onStage?.("signing");
    let hash: Hash;
    try {
      if (q.venue === "openfour") {
        if (q.side === "buy") {
          hash = await config.wallet.writeContract({
            address: liveVenue.core,
            abi: CORE_ABI,
            functionName: "buyByBudget",
            args: [q.token, q.amountInWei, q.minOutWei, 0n, "0x"],
            value: q.amountInWei,
            account: writeAccount,
            chain: config.wallet.chain,
          });
        } else {
          hash = await config.wallet.writeContract({
            address: liveVenue.core,
            abi: CORE_ABI,
            functionName: "sell",
            args: [q.token, q.amountInWei, q.minOutWei, 0n, "0x"],
            account: writeAccount,
            chain: config.wallet.chain,
          });
        }
      } else {
        const latestBlock = await pub.getBlock({ blockTag: "latest" });
        const deadline = latestBlock.timestamp + BigInt(opts?.deadlineSeconds ?? DEFAULT_DEADLINE_SECONDS);
        if (q.side === "buy") {
          hash = await config.wallet.writeContract({
            address: pcsV2Router,
            abi: PCS_V2_ROUTER_ABI,
            functionName: "swapExactETHForTokensSupportingFeeOnTransferTokens",
            args: [q.minOutWei, [wrappedNative, q.token], account, deadline],
            value: q.amountInWei,
            account: writeAccount,
            chain: config.wallet.chain,
          });
        } else {
          hash = await config.wallet.writeContract({
            address: pcsV2Router,
            abi: PCS_V2_ROUTER_ABI,
            functionName: "swapExactTokensForETHSupportingFeeOnTransferTokens",
            args: [q.amountInWei, q.minOutWei, [q.token, wrappedNative], account, deadline],
            account: writeAccount,
            chain: config.wallet.chain,
          });
        }
      }
    } catch (err) {
      if (err instanceof TradingError) throw err;
      throw new TradingError("swapFailed", sanitizeTradingErrorDetail(err, "swap_rejected"));
    }

    opts?.onStage?.("confirming", hash);
    const receipt = await pub.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") {
      throw new TradingError("swapFailed", "swap_tx_reverted");
    }
    opts?.onStage?.("done", hash);
    return {
      hash,
      block: receipt.blockNumber,
      venue: q.venue,
      ...(approveHash ? { approveHash } : {}),
    };
  }

  return {
    resolveVenue,
    getBalances,
    quote,
    execute,
  };
}
