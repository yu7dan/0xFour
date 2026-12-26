/**
 * Durable SQLite incremental market & launch indexer for BSC Testnet / OpenFour + ZeroXFourLaunchPool.
 * - Indexes from `deployBlock` using 3-confirmation head (`latest - confirmations`), paginated <= 2000 blocks.
 * - Persists TokenCreated, TradeExecuted, MigrateExecuted, and verified PCS V2 Pair Swaps in SQLite WAL.
 * - Exposes fast GET /api/tokens and GET /api/tokens/:address enriched with live pool/vault/pair state.
 */
import { DatabaseSync } from "node:sqlite";
import {
  decodeEventLog,
  formatEther,
  formatUnits,
  getAddress,
  isAddress,
  zeroAddress,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import {
  CORE_ABI,
  CUSTOM_DATA_ABI,
  PCS_V2_FACTORY_ABI,
  PCS_V2_PAIR_ABI,
  POOL_ABI,
  VAULT_ABI,
} from "@0xfour/sdk";
import type { MediaStore, TokenMetadataPayload } from "./media.js";

const VAULT_PHASE_NAMES = [
  "Created",
  "Trading",
  "PendingMigrate",
  "Migrating",
  "Migrated",
  "Terminal",
  "SoldOut",
] as const;

export interface IndexedCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface IndexedTrade {
  txHash: string;
  blockNumber: number;
  logIndex: number;
  timestamp: number;
  venue: "curve" | "pcs";
  isBuy: boolean;
  trader: string;
  tokenAmount: string;
  quoteAmount: string;
  price: number;
}

export interface IndexedTokenItem {
  address: Address;
  name: string;
  symbol: string;
  creator: Address;
  presetId: string;
  quoteAsset: Address;
  quoteSymbol: string;
  isNativeBnb: boolean;
  maxSupply: string;
  saleAmount: string;
  raiseAmount: string;
  remainingForSale: string;
  totalRaised: string;
  initialPrice: string;
  lastPrice: string;
  vault: Address;
  customData: Address;
  tokenMetaUri: string;
  blockNumber: number;
  launchTimestamp: number;
  metadata?: TokenMetadataPayload | null;
  vaultPhase: string;
  graduated: boolean;
  pairAddress?: Address | null;
  poolPrice?: number | null;
  poolTokens?: string | null;
  poolQuote?: string | null;
  volume24h?: number | null;
  change24h?: number | null;
  priceHistory?: number[];
  launch: {
    status: "Open" | "Full" | "AwaitingSettlement" | "Settling" | "Settled" | "Cancelled" | "Upcoming";
    rawStatus: number;
    denominationWei: string;
    denominationBnb: string;
    capWei: string;
    capBnb: string;
    participantCount: number;
    maxParticipants: number;
    minParticipants: number;
    startTime: number;
    endTime: number;
    deadline: number;
    totalDepositedWei: string;
    netSpentWei: string;
    tokensAcquiredWei: string;
    tokenPerTicketWei: string;
    refundPerTicketWei: string;
    claimedTokensWei: string;
    unclaimedTokensWei: string;
    paidRefundsWei: string;
    dueRefundsWei: string;
    settledBlock: number;
    finalRoot: string;
  };
}

export interface IndexedTokenDetail {
  token: IndexedTokenItem;
  candles: IndexedCandle[];
  trades: IndexedTrade[];
  updatedAt: number;
  indexedBlock: number;
  headBlock: number;
  headTimestamp?: number;
  gaps: { from: number; to: number }[];
}

function getAbiEvent(abi: readonly unknown[], name: string): unknown {
  const ev = abi.find((i) => (i as { type?: string; name?: string }).type === "event" && (i as { name?: string }).name === name);
  if (!ev) throw new Error(`Missing event ${name}`);
  return ev;
}

const TOKEN_CREATED_EVENT = getAbiEvent(CORE_ABI, "TokenCreated");
const TRADE_EXECUTED_EVENT = getAbiEvent(CORE_ABI, "TradeExecuted");
const MIGRATE_EXECUTED_EVENT = getAbiEvent(CORE_ABI, "MigrateExecuted");
const PCS_SWAP_EVENT = getAbiEvent(PCS_V2_PAIR_ABI, "Swap");

export class MarketIndexer {
  private readonly db: DatabaseSync;
  private readonly client: PublicClient;
  private readonly archiveClient?: PublicClient;
  private readonly core: Address;
  private readonly pool: Address;
  private readonly wbnb: Address;
  private readonly pcsFactory: Address;
  private readonly presetId: bigint;
  private readonly deployBlock: bigint;
  private readonly confirmations: bigint;
  private readonly media?: MediaStore;
  private readonly allowedMetadataOrigins: readonly string[];
  private readonly metaCache = new Map<string, { ts: number; data: TokenMetadataPayload | null }>();
  private readonly blockTsCache = new Map<number, number>();
  private syncing = false;
  private lastHeadBlock = 0n;
  private lastHeadTimestamp = 0;
  private lastUpdatedAt = 0;

  constructor(opts: {
    dbPath: string;
    client: PublicClient;
    archiveClient?: PublicClient;
    core: Address;
    pool: Address;
    wbnb: Address;
    pcsFactory?: Address;
    presetId: bigint;
    deployBlock: bigint;
    confirmations?: bigint;
    media?: MediaStore;
    allowedMetadataOrigins?: readonly string[];
  }) {
    this.db = new DatabaseSync(opts.dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA synchronous = NORMAL;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.initSchema();

    this.client = opts.client;
    this.archiveClient = opts.archiveClient;
    this.core = getAddress(opts.core);
    this.pool = getAddress(opts.pool);
    this.wbnb = getAddress(opts.wbnb);
    this.pcsFactory = getAddress(opts.pcsFactory ?? "0x6725F303b657a9451d8BA641348b6761A6CC7a17");
    this.presetId = opts.presetId;
    this.deployBlock = opts.deployBlock;
    this.confirmations = opts.confirmations ?? 3n;
    this.media = opts.media;
    this.allowedMetadataOrigins = (opts.allowedMetadataOrigins ?? []).map((o) => o.replace(/\/+$/, ""));
  }

  close(): void {
    this.db.close();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS indexer_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS indexed_tokens (
        address TEXT PRIMARY KEY,
        request_id TEXT NOT NULL,
        preset_id TEXT NOT NULL,
        creator TEXT NOT NULL,
        name TEXT NOT NULL,
        symbol TEXT NOT NULL,
        max_supply_wei TEXT NOT NULL,
        sale_amount_wei TEXT NOT NULL,
        raise_amount_wei TEXT NOT NULL,
        initial_price_wei TEXT NOT NULL,
        quote_asset TEXT NOT NULL,
        vault TEXT NOT NULL,
        custom_data TEXT NOT NULL,
        token_meta_uri TEXT NOT NULL,
        create_block INTEGER NOT NULL,
        create_timestamp INTEGER NOT NULL,
        pair_address TEXT,
        migrated INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS indexed_trades (
        tx_hash TEXT NOT NULL,
        log_index INTEGER NOT NULL,
        token TEXT NOT NULL,
        block_number INTEGER NOT NULL,
        timestamp INTEGER NOT NULL,
        venue TEXT NOT NULL,
        is_buy INTEGER NOT NULL,
        trader TEXT NOT NULL,
        token_amount TEXT NOT NULL,
        quote_amount TEXT NOT NULL,
        price REAL NOT NULL,
        PRIMARY KEY (tx_hash, log_index)
      );

      CREATE INDEX IF NOT EXISTS idx_trades_token_block
      ON indexed_trades(token, block_number, log_index);

      CREATE TABLE IF NOT EXISTS index_gaps (
        from_block INTEGER NOT NULL,
        to_block INTEGER NOT NULL,
        PRIMARY KEY (from_block, to_block)
      );
    `);
  }

  getIndexedBlock(): bigint {
    const row = this.db
      .prepare("SELECT value FROM indexer_meta WHERE key = 'indexed_block'")
      .get() as { value: string } | undefined;
    if (!row) return this.deployBlock > 0n ? this.deployBlock - 1n : 0n;
    return BigInt(row.value);
  }

  private setIndexedBlock(block: bigint): void {
    this.db
      .prepare("INSERT INTO indexer_meta(key, value) VALUES('indexed_block', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(block.toString());
  }

  getGaps(): { from: number; to: number }[] {
    const rows = this.db
      .prepare("SELECT from_block, to_block FROM index_gaps ORDER BY from_block ASC")
      .all() as { from_block: number; to_block: number }[];
    return rows.map((r) => ({ from: r.from_block, to: r.to_block }));
  }

  private async getBlockTimestamp(blockNum: bigint): Promise<number> {
    const n = Number(blockNum);
    const cached = this.blockTsCache.get(n);
    if (cached !== undefined) return cached;
    const clients = this.archiveClient ? [this.client, this.archiveClient] : [this.client];
    for (const c of clients) {
      try {
        const b = await c.getBlock({ blockNumber: blockNum });
        const ts = Number(b.timestamp);
        if (!Number.isFinite(ts) || ts <= 0) continue;
        if (this.blockTsCache.size > 4000) {
          this.blockTsCache.delete(this.blockTsCache.keys().next().value!);
        }
        this.blockTsCache.set(n, ts);
        return ts;
      } catch {
        // try next client
      }
    }
    throw new Error(`block_timestamp_unavailable:${n}`);
  }

  private async getLogsChunked(params: {
    address: Address;
    event?: unknown;
    fromBlock: bigint;
    toBlock: bigint;
    preferArchive?: boolean;
  }): Promise<{ logs: unknown[]; failedRanges: { from: bigint; to: bigint }[] }> {
    const logs: unknown[] = [];
    const failedRanges: { from: bigint; to: bigint }[] = [];
    let cursor = params.fromBlock;
    let step = 1000n;
    const primary = params.preferArchive && this.archiveClient ? this.archiveClient : this.client;
    const secondary = params.preferArchive ? this.client : this.archiveClient;

    while (cursor <= params.toBlock) {
      const end = cursor + step - 1n < params.toBlock ? cursor + step - 1n : params.toBlock;
      const req = {
        address: params.address,
        ...(params.event ? { event: params.event as never } : {}),
        fromBlock: cursor,
        toBlock: end,
      };
      try {
        const chunk = await primary.getLogs(req);
        logs.push(...chunk);
        cursor = end + 1n;
      } catch {
        if (secondary) {
          try {
            const chunk = await secondary.getLogs(req);
            logs.push(...chunk);
            cursor = end + 1n;
            continue;
          } catch {
            // fall through to step halving
          }
        }
        if (step > 250n) {
          step = step / 2n;
        } else {
          failedRanges.push({ from: cursor, to: end });
          this.db
            .prepare("INSERT OR IGNORE INTO index_gaps(from_block, to_block) VALUES(?, ?)")
            .run(Number(cursor), Number(end));
          cursor = end + 1n;
        }
      }
    }
    return { logs, failedRanges };
  }

  /**
   * Fast on-demand indexing of a known token address (only after 3 confirmations: createBlock <= safeHead).
   * Scans its creation/trade window around createBlock using archive fallback so confirmed tokens appear immediately.
   */
  async ensureTokenIndexed(addrRaw: string): Promise<boolean> {
    if (!isAddress(addrRaw)) return false;
    const tokenAddr = getAddress(addrRaw);
    const existing = this.db
      .prepare("SELECT address, token_meta_uri FROM indexed_tokens WHERE address = ?")
      .get(tokenAddr) as { address: string; token_meta_uri: string } | undefined;
    if (existing && existing.token_meta_uri) return true;

    try {
      const tuple = (await this.client.readContract({
        address: this.core,
        abi: CORE_ABI,
        functionName: "tokens",
        args: [tokenAddr],
      })) as readonly unknown[];
      const exists = Boolean(tuple[17]);
      const presetId = BigInt(tuple[2] as bigint);
      if (!exists || presetId !== this.presetId) return false;
      const createBlock = BigInt(tuple[16] as bigint);
      const latest = await this.client.getBlockNumber();
      const safeHead = latest > this.confirmations ? latest - this.confirmations : 0n;
      // Enforce 3-confirmation finality: refuse to persist unconfirmed rows
      if (createBlock > safeHead) return false;

      const scanEnd = createBlock + 2000n < safeHead ? createBlock + 2000n : safeHead;
      const { logs: rawLogs } = await this.getLogsChunked({
        address: this.core,
        fromBlock: createBlock,
        toBlock: scanEnd,
        preferArchive: safeHead - createBlock > 30_000n,
      });

      const created: unknown[] = [];
      const trades: unknown[] = [];
      const migrates: unknown[] = [];
      for (const raw of rawLogs) {
        const log = raw as { data?: Hex; topics?: readonly Hex[]; blockNumber?: bigint; transactionHash?: Hex; logIndex?: number };
        if (!log.data || !log.topics || log.topics.length === 0) continue;
        try {
          const decoded = decodeEventLog({ abi: CORE_ABI, data: log.data, topics: log.topics as [Hex, ...Hex[]] });
          const enriched = { ...log, args: decoded.args };
          if (decoded.eventName === "TokenCreated") created.push(enriched);
          else if (decoded.eventName === "TradeExecuted") trades.push(enriched);
          else if (decoded.eventName === "MigrateExecuted") migrates.push(enriched);
        } catch {
          // skip unrelated event
        }
      }

      await this.ingestCoreEvents(created, trades, migrates, createBlock);

      const nowFound = this.db
        .prepare("SELECT address FROM indexed_tokens WHERE address = ?")
        .get(tokenAddr);
      if (!nowFound) {
        // Confirmed fallback row (upgraded via UPSERT once TokenCreated event is recovered)
        const ts = await this.getBlockTimestamp(createBlock);
        this.db
          .prepare(`
            INSERT OR IGNORE INTO indexed_tokens(
              address, request_id, preset_id, creator, name, symbol,
              max_supply_wei, sale_amount_wei, raise_amount_wei, initial_price_wei,
              quote_asset, vault, custom_data, token_meta_uri, create_block, create_timestamp
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `)
          .run(
            tokenAddr,
            "0",
            presetId.toString(),
            getAddress(tuple[1] as Address),
            String(tuple[4] ?? ""),
            String(tuple[5] ?? ""),
            String(tuple[6] ?? "0"),
            String(tuple[7] ?? "0"),
            String(tuple[8] ?? "0"),
            "0",
            getAddress(tuple[9] as Address),
            getAddress(tuple[10] as Address),
            getAddress(tuple[15] as Address),
            "",
            Number(createBlock),
            ts
          );
      }
      return true;
    } catch {
      return false;
    }
  }

  private async ingestCoreEvents(
    createdLogs: unknown[],
    tradeLogs: unknown[],
    migrateLogs: unknown[],
    fallbackBlock: bigint
  ): Promise<void> {
    const upsertToken = this.db.prepare(`
      INSERT INTO indexed_tokens(
        address, request_id, preset_id, creator, name, symbol,
        max_supply_wei, sale_amount_wei, raise_amount_wei, initial_price_wei,
        quote_asset, vault, custom_data, token_meta_uri, create_block, create_timestamp
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(address) DO UPDATE SET
        request_id = CASE WHEN indexed_tokens.request_id = '0' AND excluded.request_id != '0' THEN excluded.request_id ELSE indexed_tokens.request_id END,
        initial_price_wei = CASE WHEN indexed_tokens.initial_price_wei = '0' AND excluded.initial_price_wei != '0' THEN excluded.initial_price_wei ELSE indexed_tokens.initial_price_wei END,
        token_meta_uri = CASE WHEN indexed_tokens.token_meta_uri = '' AND excluded.token_meta_uri != '' THEN excluded.token_meta_uri ELSE indexed_tokens.token_meta_uri END,
        create_timestamp = excluded.create_timestamp
    `);

    for (const raw of createdLogs) {
      const log = raw as { blockNumber?: bigint; args?: Record<string, unknown> };
      const a = log.args;
      if (!a || !a.token) continue;
      const pid = BigInt((a.presetId as bigint) ?? 0n);
      if (pid !== this.presetId) continue;
      const bnum = log.blockNumber ?? fallbackBlock;
      const ts = await this.getBlockTimestamp(bnum);
      upsertToken.run(
        getAddress(a.token as Address),
        String(a.requestId ?? "0"),
        pid.toString(),
        getAddress(a.creator as Address),
        String(a.name ?? ""),
        String(a.symbol ?? ""),
        String(a.maxSupply ?? "0"),
        String(a.saleAmount ?? "0"),
        String(a.raiseAmount ?? "0"),
        String(a.initialPrice ?? "0"),
        getAddress(a.quoteAsset as Address),
        getAddress(a.vault as Address),
        getAddress(a.customData as Address),
        String(a.tokenMetaUri ?? ""),
        Number(bnum),
        ts
      );
    }

    const insertTrade = this.db.prepare(`
      INSERT OR IGNORE INTO indexed_trades(
        tx_hash, log_index, token, block_number, timestamp, venue,
        is_buy, trader, token_amount, quote_amount, price
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const raw of tradeLogs) {
      const log = raw as {
        transactionHash?: Hex;
        logIndex?: number;
        blockNumber?: bigint;
        args?: Record<string, unknown>;
      };
      const a = log.args;
      if (!a || !a.token || !log.transactionHash) continue;
      if (BigInt((a.presetId as bigint) ?? 0n) !== this.presetId) continue;
      const bnum = log.blockNumber ?? fallbackBlock;
      const ts = await this.getBlockTimestamp(bnum);
      const tokStr = formatUnits(BigInt((a.tokenAmount as bigint) ?? 0n), 18);
      const quoteWei = BigInt((a.traderQuoteAmount as bigint) ?? 0n) || BigInt((a.curveQuoteAmount as bigint) ?? 0n);
      const quoteStr = formatEther(quoteWei);
      const lastPriceNum = Number(formatUnits(BigInt((a.lastPrice as bigint) ?? 0n), 18));
      const tokNum = Number(tokStr);
      const curveNum = Number(formatEther(BigInt((a.curveQuoteAmount as bigint) ?? 0n)));
      const price = lastPriceNum > 0 ? lastPriceNum : tokNum > 0 ? curveNum / tokNum : 0;

      insertTrade.run(
        log.transactionHash,
        Number(log.logIndex ?? 0),
        getAddress(a.token as Address),
        Number(bnum),
        ts,
        "curve",
        a.isBuy ? 1 : 0,
        getAddress(a.trader as Address),
        tokStr,
        quoteStr,
        price
      );
    }

    for (const raw of migrateLogs) {
      const log = raw as { args?: Record<string, unknown> };
      const a = log.args;
      if (!a || !a.token) continue;
      if (BigInt((a.presetId as bigint) ?? 0n) !== this.presetId) continue;
      const tokenAddr = getAddress(a.token as Address);
      let pairAddr: Address | null = null;
      const clients = this.archiveClient ? [this.client, this.archiveClient] : [this.client];
      for (const c of clients) {
        try {
          const p = (await c.readContract({
            address: this.pcsFactory,
            abi: PCS_V2_FACTORY_ABI,
            functionName: "getPair",
            args: [tokenAddr, this.wbnb],
          })) as Address;
          if (p && p.toLowerCase() !== zeroAddress) {
            pairAddr = getAddress(p);
            break;
          }
        } catch {
          // try fallback client
        }
      }
      if (!pairAddr) {
        // Propagate to ingestOk/gap retry so cursor never skips graduation block Swaps!
        throw new Error(`migrate_pair_unavailable:${tokenAddr}`);
      }
      this.db
        .prepare("UPDATE indexed_tokens SET migrated = 1, pair_address = ? WHERE address = ?")
        .run(pairAddr, tokenAddr);
    }
  }

  private async syncPairSwaps(
    fromBlock: bigint,
    toBlock: bigint,
    preferArchive: boolean
  ): Promise<{ failedRanges: { from: bigint; to: bigint }[] }> {
    const failedRanges: { from: bigint; to: bigint }[] = [];
    const insertTrade = this.db.prepare(`
      INSERT OR IGNORE INTO indexed_trades(
        tx_hash, log_index, token, block_number, timestamp, venue,
        is_buy, trader, token_amount, quote_amount, price
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const graduatedRows = this.db
      .prepare("SELECT address, pair_address FROM indexed_tokens WHERE migrated = 1 AND pair_address IS NOT NULL")
      .all() as { address: string; pair_address: string }[];

    for (const row of graduatedRows) {
      const pair = getAddress(row.pair_address as Address);
      const tokenAddr = getAddress(row.address as Address);
      try {
        const token0 = (await this.client.readContract({
          address: pair,
          abi: PCS_V2_PAIR_ABI,
          functionName: "token0",
        })) as Address;
        const tokenIs0 = token0.toLowerCase() === tokenAddr.toLowerCase();
        const swaps = await this.getLogsChunked({
          address: pair,
          event: PCS_SWAP_EVENT,
          fromBlock,
          toBlock,
          preferArchive,
        });
        if (swaps.failedRanges.length > 0) {
          failedRanges.push(...swaps.failedRanges);
        }
        for (const raw of swaps.logs) {
          const log = raw as {
            transactionHash?: Hex;
            logIndex?: number;
            blockNumber?: bigint;
            args?: Record<string, unknown>;
          };
          const a = log.args;
          if (!a || !log.transactionHash) continue;
          const a0In = BigInt((a.amount0In as bigint) ?? 0n);
          const a1In = BigInt((a.amount1In as bigint) ?? 0n);
          const a0Out = BigInt((a.amount0Out as bigint) ?? 0n);
          const a1Out = BigInt((a.amount1Out as bigint) ?? 0n);
          const tokWei = tokenIs0 ? (a0In > 0n ? a0In : a0Out) : (a1In > 0n ? a1In : a1Out);
          const bnbWei = tokenIs0 ? (a1In > 0n ? a1In : a1Out) : (a0In > 0n ? a0In : a0Out);
          const isBuy = tokenIs0 ? a0Out > 0n : a1Out > 0n;
          if (tokWei === 0n || bnbWei === 0n) continue;
          const tokNum = Number(formatUnits(tokWei, 18));
          const bnbNum = Number(formatEther(bnbWei));
          const price = tokNum > 0 ? bnbNum / tokNum : 0;
          const bnum = log.blockNumber ?? fromBlock;
          const ts = await this.getBlockTimestamp(bnum);
          insertTrade.run(
            log.transactionHash,
            Number(log.logIndex ?? 0),
            tokenAddr,
            Number(bnum),
            ts,
            "pcs",
            isBuy ? 1 : 0,
            getAddress((a.to as Address) ?? zeroAddress),
            formatUnits(tokWei, 18),
            formatEther(bnbWei),
            price
          );
        }
      } catch {
        failedRanges.push({ from: fromBlock, to: toBlock });
        this.db
          .prepare("INSERT OR IGNORE INTO index_gaps(from_block, to_block) VALUES(?, ?)")
          .run(Number(fromBlock), Number(toBlock));
      }
    }
    return { failedRanges };
  }

  async syncOnce(): Promise<{ indexedBlock: number; headBlock: number; tokenCount: number }> {
    if (this.syncing) {
      return {
        indexedBlock: Number(this.getIndexedBlock()),
        headBlock: Number(this.lastHeadBlock),
        tokenCount: this.countTokens(),
      };
    }
    this.syncing = true;
    try {
      const latest = await this.client.getBlockNumber();
      this.lastHeadBlock = latest;
      try {
        const headBlk = await this.client.getBlock({ blockNumber: latest });
        this.lastHeadTimestamp = Number(headBlk.timestamp);
      } catch {
        // Keep last observed head timestamp if block fetch fails transiently.
      }
      const safeHead = latest > this.confirmations ? latest - this.confirmations : 0n;
      const prevIndexed = this.getIndexedBlock();
      const fromBlock = prevIndexed >= this.deployBlock ? prevIndexed + 1n : this.deployBlock;

      // 1. Retry any previously failed gap ranges (Core + graduated Pair swaps) before advancing cursor
      const existingGaps = this.getGaps();
      for (const g of existingGaps.slice(0, 6)) {
        const gf = BigInt(g.from);
        const gt = BigInt(g.to);
        if (gt > safeHead) continue;
        const gapArchive = safeHead - gf > 30_000n;
        const [gc, gtr, gm] = await Promise.all([
          this.getLogsChunked({ address: this.core, event: TOKEN_CREATED_EVENT, fromBlock: gf, toBlock: gt, preferArchive: gapArchive }),
          this.getLogsChunked({ address: this.core, event: TRADE_EXECUTED_EVENT, fromBlock: gf, toBlock: gt, preferArchive: gapArchive }),
          this.getLogsChunked({ address: this.core, event: MIGRATE_EXECUTED_EVENT, fromBlock: gf, toBlock: gt, preferArchive: gapArchive }),
        ]);
        if (gc.failedRanges.length === 0 && gtr.failedRanges.length === 0 && gm.failedRanges.length === 0) {
          try {
            await this.ingestCoreEvents(gc.logs, gtr.logs, gm.logs, gf);
            const gPair = await this.syncPairSwaps(gf, gt, gapArchive);
            if (gPair.failedRanges.length === 0) {
              this.db.prepare("DELETE FROM index_gaps WHERE from_block = ? AND to_block = ?").run(g.from, g.to);
            }
          } catch {
            // keep gap for next retry if block timestamp fetch failed
          }
        }
      }

      if (fromBlock <= safeHead) {
        const maxRange = 6000n;
        const chunkEnd = fromBlock + maxRange - 1n < safeHead ? fromBlock + maxRange - 1n : safeHead;
        const preferArchive = safeHead - fromBlock > 30_000n;

        const [createdRes, tradeRes, migrateRes] = await Promise.all([
          this.getLogsChunked({
            address: this.core,
            event: TOKEN_CREATED_EVENT,
            fromBlock,
            toBlock: chunkEnd,
            preferArchive,
          }),
          this.getLogsChunked({
            address: this.core,
            event: TRADE_EXECUTED_EVENT,
            fromBlock,
            toBlock: chunkEnd,
            preferArchive,
          }),
          this.getLogsChunked({
            address: this.core,
            event: MIGRATE_EXECUTED_EVENT,
            fromBlock,
            toBlock: chunkEnd,
            preferArchive,
          }),
        ]);

        let ingestOk = true;
        try {
          await this.ingestCoreEvents(createdRes.logs, tradeRes.logs, migrateRes.logs, fromBlock);
        } catch {
          ingestOk = false;
          this.db
            .prepare("INSERT OR IGNORE INTO index_gaps(from_block, to_block) VALUES(?, ?)")
            .run(Number(fromBlock), Number(chunkEnd));
        }

        // Also scan latest 1000 tip blocks whenever catching up from history so brand-new tokens appear immediately
        if (chunkEnd < safeHead) {
          const tipStart = safeHead > 999n ? safeHead - 999n : 0n;
          const [tipCreated, tipTrades, tipMigrates] = await Promise.all([
            this.getLogsChunked({ address: this.core, event: TOKEN_CREATED_EVENT, fromBlock: tipStart, toBlock: safeHead }),
            this.getLogsChunked({ address: this.core, event: TRADE_EXECUTED_EVENT, fromBlock: tipStart, toBlock: safeHead }),
            this.getLogsChunked({ address: this.core, event: MIGRATE_EXECUTED_EVENT, fromBlock: tipStart, toBlock: safeHead }),
          ]);
          await this.ingestCoreEvents(tipCreated.logs, tipTrades.logs, tipMigrates.logs, tipStart).catch(() => {});
        }

        const pairRes = await this.syncPairSwaps(fromBlock, chunkEnd, preferArchive);

        const allFailures = [
          ...createdRes.failedRanges,
          ...tradeRes.failedRanges,
          ...migrateRes.failedRanges,
          ...pairRes.failedRanges,
        ];

        // Only advance cursor past blocks where BOTH Core AND graduated Pair swap indexing succeeded!
        if (ingestOk && allFailures.length === 0) {
          this.setIndexedBlock(chunkEnd);
        } else if (ingestOk && allFailures.length > 0) {
          const earliestFailure = allFailures.reduce((min, f) => (f.from < min ? f.from : min), allFailures[0]!.from);
          if (earliestFailure > fromBlock) {
            this.setIndexedBlock(earliestFailure - 1n);
          }
        }
      }
      this.lastUpdatedAt = Date.now();
      return {
        indexedBlock: Number(this.getIndexedBlock()),
        headBlock: Number(this.lastHeadBlock),
        tokenCount: this.countTokens(),
      };
    } finally {
      this.syncing = false;
    }
  }

  countTokens(): number {
    const r = this.db.prepare("SELECT COUNT(*) as c FROM indexed_tokens").get() as { c: number };
    return Number(r.c);
  }

  listIndexedTokenAddresses(): { address: Address; customData: Address; createBlock: bigint }[] {
    const rows = this.db
      .prepare("SELECT address, custom_data, create_block FROM indexed_tokens ORDER BY create_block DESC")
      .all() as { address: string; custom_data: string; create_block: number }[];
    return rows.map((r) => ({
      address: getAddress(r.address as Address),
      customData: getAddress(r.custom_data as Address),
      createBlock: BigInt(r.create_block),
    }));
  }

  private async fetchMetadata(uri: string): Promise<TokenMetadataPayload | null> {
    if (!uri) return null;
    // Fast-path: read same-origin hosted metadata directly from local MediaStore (zero network / zero SSRF)
    const local = this.media?.resolveLocalMetadataByUri(uri);
    if (local) return local;

    const cached = this.metaCache.get(uri);
    if (cached && Date.now() - cached.ts < 60_000) return cached.data;

    // External legacy metadata fetches are strictly restricted to explicit HTTPS origin allowlist,
    // no redirects, and <= 32KB bounded response body (prevents SSRF).
    const allowed = this.allowedMetadataOrigins.some((origin) => uri.startsWith(`${origin}/`));
    if (!allowed || !uri.startsWith("https://")) return null;

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 2500);
    try {
      const res = await fetch(uri, { signal: ctrl.signal, redirect: "error" });
      if (!res.ok) return null;
      const cl = Number(res.headers.get("content-length") ?? "0");
      if (cl > 32_768) return null;

      // Streaming byte-bounded read while timeout remains armed until EOF
      let text: string;
      if (res.body) {
        const reader = res.body.getReader();
        const chunks: Uint8Array[] = [];
        let total = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            total += value.byteLength;
            if (total > 32_768) {
              await reader.cancel().catch(() => {});
              return null;
            }
            chunks.push(value);
          }
        }
        text = Buffer.concat(chunks).toString("utf8");
      } else {
        text = await res.text();
        if (Buffer.byteLength(text, "utf8") > 32_768) return null;
      }

      const ct = res.headers.get("content-type") ?? "";
      if (ct.includes("application/json") || uri.endsWith(".json")) {
        const j = JSON.parse(text) as Partial<TokenMetadataPayload>;
        const data: TokenMetadataPayload = {
          name: String(j.name ?? ""),
          symbol: String(j.symbol ?? ""),
          description: String(j.description ?? ""),
          image: String(j.image ?? ""),
          links: {
            website: String(j.links?.website ?? (j as { website?: string }).website ?? ""),
            twitter: String(j.links?.twitter ?? (j as { twitter?: string }).twitter ?? ""),
            telegram: String(j.links?.telegram ?? (j as { telegram?: string }).telegram ?? ""),
          },
          updated_at: String(j.updated_at ?? ""),
        };
        this.metaCache.set(uri, { ts: Date.now(), data });
        return data;
      }
      return null;
    } catch {
      this.metaCache.set(uri, { ts: Date.now(), data: null });
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private buildCandlesAndStats(trades: IndexedTrade[], nowSec: number): {
    candles: IndexedCandle[];
    volume24h: number | null;
    change24h: number | null;
    priceHistory: number[];
    lastTradePrice: number | null;
  } {
    if (!trades.length) {
      return { candles: [], volume24h: null, change24h: null, priceHistory: [], lastTradePrice: null };
    }
    const cutoff = nowSec - 86400;
    const candles: IndexedCandle[] = [];
    const priceHistory: number[] = [];
    const prices24h: number[] = [];
    let vol24h = 0;

    for (const tr of trades) {
      if (!(tr.price > 0)) continue;
      priceHistory.push(tr.price);
      const q = Number(tr.quoteAmount) || 0;
      if (tr.timestamp >= cutoff) {
        vol24h += q;
        prices24h.push(tr.price);
      }
      const bucket = Math.floor(tr.timestamp / 60) * 60;
      const prev = candles[candles.length - 1];
      if (prev && prev.time === bucket) {
        prev.high = Math.max(prev.high, tr.price);
        prev.low = Math.min(prev.low, tr.price);
        prev.close = tr.price;
        prev.volume = Number((prev.volume + q).toFixed(12));
      } else {
        const open = prev ? prev.close : tr.price;
        candles.push({
          time: bucket,
          open,
          high: Math.max(open, tr.price),
          low: Math.min(open, tr.price),
          close: tr.price,
          volume: Number(q.toFixed(12)),
        });
      }
    }

    const change24h =
      prices24h.length >= 2 && prices24h[0]! > 0
        ? ((prices24h[prices24h.length - 1]! - prices24h[0]!) / prices24h[0]!) * 100
        : null;

    return {
      candles,
      volume24h: prices24h.length > 0 ? vol24h : null,
      change24h,
      priceHistory: priceHistory.slice(-48),
      lastTradePrice: priceHistory.length > 0 ? priceHistory[priceHistory.length - 1]! : null,
    };
  }

  private async enrichTokenRow(row: {
    address: string;
    request_id: string;
    preset_id: string;
    creator: string;
    name: string;
    symbol: string;
    max_supply_wei: string;
    sale_amount_wei: string;
    raise_amount_wei: string;
    initial_price_wei: string;
    quote_asset: string;
    vault: string;
    custom_data: string;
    token_meta_uri: string;
    create_block: number;
    create_timestamp: number;
    pair_address: string | null;
    migrated: number;
  }): Promise<{ item: IndexedTokenItem; candles: IndexedCandle[]; trades: IndexedTrade[] }> {
    const tokenAddr = getAddress(row.address as Address);
    const vaultAddr = getAddress(row.vault as Address);
    const customDataAddr = getAddress(row.custom_data as Address);
    const nowSec = Math.floor(Date.now() / 1000);

    const [rawLaunchRes, isSettlingRes, vaultPhaseRes, totalRaisedRes, remainingRes, metadata] =
      await Promise.all([
        this.client
          .readContract({ address: this.pool, abi: POOL_ABI, functionName: "getLaunch", args: [tokenAddr] })
          .catch(() => null),
        this.client
          .readContract({ address: this.pool, abi: POOL_ABI, functionName: "isSettling", args: [tokenAddr] })
          .catch(() => false),
        this.client
          .readContract({ address: vaultAddr, abi: VAULT_ABI, functionName: "phase" })
          .catch(() => 0),
        this.client
          .readContract({ address: vaultAddr, abi: VAULT_ABI, functionName: "totalRaised" })
          .catch(() => 0n),
        this.client
          .readContract({ address: vaultAddr, abi: VAULT_ABI, functionName: "remainingForSale" })
          .catch(() => BigInt(row.sale_amount_wei)),
        this.fetchMetadata(row.token_meta_uri),
      ]);

    const rl = (rawLaunchRes ?? {}) as Record<string, unknown>;
    const rawStatus = Number(rl.status ?? 0);
    let denom = BigInt((rl.denomination as bigint) ?? 0n);
    let capWei = BigInt((rl.capWei as bigint) ?? 0n);
    let maxParticipants = Number(rl.maxParticipants ?? 0);
    let startTime = Number(rl.startTime ?? 0);
    let endTime = Number(rl.endTime ?? 0);
    let deadline = Number(rl.deadline ?? 0);

    // Unbound launch (0 tickets yet): read immutable rules directly from CustomData!
    if (rawStatus === 0) {
      const [d, cap, maxP, st, et, dl] = await Promise.all([
        this.client.readContract({ address: customDataAddr, abi: CUSTOM_DATA_ABI, functionName: "denomination" }).catch(() => 0n),
        this.client.readContract({ address: customDataAddr, abi: CUSTOM_DATA_ABI, functionName: "capWei" }).catch(() => 0n),
        this.client.readContract({ address: customDataAddr, abi: CUSTOM_DATA_ABI, functionName: "maxParticipants" }).catch(() => 0),
        this.client.readContract({ address: customDataAddr, abi: CUSTOM_DATA_ABI, functionName: "startTime" }).catch(() => 0n),
        this.client.readContract({ address: customDataAddr, abi: CUSTOM_DATA_ABI, functionName: "endTime" }).catch(() => 0n),
        this.client.readContract({ address: customDataAddr, abi: CUSTOM_DATA_ABI, functionName: "deadline" }).catch(() => 0n),
      ]);
      denom = BigInt(d as bigint);
      capWei = BigInt(cap as bigint);
      maxParticipants = Number(maxP);
      startTime = Number(st);
      endTime = Number(et);
      deadline = Number(dl);
    }

    const participantCount = Number(rl.participantCount ?? 0);
    let poolStatus: IndexedTokenItem["launch"]["status"] = "Open";
    if (Boolean(isSettlingRes)) poolStatus = "Settling";
    else if (rawStatus === 2) poolStatus = "Settled";
    else if (rawStatus === 3) poolStatus = "Cancelled";
    else if (nowSec < startTime) poolStatus = "Upcoming";
    else if (nowSec >= endTime) poolStatus = "AwaitingSettlement";
    else if (maxParticipants > 0 && participantCount >= maxParticipants) poolStatus = "Full";
    else poolStatus = "Open";

    const vaultPhase = VAULT_PHASE_NAMES[Number(vaultPhaseRes)] ?? "Created";
    const graduated = row.migrated === 1 || vaultPhase === "Migrated";
    let pairAddress: Address | null = row.pair_address ? getAddress(row.pair_address as Address) : null;
    let poolPrice: number | null = null;
    let poolTokens: string | null = null;
    let poolQuote: string | null = null;

    if (graduated) {
      if (!pairAddress) {
        try {
          const p = (await this.client.readContract({
            address: this.pcsFactory,
            abi: PCS_V2_FACTORY_ABI,
            functionName: "getPair",
            args: [tokenAddr, this.wbnb],
          })) as Address;
          if (p && p.toLowerCase() !== zeroAddress) {
            pairAddress = getAddress(p);
            this.db.prepare("UPDATE indexed_tokens SET pair_address = ?, migrated = 1 WHERE address = ?").run(pairAddress, tokenAddr);
          }
        } catch {
          // ignore
        }
      }
      if (pairAddress) {
        try {
          const [t0, reserves] = await Promise.all([
            this.client.readContract({ address: pairAddress, abi: PCS_V2_PAIR_ABI, functionName: "token0" }) as Promise<Address>,
            this.client.readContract({ address: pairAddress, abi: PCS_V2_PAIR_ABI, functionName: "getReserves" }) as Promise<readonly [bigint, bigint, number]>,
          ]);
          const tokRes = t0.toLowerCase() === tokenAddr.toLowerCase() ? reserves[0] : reserves[1];
          const bnbRes = t0.toLowerCase() === tokenAddr.toLowerCase() ? reserves[1] : reserves[0];
          poolTokens = formatUnits(tokRes, 18);
          poolQuote = formatEther(bnbRes);
          const tn = Number(poolTokens);
          const bn = Number(poolQuote);
          if (tn > 0 && bn > 0) poolPrice = bn / tn;
        } catch {
          // ignore
        }
      }
    }

    const tradeRows = this.db
      .prepare(
        "SELECT tx_hash, block_number, log_index, timestamp, venue, is_buy, trader, token_amount, quote_amount, price FROM indexed_trades WHERE token = ? ORDER BY block_number ASC, log_index ASC"
      )
      .all(tokenAddr) as {
      tx_hash: string;
      block_number: number;
      log_index: number;
      timestamp: number;
      venue: "curve" | "pcs";
      is_buy: number;
      trader: string;
      token_amount: string;
      quote_amount: string;
      price: number;
    }[];

    const trades: IndexedTrade[] = tradeRows.map((tr) => ({
      txHash: tr.tx_hash,
      blockNumber: tr.block_number,
      logIndex: tr.log_index,
      timestamp: tr.timestamp,
      venue: tr.venue,
      isBuy: tr.is_buy === 1,
      trader: tr.trader,
      tokenAmount: tr.token_amount,
      quoteAmount: tr.quote_amount,
      price: tr.price,
    }));

    const stats = this.buildCandlesAndStats(trades, nowSec);
    const initialPriceStr = formatUnits(BigInt(row.initial_price_wei), 18);
    const lastPriceStr = stats.lastTradePrice != null ? String(stats.lastTradePrice) : initialPriceStr;

    const item: IndexedTokenItem = {
      address: tokenAddr,
      name: row.name,
      symbol: row.symbol,
      creator: getAddress(row.creator as Address),
      presetId: row.preset_id,
      quoteAsset: getAddress(row.quote_asset as Address),
      quoteSymbol: "BNB",
      isNativeBnb: true,
      maxSupply: formatUnits(BigInt(row.max_supply_wei), 18),
      saleAmount: formatUnits(BigInt(row.sale_amount_wei), 18),
      raiseAmount: formatEther(BigInt(row.raise_amount_wei)),
      remainingForSale: formatUnits(BigInt(remainingRes as bigint), 18),
      totalRaised: formatEther(BigInt(totalRaisedRes as bigint)),
      initialPrice: initialPriceStr,
      lastPrice: lastPriceStr,
      vault: vaultAddr,
      customData: customDataAddr,
      tokenMetaUri: row.token_meta_uri,
      blockNumber: row.create_block,
      launchTimestamp: row.create_timestamp,
      metadata,
      vaultPhase,
      graduated,
      pairAddress,
      poolPrice,
      poolTokens,
      poolQuote,
      volume24h: stats.volume24h,
      change24h: stats.change24h,
      priceHistory: stats.priceHistory,
      launch: {
        status: poolStatus,
        rawStatus,
        denominationWei: denom.toString(),
        denominationBnb: formatEther(denom),
        capWei: capWei.toString(),
        capBnb: formatEther(capWei),
        participantCount,
        maxParticipants,
        minParticipants: 3,
        startTime,
        endTime,
        deadline,
        totalDepositedWei: BigInt((rl.totalDeposited as bigint) ?? 0n).toString(),
        netSpentWei: BigInt((rl.netSpent as bigint) ?? 0n).toString(),
        tokensAcquiredWei: BigInt((rl.tokensAcquired as bigint) ?? 0n).toString(),
        tokenPerTicketWei: BigInt((rl.tokenPerTicket as bigint) ?? 0n).toString(),
        refundPerTicketWei: BigInt((rl.refundPerTicket as bigint) ?? 0n).toString(),
        claimedTokensWei: BigInt((rl.claimedTokens as bigint) ?? 0n).toString(),
        unclaimedTokensWei: BigInt((rl.unclaimedTokens as bigint) ?? 0n).toString(),
        paidRefundsWei: BigInt((rl.paidRefunds as bigint) ?? 0n).toString(),
        dueRefundsWei: BigInt((rl.dueRefunds as bigint) ?? 0n).toString(),
        settledBlock: Number(rl.settledBlock ?? 0),
        finalRoot: BigInt((rl.finalRoot as bigint) ?? 0n).toString(),
      },
    };

    return { item, candles: stats.candles, trades: trades.slice(-100).reverse() };
  }

  async listTokens(): Promise<{
    tokens: IndexedTokenItem[];
    updatedAt: number;
    indexedBlock: number;
    headBlock: number;
    gaps: { from: number; to: number }[];
  }> {
    if (Date.now() - this.lastUpdatedAt > 4000) {
      await this.syncOnce().catch(() => {});
    }
    const rows = this.db
      .prepare("SELECT * FROM indexed_tokens ORDER BY create_block DESC")
      .all() as Parameters<MarketIndexer["enrichTokenRow"]>[0][];
    const enriched = await Promise.all(rows.map((r) => this.enrichTokenRow(r)));
    return {
      tokens: enriched.map((e) => e.item),
      updatedAt: this.lastUpdatedAt || Date.now(),
      indexedBlock: Number(this.getIndexedBlock()),
      headBlock: Number(this.lastHeadBlock),
      gaps: this.getGaps(),
    };
  }

  async getTokenDetail(addrRaw: string): Promise<IndexedTokenDetail | null> {
    if (!isAddress(addrRaw)) return null;
    const addr = getAddress(addrRaw);
    if (Date.now() - this.lastUpdatedAt > 3000) {
      await this.syncOnce().catch(() => {});
    }
    let row = this.db
      .prepare("SELECT * FROM indexed_tokens WHERE address = ?")
      .get(addr) as Parameters<MarketIndexer["enrichTokenRow"]>[0] | undefined;
    if (!row) {
      await this.ensureTokenIndexed(addr);
      row = this.db
        .prepare("SELECT * FROM indexed_tokens WHERE address = ?")
        .get(addr) as Parameters<MarketIndexer["enrichTokenRow"]>[0] | undefined;
    }
    if (!row) return null;
    const { item, candles, trades } = await this.enrichTokenRow(row);
    return {
      token: item,
      candles,
      trades,
      updatedAt: this.lastUpdatedAt || Date.now(),
      indexedBlock: Number(this.getIndexedBlock()),
      headBlock: Number(this.lastHeadBlock),
      ...(this.lastHeadTimestamp > 0 ? { headTimestamp: this.lastHeadTimestamp } : {}),
      gaps: this.getGaps(),
    };
  }
}
