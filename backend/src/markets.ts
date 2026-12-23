// Read-only list and detail routes. Do not import the server or signing credentials.
import fs from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { ethers } from "ethers";
import { Hono } from "hono";
import { assertChain, inspectDeployment } from "./deployment";
import { snapshot, TOKEN_CREATED, type ReceiptBackfill } from "./history";

export const historyEndpoint = "https://bsc-testnet-rpc.publicnode.com";
export const TOKEN_UNIT = 10n ** 18n;

const CORE_ABI = [
  TOKEN_CREATED,
  "event TradeExecuted(address indexed token, address indexed trader, uint256 indexed presetId, bool isBuy, address quoteAsset, address vault, uint256 requestedTokenAmount, uint256 tokenAmount, uint256 curveQuoteAmount, uint256 traderQuoteAmount, uint256 lastPrice, uint256 slippageLimit, uint256 protocolFee, uint256 taxFee, uint256 devFee, uint256 antiSniperFee, uint256 totalRaised, uint256 remainingForSale)",
  "event MigrateExecuted(uint256 indexed presetId, address indexed caller, address indexed token, address vault, address migrateModule, bytes8 migrateTagId, uint256 totalRaised, uint256 remainingForSale, bytes32 hookDataHash, uint8 migratedDataVersion, bytes encodedMigratedData)",
  "function wrappedNative() view returns (address)",
  "function tokens(address) view returns (uint32 version, address creator, uint256 presetId, address token, string name, string symbol, uint256 maxSupply, uint256 saleAmount, uint256 raiseAmount, address quoteAsset, address vault, address curveModule, address tradeModule, address migrateModule, address tokenModule, address customData, uint256 createBlock, bool exists, bool paused, bool antiSniperEnabled)",
];

const VAULT_ABI = [
  "function phase() view returns (uint8)",
  "function remainingForSale() view returns (uint256)",
  "function totalRaised() view returns (uint256)",
  "function isSoldOut() view returns (bool)",
];

const CURVE_ABI = [
  "function getInitialPrice() view returns (uint256)",
  "function getLastPrice(address token, uint256 remainingForSale, uint256 totalRaised) view returns (uint256)",
  "function params() view returns (uint256 sealedSupplyCap, uint256 fairPrice, uint256 minPurchase, uint256 maxPurchase)",
  "function endPrice() view returns (uint256)",
];

const CUSTOM_DATA_ABI = [
  "function getPrivacyConfig() view returns (uint64 commitEnd, uint64 revealEnd, bytes32 zkMerkleRoot, uint256 maxPerParticipant, address authorizedRouter, address zkVerifier)",
  "function totalSealedSold() view returns (uint256)",
  "function revealCount() view returns (uint256)",
  "function openTradeCount() view returns (uint256)",
  "function migrated() view returns (bool)",
  "function usedNullifiers(bytes32) view returns (bool)",
  "function purchasedByNullifier(bytes32) view returns (uint256)",
];

export const ROUTER_ABI = [
  "event SealedCommitted(address indexed token, bytes32 indexed commitId, bytes32 commitHash, uint256 bucketAmount)",
  "event RefundWrapped(address indexed token,bytes32 indexed commitId,address indexed recipient,address wrappedNative,uint256 amount,bool isPenalty)",
  "event SealedRevealed(address indexed token, bytes32 indexed commitId, address indexed stealthRecipient, uint256 quoteSpent, uint256 tokensBought, uint256 quoteRefunded)",
  "event ExpiredCommitmentRefunded(address indexed token, bytes32 indexed commitId, address indexed committer, uint256 refundedAmount, uint256 penaltyAmount)",
  "event StealthAnnouncement(address indexed token, address indexed stealthRecipient, bytes ephemeralPubKey, bytes1 indexed viewTag, uint256 tokenAmount)",
  "event StealthExited(address indexed token, address indexed stealthOwner, address indexed payoutRecipient, uint256 tokenAmount, uint256 bnbOut, uint256 relayerFee, bool withdrewRawTokens)",
  "function commitments(bytes32) view returns (address committer, address token, bytes32 commitHash, uint256 bucketAmount, uint64 committedAt, uint8 status)",
  "function stealthBalances(address token, address stealthOwner) view returns (uint256)",
  "function stealthNonces(address stealthOwner) view returns (uint256)",
  "function revealAndBuy(bytes32 commitId, address stealthRecipient, uint256 actualSpend, uint256 minTokensOut, bytes32 salt, (bytes32 nullifierHash, uint256[2] pA, uint256[2][2] pB, uint256[2] pC) zk, bytes ephemeralPubKey, bytes1 viewTag) returns (uint256)",
  "function stealthExit((address token, address stealthOwner, uint256 amount, uint256 minBnbOut, address payoutRecipient, uint16 relayerFeeBps, uint256 nonce, uint256 deadline, bool withdrawRawTokens) order, bytes signature) returns (uint256)",
];

export function createMarketApi(
  deployment: {
    chainId?: number;
    addresses: Record<string, string>;
    presetId: string;
    deployBlock: number;
    rpcUrl?: string;
  },
  marketRpc: ethers.JsonRpcProvider,
  publicBase: string,
  metadataDir: string,
  backfill?: ReceiptBackfill,
) {
  const app = new Hono();
  const blockTsCache = new Map<string, number>();
  const tokensListCache = new Map<string, { ts: number; data: any }>();
  const tokenDetailCache = new Map<string, { ts: number; data: any }>();
  const CACHE_TTL_MS = 2500;

  async function getBlockTimestamps(
    provider: ethers.JsonRpcProvider,
    events: { blockHash: string; blockNumber: number }[],
  ) {
    const times = new Map<number, number>();
    const unique = [
      ...new Map(events.map((e) => [e.blockHash, e.blockNumber])),
    ];
    for (let i = 0; i < unique.length; i += 16) {
      await Promise.all(
        unique.slice(i, i + 16).map(async ([hash, number]) => {
          let ts = blockTsCache.get(hash);
          if (ts === undefined) {
            const block = await provider.getBlock(hash);
            if (!block || block.number !== number)
              throw Error("Missing event block");
            ts = block.timestamp;
            if (blockTsCache.size >= 10000)
              blockTsCache.delete(blockTsCache.keys().next().value!);
            blockTsCache.set(hash, ts);
          }
          times.set(number, ts);
        }),
      );
    }
    return times;
  }

  interface CandlePoint {
    time: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
  }

  function buildRealMarketMetrics(
    rawTradeLogs: any[],
    tsMap: Map<number, number>,
    latestTs: number,
    bucketSec = 60,
  ): {
    candles: CandlePoint[];
    volume24h?: number;
    change24h?: number;
    priceHistory?: number[];
  } {
    if (!rawTradeLogs.length) return { candles: [] };

    const sorted = [...rawTradeLogs].sort(
      (a: any, b: any) => a.blockNumber - b.blockNumber || a.index - b.index,
    );
    const cutoff24h = latestTs - 86400;

    const candles: CandlePoint[] = [];
    const priceHistory: number[] = [];
    const prices24h: number[] = [];
    let vol24h = 0;
    let hasTrade24h = false;

    for (const l of sorted) {
      const ts = tsMap.get(l.blockNumber);
      if (ts === undefined) continue;

      const lastPriceNum = Number(ethers.formatUnits(l.args.lastPrice, 18));
      const tokNum = Number(ethers.formatUnits(l.args.tokenAmount, 18));
      const curveQuoteNum = Number(ethers.formatEther(l.args.curveQuoteAmount));
      const traderQuoteNum = Number(
        ethers.formatEther(l.args.traderQuoteAmount),
      );
      const price =
        lastPriceNum > 0
          ? lastPriceNum
          : tokNum > 0
            ? curveQuoteNum / tokNum
            : 0;
      if (!(price > 0)) continue;

      const volBnb = traderQuoteNum > 0 ? traderQuoteNum : curveQuoteNum;
      priceHistory.push(price);

      if (ts >= cutoff24h) {
        hasTrade24h = true;
        vol24h += volBnb;
        prices24h.push(price);
      }

      const bucketTime = Math.floor(ts / bucketSec) * bucketSec;
      const prev = candles[candles.length - 1];
      if (prev && prev.time === bucketTime) {
        prev.high = Math.max(prev.high, price);
        prev.low = Math.min(prev.low, price);
        prev.close = price;
        prev.volume = Number((prev.volume + volBnb).toFixed(12));
      } else {
        const open = prev ? prev.close : price;
        candles.push({
          time: bucketTime,
          open,
          high: Math.max(open, price),
          low: Math.min(open, price),
          close: price,
          volume: Number(volBnb.toFixed(12)),
        });
      }
    }

    const out: {
      candles: CandlePoint[];
      volume24h?: number;
      change24h?: number;
      priceHistory?: number[];
    } = { candles };

    if (hasTrade24h) {
      out.volume24h = Number(vol24h.toFixed(8));
    }
    if (prices24h.length >= 2 && prices24h[0] > 0) {
      out.change24h = Number(
        (
          ((prices24h[prices24h.length - 1] - prices24h[0]) / prices24h[0]) *
          100
        ).toFixed(2),
      );
    }
    if (priceHistory.length > 0) {
      out.priceHistory = priceHistory.slice(-64);
    }
    return out;
  }

  // Metadata belongs to this deployment.
  async function fetchMetadataSafe(uri: string) {
    // Public sample projects have an immutable local mirror shipped with the
    // deployment. Never fetch a network address supplied by a token.
    if (deployment.chainId === 97 && typeof uri === "string") {
      const id = /^https:\/\/yu7dan\.github\.io\/0xFour\/live\/metadata\/([0-9a-f]{16})\.json$/.exec(uri)?.[1];
      if (id) {
        try {
          const bytes = fs.readFileSync(new URL("../../docs/live/metadata/" + id + ".json", import.meta.url));
          if (createHash("sha256").update(bytes).digest("hex").slice(0, 16) !== id)
            return null;
          return JSON.parse(bytes.toString("utf8"));
        } catch {
          return null;
        }
      }
    }
    const prefix = publicBase + "/api/metadata/";
    if (!uri || !uri.startsWith(prefix)) return null;
    const filename = uri.slice(prefix.length);
    if (!/^[a-zA-Z0-9_-]+\.json$/.test(filename)) return null;
    try {
      return JSON.parse(
        fs.readFileSync(path.join(metadataDir, filename), "utf8"),
      );
    } catch {
      return null;
    }
  }

  async function hydrateToken(
    provider: ethers.JsonRpcProvider,
    m: any,
    ev: any,
    chain: ReturnType<typeof snapshot>,
    preloadedTradeLogs?: any[],
  ) {
    const latestTs = chain.head.timestamp;
    const at = { blockTag: chain.head.number };
    const args = ev.args;
    const tokenAddr = args.token;
    const core = new ethers.Contract(m.addresses.core, CORE_ABI, provider);
    const vault = new ethers.Contract(args.vault, VAULT_ABI, provider);
    const curve = new ethers.Contract(args.curveModule, CURVE_ABI, provider);
    const router = new ethers.Contract(
      m.addresses.router,
      ROUTER_ABI,
      provider,
    );

    const trade = new ethers.Contract(
      args.tradeModule,
      [
        "function config() view returns (uint256 maxBuyAmount,uint256 maxSellAmount,uint16 buyFeeBps,uint16 sellFeeBps,address feeRecipient)",
      ],
      provider,
    );
    const [
      vaultPhase,
      remainingForSale,
      totalRaised,
      curveParams,
      endPrice,
      tradeParams,
    ] = await Promise.all([
      vault.phase(at),
      vault.remainingForSale(at),
      vault.totalRaised(at),
      curve.params(at),
      curve.endPrice(at),
      trade.config(at),
    ]);

    const lastPrice = await curve.getLastPrice(
      tokenAddr,
      remainingForSale,
      totalRaised,
      at,
    );

    let privacy: any = null;
    if (args.customData && args.customData !== ethers.ZeroAddress) {
      const cd = new ethers.Contract(
        args.customData,
        CUSTOM_DATA_ABI,
        provider,
      );
      const [cfg, totalSealedSold, revealCount, openTradeCount, migrated] =
        await Promise.all([
          cd.getPrivacyConfig(at),
          cd.totalSealedSold(at),
          cd.revealCount(at),
          cd.openTradeCount(at),
          cd.migrated(at),
        ]);
      const commitEnd = Number(cfg.commitEnd);
      const revealEnd = Number(cfg.revealEnd);
      const lifecyclePhase =
        Number(vaultPhase) === 3 || migrated
          ? 3 // Graduated
          : latestTs < commitEnd
            ? 0 // Sealed Commit
            : latestTs < revealEnd
              ? 1 // ZK Reveal
              : 2; // Open Curve

      privacy = {
        commitEnd,
        revealEnd,
        zkMerkleRoot: cfg.zkMerkleRoot,
        zkEnabled: cfg.zkMerkleRoot !== ethers.ZeroHash,
        maxPerParticipant: ethers.formatUnits(cfg.maxPerParticipant, 18),
        authorizedRouter: cfg.authorizedRouter,
        zkVerifier: cfg.zkVerifier,
        totalSealedSold: ethers.formatUnits(totalSealedSold, 18),
        revealCount: Number(revealCount),
        openTradeCount: Number(openTradeCount),
        migrated,
        lifecyclePhase,
      };
    }

    const [commitLogs, migrateLogs, tradeLogs] = await Promise.all([
      chain.logs(
        router,
        router.filters.SealedCommitted(tokenAddr),
        ev.blockNumber,
      ),
      chain.logs(
        core,
        core.filters.MigrateExecuted(null, null, tokenAddr),
        ev.blockNumber,
      ),
      preloadedTradeLogs !== undefined
        ? Promise.resolve(preloadedTradeLogs)
        : chain.logs(
            core,
            core.filters.TradeExecuted(tokenAddr),
            ev.blockNumber,
          ),
    ]);

    const tsMap = await getBlockTimestamps(provider, [ev, ...tradeLogs]);
    let market = buildRealMarketMetrics(tradeLogs, tsMap, latestTs);
    const swaps: Array<{
      id: string;
      kind: "buy" | "sell";
      actor: string;
      amountPrimary: string;
      amountSecondary: string;
      txHash: string;
      blockNumber: number;
      logIndex: number;
    }> = [];

    let pcsPair: string | null = null;
    let migrationTxHash: string | null = null;
    if (migrateLogs.length > 0) {
      const ml: any = migrateLogs[migrateLogs.length - 1];
      migrationTxHash = ml.transactionHash;
      try {
        const [decodedPair] = ethers.AbiCoder.defaultAbiCoder().decode(
          ["address"],
          ml.args.encodedMigratedData,
        );
        if (decodedPair && decodedPair !== ethers.ZeroAddress)
          pcsPair = decodedPair;
      } catch {
        throw Error("Invalid migration record");
      }
    }

    let pool:
      { poolTokens: string; poolQuote: string; poolPrice: number } | undefined;
    if (privacy?.lifecyclePhase === 3 && !pcsPair)
      throw Error("Missing migration record");
    if (pcsPair) {
      market = { candles: [] };
      const pair = new ethers.Contract(
        pcsPair,
        [
          "event Swap(address indexed sender,uint amount0In,uint amount1In,uint amount0Out,uint amount1Out,address indexed to)",
          "event Sync(uint112 reserve0,uint112 reserve1)",
          "function token0() view returns (address)",
          "function token1() view returns (address)",
          "function getReserves() view returns (uint112,uint112,uint32)",
        ],
        provider,
      );
      const [t0, t1, [r0, r1]] = await Promise.all([
        pair.token0(at),
        pair.token1(at),
        pair.getReserves(at),
      ]);
      const baseFirst = t0.toLowerCase() === tokenAddr.toLowerCase();
      const [base, quote] = baseFirst ? [t0, t1] : [t1, t0];
      const [tokens, funds] = baseFirst ? [r0, r1] : [r1, r0];
      if (
        base.toLowerCase() === tokenAddr.toLowerCase() &&
        quote.toLowerCase() === m.addresses.wrappedNative.toLowerCase() &&
        funds > 0n &&
        tokens > 0n
      ) {
        pool = {
          poolTokens: ethers.formatEther(tokens),
          poolQuote: ethers.formatEther(funds),
          poolPrice: Number(funds) / Number(tokens),
        };
        // V2 emits Sync immediately before each Swap. Use the post-swap reserve
        // ratio for OHLC and the actual wrapped-native side for volume.
        const start = migrateLogs[migrateLogs.length - 1].blockNumber;
        const [updates, fills] = await Promise.all([
          chain.logs(pair, pair.filters.Sync(), start),
          chain.logs(pair, pair.filters.Swap(), start),
        ]);
        const reserves = new Map(
          updates.map((log: any) => [
            log.transactionHash + ":" + log.index,
            log.args,
          ]),
        );
        const points = [];
        for (const fill of fills as any[]) {
          const state = reserves.get(
            fill.transactionHash + ":" + (fill.index - 1),
          );
          if (!state || !state[0] || !state[1]) continue;
          const [t, q] = baseFirst
            ? [state[0], state[1]]
            : [state[1], state[0]];
          const f = fill.args;
          const buy = (baseFirst ? f.amount0Out : f.amount1Out) > 0n;
          const tokenAmount = baseFirst
            ? f.amount0In + f.amount0Out
            : f.amount1In + f.amount1Out;
          const funds = baseFirst
            ? f.amount1In + f.amount1Out
            : f.amount0In + f.amount0Out;
          points.push({
            blockHash: fill.blockHash,
            blockNumber: fill.blockNumber,
            index: fill.index,
            args: {
              lastPrice: (q * TOKEN_UNIT) / t,
              tokenAmount,
              curveQuoteAmount: funds,
              traderQuoteAmount: funds,
            },
          });
          swaps.push({
            id: fill.transactionHash + "-" + fill.index,
            kind: buy ? "buy" : "sell",
            actor: f.to,
            amountPrimary:
              Number(ethers.formatEther(tokenAmount)).toLocaleString("en-US", {
                maximumFractionDigits: 2,
              }) +
              " " +
              args.symbol,
            amountSecondary:
              Number(ethers.formatEther(funds)).toFixed(5) + " BNB · V2",
            txHash: fill.transactionHash,
            blockNumber: fill.blockNumber,
            logIndex: fill.index,
          });
        }
        market = buildRealMarketMetrics(
          points,
          await getBlockTimestamps(provider, points),
          latestTs,
        );
      }
    }
    const metadata = await fetchMetadataSafe(args.tokenMetaUri);
    const isNativeBnb =
      args.quoteAsset.toLowerCase() === m.addresses.wrappedNative.toLowerCase();

    return {
      address: tokenAddr,
      name: args.name,
      symbol: args.symbol,
      creator: args.creator,
      presetId: args.presetId.toString(),
      quoteAsset: args.quoteAsset,
      quoteSymbol: isNativeBnb ? "BNB" : "ERC20",
      isNativeBnb,
      maxSupply: ethers.formatUnits(args.maxSupply, 18),
      saleAmount: ethers.formatUnits(args.saleAmount, 18),
      raiseAmount: ethers.formatUnits(args.raiseAmount, 18),
      remainingForSale: ethers.formatUnits(remainingForSale, 18),
      totalRaised: ethers.formatUnits(totalRaised, 18),
      initialPrice: ethers.formatUnits(args.initialPrice, 18),
      lastPrice: ethers.formatUnits(lastPrice, 18),
      endPrice: endPrice ? ethers.formatUnits(endPrice, 18) : "0",
      minPurchase: ethers.formatEther(curveParams.minPurchase),
      maxBuyAmount: ethers.formatEther(tradeParams.maxBuyAmount),
      buyFeeBps: Number(tradeParams.buyFeeBps),
      sellFeeBps: Number(tradeParams.sellFeeBps),
      sealedSupplyCap: curveParams
        ? ethers.formatUnits(curveParams.sealedSupplyCap, 18)
        : "0",
      vaultPhase: Number(vaultPhase),
      vault: args.vault,
      curveModule: args.curveModule,
      tradeModule: args.tradeModule,
      migrateModule: args.migrateModule,
      customData: args.customData,
      tokenMetaUri: args.tokenMetaUri,
      metadata,
      privacy,
      pcsPair,
      ...pool,
      migrationTxHash,
      commitCount: commitLogs.length,
      blockNumber: ev.blockNumber,
      launchTimestamp: tsMap.get(ev.blockNumber),
      ...(preloadedTradeLogs !== undefined
        ? { candles: market.candles, swaps }
        : {}),
      ...(market.volume24h !== undefined
        ? { volume24h: market.volume24h }
        : {}),
      ...(market.change24h !== undefined
        ? { change24h: market.change24h }
        : {}),
      ...(market.priceHistory !== undefined
        ? { priceHistory: market.priceHistory }
        : {}),
    };
  }

  app.get("/api/tokens", async (c) => {
    try {
      const m = deployment;
      const provider = marketRpc;
      const latest = await provider.getBlock("latest");
      if (!latest?.hash) throw Error("Missing latest block");
      const chain = snapshot(provider, latest, backfill);
      const latestTs = latest.timestamp;
      const cacheKey = `${m.addresses.core}:${latest.hash}`;
      const cached = tokensListCache.get(cacheKey);
      if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
        return c.json(cached.data);
      }

      const core = new ethers.Contract(m.addresses.core, CORE_ABI, provider);
      // Keep older launches discoverable when the head advances.
      const fromBlock = m.deployBlock;
      const logs = await chain.logs(
        core,
        core.filters.TokenCreated(null, BigInt(m.presetId)),
        fromBlock,
      );
      const items = [];
      logs.reverse();
      for (let i = 0; i < logs.length; i += 4) {
        items.push(
          ...(await Promise.all(
            logs
              .slice(i, i + 4)
              .map((ev) => hydrateToken(provider, m, ev, chain)),
          )),
        );
      }
      await chain.verify();
      const gaps = chain.missing();
      const payload = {
        tokens: items,
        blockTimestamp: latestTs,
        ...(gaps.length ? { historyGaps: gaps } : {}),
      };
      tokensListCache.clear();
      tokensListCache.set(cacheKey, { ts: Date.now(), data: payload });
      return c.json(payload);
    } catch {
      return c.json({ error: "Market data unavailable. Retry shortly." }, 503);
    }
  });

  app.get("/api/tokens/:address", async (c) => {
    try {
      const m = deployment;
      const provider = marketRpc;
      if (!ethers.isAddress(c.req.param("address")))
        return c.json({ error: "Invalid token address" }, 400);
      const tokenAddr = ethers.getAddress(c.req.param("address"));
      const latest = await provider.getBlock("latest");
      if (!latest?.hash) throw Error("Missing latest block");
      const chain = snapshot(provider, latest, backfill);
      const latestTs = latest.timestamp;
      const cacheKey = `${m.addresses.core}:${tokenAddr.toLowerCase()}:${latest.hash}`;
      const cached = tokenDetailCache.get(cacheKey);
      if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
        return c.json(cached.data);
      }

      const core = new ethers.Contract(m.addresses.core, CORE_ABI, provider);
      const router = new ethers.Contract(
        m.addresses.router,
        ROUTER_ABI,
        provider,
      );

      const created = await chain.logs(
        core,
        core.filters.TokenCreated(null, BigInt(m.presetId)),
        m.deployBlock,
      );
      const createLogs = created.filter(
        (log: any) => log.args.token === tokenAddr,
      );
      if (!createLogs.length) {
        // A pruned block is not proof that the project was never created.
        const gaps = chain.missing();
        if (gaps.length)
          return c.json(
            {
              error:
                "History node is missing logs for some blocks. Retry later.",
              historyGaps: gaps,
            },
            503,
          );
        return c.json({ error: "Token not found on this OpenFourCore" }, 404);
      }

      const [
        tradeLogs,
        commitLogs,
        revealLogs,
        refundLogs,
        stealthLogs,
        exitLogs,
        wrappedLogs,
      ] = await Promise.all([
        chain.logs(
          core,
          core.filters.TradeExecuted(tokenAddr),
          createLogs[0].blockNumber,
        ),
        chain.logs(
          router,
          router.filters.SealedCommitted(tokenAddr),
          createLogs[0].blockNumber,
        ),
        chain.logs(
          router,
          router.filters.SealedRevealed(tokenAddr),
          createLogs[0].blockNumber,
        ),
        chain.logs(
          router,
          router.filters.ExpiredCommitmentRefunded(tokenAddr),
          createLogs[0].blockNumber,
        ),
        chain.logs(
          router,
          router.filters.StealthAnnouncement(tokenAddr),
          createLogs[0].blockNumber,
        ),
        chain.logs(
          router,
          router.filters.StealthExited(tokenAddr),
          createLogs[0].blockNumber,
        ),
        chain.logs(
          router,
          router.filters.RefundWrapped(tokenAddr),
          createLogs[0].blockNumber,
        ),
      ]);

      const { candles, swaps, ...tokenInfo } = await hydrateToken(
        provider,
        m,
        createLogs[0],
        chain,
        tradeLogs,
      );

      // P2-2 Fix: Deduplicate TradeExecuted rows whose txHash is already represented by SealedRevealed or StealthExited
      const revealTxSet = new Set(
        revealLogs.map((l: any) => l.transactionHash.toLowerCase()),
      );
      const exitTxSet = new Set(
        exitLogs.map((l: any) => l.transactionHash.toLowerCase()),
      );
      const filteredTrades = tradeLogs.filter(
        (l: any) =>
          !revealTxSet.has(l.transactionHash.toLowerCase()) &&
          !exitTxSet.has(l.transactionHash.toLowerCase()),
      );

      const commits = commitLogs.map((l: any) => ({
        id: `${l.transactionHash}-${l.index}`,
        commitId: l.args.commitId,
        commitHash: l.args.commitHash,
        bucketAmount: ethers.formatEther(l.args.bucketAmount),
        txHash: l.transactionHash,
        blockNumber: l.blockNumber,
        logIndex: l.index,
      }));

      const wrappedChanges = new Set(
        wrappedLogs
          .filter(
            (l: any) =>
              !l.args.isPenalty &&
              l.args.wrappedNative.toLowerCase() ===
                m.addresses.wrappedNative.toLowerCase(),
          )
          .map((l: any) => l.transactionHash + l.args.commitId),
      );
      const refundAsset = (l: any) =>
        wrappedChanges.has(l.transactionHash + l.args.commitId)
          ? "WBNB"
          : "BNB";
      const reveals = revealLogs.map((l: any) => ({
        id: `${l.transactionHash}-${l.index}`,
        commitId: l.args.commitId,
        stealthRecipient: l.args.stealthRecipient,
        quoteSpent: ethers.formatEther(l.args.quoteSpent),
        tokensBought: ethers.formatUnits(l.args.tokensBought, 18),
        refundAsset: refundAsset(l),
        quoteRefunded: ethers.formatEther(l.args.quoteRefunded),
        txHash: l.transactionHash,
        blockNumber: l.blockNumber,
        logIndex: l.index,
      }));

      const refunds = refundLogs.map((l: any) => ({
        id: `${l.transactionHash}-${l.index}`,
        commitId: l.args.commitId,
        committer: l.args.committer,
        refundAsset: refundAsset(l),
        refundedAmount: ethers.formatEther(l.args.refundedAmount),
        penaltyAmount: ethers.formatEther(l.args.penaltyAmount),
        txHash: l.transactionHash,
        blockNumber: l.blockNumber,
        logIndex: l.index,
      }));

      const stealthExits = exitLogs.map((l: any) => ({
        id: `${l.transactionHash}-${l.index}`,
        stealthOwner: l.args.stealthOwner,
        payoutRecipient: l.args.payoutRecipient,
        tokenAmount: ethers.formatUnits(l.args.tokenAmount, 18),
        bnbOut: ethers.formatEther(l.args.bnbOut),
        relayerFee: ethers.formatEther(l.args.relayerFee),
        withdrewRawTokens: l.args.withdrewRawTokens,
        txHash: l.transactionHash,
        blockNumber: l.blockNumber,
        logIndex: l.index,
      }));

      const trades = filteredTrades.map((l: any) => ({
        id: `${l.transactionHash}-${l.index}`,
        trader: l.args.trader,
        isBuy: l.args.isBuy,
        tokenAmount: ethers.formatUnits(l.args.tokenAmount, 18),
        quoteAmount: ethers.formatEther(l.args.traderQuoteAmount),
        lastPrice: ethers.formatUnits(l.args.lastPrice, 18),
        totalRaised: ethers.formatEther(l.args.totalRaised),
        txHash: l.transactionHash,
        blockNumber: l.blockNumber,
        logIndex: l.index,
      }));

      // Unified chronologically sorted on-chain activity feed (blockNumber DESC, logIndex DESC)
      const activity = [
        ...(swaps || []),
        ...commits.map((x) => ({
          id: x.id,
          kind: "commit" as const,
          actor: x.commitHash,
          amountPrimary: `${Number(x.bucketAmount).toFixed(2)} BNB`,
          amountSecondary: "Sealed Bucket",
          txHash: x.txHash,
          blockNumber: x.blockNumber,
          logIndex: x.logIndex,
        })),
        ...reveals.map((x) => ({
          id: x.id,
          kind: "reveal" as const,
          actor: x.stealthRecipient,
          amountPrimary: `${Number(x.tokensBought).toLocaleString(undefined, { maximumFractionDigits: 2 })} ${tokenInfo.symbol}`,
          amountSecondary: `${Number(x.quoteSpent).toFixed(4)} BNB`,
          txHash: x.txHash,
          blockNumber: x.blockNumber,
          logIndex: x.logIndex,
        })),
        ...refunds.map((x) => ({
          id: x.id,
          kind: "refund" as const,
          actor: x.committer,
          amountPrimary: `${Number(x.refundedAmount).toFixed(4)} ${x.refundAsset}`,
          amountSecondary: `-${Number(x.penaltyAmount).toFixed(4)} fee`,
          txHash: x.txHash,
          blockNumber: x.blockNumber,
          logIndex: x.logIndex,
        })),
        ...stealthExits.map((x) => ({
          id: x.id,
          kind: "stealth_exit" as const,
          actor: x.payoutRecipient,
          amountPrimary: x.withdrewRawTokens
            ? `${Number(x.tokenAmount).toLocaleString(undefined, { maximumFractionDigits: 2 })} ${tokenInfo.symbol}`
            : `${Number(x.bnbOut).toFixed(5)} BNB`,
          amountSecondary: x.withdrewRawTokens
            ? "Raw Withdraw"
            : "Gasless Stealth Sell",
          txHash: x.txHash,
          blockNumber: x.blockNumber,
          logIndex: x.logIndex,
        })),
        ...trades.map((x) => ({
          id: x.id,
          kind: x.isBuy ? ("buy" as const) : ("sell" as const),
          actor: x.trader,
          amountPrimary: `${Number(x.tokenAmount).toLocaleString(undefined, { maximumFractionDigits: 2 })} ${tokenInfo.symbol}`,
          amountSecondary: `${Number(x.quoteAmount).toFixed(5)} BNB`,
          txHash: x.txHash,
          blockNumber: x.blockNumber,
          logIndex: x.logIndex,
        })),
      ].sort(
        (a, b) => b.blockNumber - a.blockNumber || b.logIndex - a.logIndex,
      );

      const payload = {
        token: tokenInfo,
        blockTimestamp: latestTs,
        candles,
        activity,
        commits: commits.reverse(),
        reveals: reveals.reverse(),
        refunds: refunds.reverse(),
        stealthExits: stealthExits.reverse(),
        trades: trades.reverse(),
        stealthAnnouncements: stealthLogs.reverse().map((l: any) => ({
          id: `${l.transactionHash}-${l.index}`,
          stealthRecipient: l.args.stealthRecipient,
          ephemeralPubKey: l.args.ephemeralPubKey,
          viewTag: l.args.viewTag,
          tokenAmount: ethers.formatUnits(l.args.tokenAmount, 18),
          txHash: l.transactionHash,
          blockNumber: l.blockNumber,
        })),
      };
      await chain.verify();
      if (tokenDetailCache.size > 64) tokenDetailCache.clear();
      tokenDetailCache.set(cacheKey, { ts: Date.now(), data: payload });
      return c.json(payload);
    } catch {
      return c.json({ error: "Market data unavailable. Retry shortly." }, 503);
    }
  });

  return { app, fetchMetadataSafe };
}

type ReadSource = {
  check: () => Promise<unknown>;
  read: (path: string) => Promise<Response>;
};

// One request, one complete snapshot. Responses from different nodes must
// never be combined. Only public paths are passed through to the inner app.
export function marketFailover(
  primary: ReadSource,
  alternate: ReadSource,
  deadlineMs = 18500,
  hedgeMs = 3500,
) {
  const app = new Hono();
  let retryPrimaryAt = 0;
  async function read(source: ReadSource, path: string) {
    await source.check();
    const response = await source.read(path);
    if (![200, 400, 404].includes(response.status)) throw Error("Read failed");
    return response;
  }
  app.on("GET", ["/api/tokens", "/api/tokens/:address"], async (c) => {
    const address = c.req.param("address");
    if (address !== undefined && !ethers.isAddress(address))
      return c.json({ error: "Invalid token address" }, 400);
    const path = address ? "/api/tokens/" + address : "/api/tokens";
    const [first, second] = Date.now() < retryPrimaryAt
      ? [alternate, primary] : [primary, alternate];
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let hedge: ReturnType<typeof setTimeout> | undefined;
    // Both reads share one deadline below the browser's 20 second timeout.
    // Start the second only on failure or if the preferred node stalls.
    const timeout = new Promise<never>((_, reject) => {
      deadline = setTimeout(() => reject(Error("Market timeout")), deadlineMs);
    });
    try {
      const lead = read(first, path);
      const early = await Promise.race([
        lead.catch(() => null),
        new Promise<null>((resolve) => { hedge = setTimeout(() => resolve(null), hedgeMs); }),
        timeout,
      ]);
      if (early) return early;
      const winner = await Promise.race([
        Promise.any([
          lead.then(response => ({ source: first, response })),
          read(second, path).then(response => ({ source: second, response })),
        ]),
        timeout,
      ]);
      retryPrimaryAt = winner.source === primary ? 0 : Date.now() + 30000;
      return winner.response;
    } catch {
      return c.json({ error: "Market data unavailable. Retry shortly." }, 503);
    } finally {
      clearTimeout(deadline);
      clearTimeout(hedge);
    }
  });
  return app;
}

export function testnetMarkets(
  deployment: Parameters<typeof createMarketApi>[0],
  publicBase: string,
  metadataDir: string,
) {
  if (deployment.chainId !== 97) throw Error("Testnet market requires chain 97");
  // The history nodes pruned some old blocks (for example the first launch
  // block). The deployment node still serves those blocks' receipts, so it is
  // used only to fill single verified blocks, never as a market response.
  const receiptTransport = new ethers.FetchRequest(
    deployment.rpcUrl || "https://bsc-testnet-dataseed.bnbchain.org",
  );
  receiptTransport.timeout = 7500;
  const receipts = new ethers.JsonRpcProvider(receiptTransport, 97, {
    cacheTimeout: -1,
    staticNetwork: true,
  });
  const backfill: ReceiptBackfill = { provider: receipts, maxBlocks: 8 };
  function source(url: string) {
    const transport = new ethers.FetchRequest(url);
    transport.timeout = 7500;
    const provider = new ethers.JsonRpcProvider(transport, 97, {
      cacheTimeout: -1,
      staticNetwork: true, // check the actual network explicitly below
    });
    const api = createMarketApi(
      deployment,
      provider,
      publicBase,
      metadataDir,
      backfill,
    );
    let validUntil = 0;
    let pending: Promise<void> | undefined;
    async function check() {
      if (Date.now() < validUntil) return assertChain(provider, 97);
      pending ??= inspectDeployment(deployment, "testnet", provider)
        .then(() => { validUntil = Date.now() + 60000; })
        .finally(() => { pending = undefined; });
      return pending;
    }
    return {
      check,
      read: async (path: string) => api.app.request(path),
      fetchMetadataSafe: api.fetchMetadataSafe,
      close: () => provider.destroy(),
    };
  }
  const primary = source(historyEndpoint);
  const alternate = source("https://bsc-testnet.publicnode.com");
  return {
    // The first scan of a long testnet chain from its deployment block takes
    // tens of seconds on the history nodes. Results are cached per head after
    // that, so the longer deadline only applies to that first request.
    app: marketFailover(primary, alternate, 90_000),
    fetchMetadataSafe: primary.fetchMetadataSafe,
    close() { primary.close(); alternate.close(); receipts.destroy(); },
  };
}
