// No wallet or private keys. All reads in a snapshot use the same BSC block.
// Classic ABIs: github.com/four-meme-community/fourmeme-docs/tree/main/abi
import {
  createPublicClient,
  fallback,
  formatEther,
  getAddress,
  http,
  isAddress,
  parseAbi,
  parseEther,
  zeroAddress,
  type Address,
  type Hash,
} from "viem";
import { bsc } from "viem/chains";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  validAmount,
  type Detail,
  type Estimate,
  type Listing,
  type Snapshot,
  type TokenMechanics,
  type Trade,
} from "../src/lib/spot.ts";

import { manager, helper, core, tools, wbnb, router, factory, abi, classicEvents, openEvents } from "../src/lib/bsc.ts";
import { classicBuy, classicSell, pcsQuote } from "../src/lib/classicQuote.ts";
import { creatorPreset, creatorTags } from "../src/lib/openIssue.ts";
import { issueApi } from "./issue.ts";
import { createBoard, getIcon } from "./dex.ts";
import { applyRateHeaders, clientKey, SlidingWindowLimiter } from "./rateLimit.ts";
import { telemetry, type RouteGroup } from "./telemetry.ts";
import { SingleFlightCache } from "./cache.ts";
import { metadata, peekMetadata } from "./metadata.ts";
import { discoverFour, type FourDiscovery } from "./fourMarket.ts";
import { createMarketIndex, type MarketIndex } from "./marketIndex.ts";
import type { TradePage } from "../src/lib/spot.ts";

let index: MarketIndex | undefined;
function marketIndex() {
  return index ??= createMarketIndex(process.env.CAT_MARKET_DB || ":memory:");
}
const failures = { head: 0, classicLogs: 0, openLogs: 0, classicReads: 0, openReads: 0, index: 0, history: 0 };
const blockTimes = new SingleFlightCache<number>({ maxEntries: 4096, ttlMs: 3600000 });

const archiveUrl = "https://56.rpc.thirdweb.com";
const currentUrl = "https://bsc-rpc.publicnode.com";
const rpcUrls = [process.env.BSC_MARKET_RPC, currentUrl, archiveUrl].filter(
  (url): url is string => Boolean(url),
);
telemetry.setRpcUrls(rpcUrls);
const rpc = createPublicClient({
  chain: bsc,
  transport: fallback(
    rpcUrls.map((url) => http(url, { timeout: 7000, retryCount: 0 })),
    { retryCount: 0 },
  ),
});
// PublicNode can reject historical log requests even when current reads work.
const launchReaders = [...new Set([archiveUrl, ...rpcUrls])].map((url) =>
  createPublicClient({ chain: bsc, transport: http(url, { timeout: 5000, retryCount: 0 }) }),
);
const launchChecks = new SingleFlightCache<boolean>({ maxEntries: 256, ttlMs: 3_600_000 });
const swapEvents = parseAbi([
  "event Swap(address indexed sender,uint256 amount0In,uint256 amount1In,uint256 amount0Out,uint256 amount1Out,address indexed to)",
]);
export class MarketError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
type Tick = {
  tx: Hash;
  index: number;
  time: number;
  block: number;
  buy: boolean;
  cost: bigint;
  amount: bigint;
};
type Entry = {
  address: Address;
  source: Listing["source"];
  block: number;
  created: boolean;
  ticks: Tick[];
  creatorIncentives?: boolean;
};
type Frame = Pick<Snapshot, "from" | "to" | "timestamp"> & {
  entries: Map<Address, Entry>;
  missing?: Set<Listing["source"]>;
  hash?: string;
  parent?: { block: number; hash: string };
};
const unit = 10n ** 18n;
const priceOf = (cost: bigint, amount: bigint) => formatEther((cost * unit) / amount);
function record(
  entry: Entry,
  log: { transactionHash: Hash; logIndex: number; blockNumber: bigint; blockTimestamp?: bigint | null },
  buy: boolean,
  cost: bigint,
  amount: bigint,
) {
  if (amount <= 0n || cost <= 0n) return;
  entry.ticks.push({
    tx: log.transactionHash,
    index: log.logIndex,
    block: Number(log.blockNumber),
    time: Number(log.blockTimestamp ?? 0n),
    buy,
    cost,
    amount,
  });
}
function history(entry: Entry): Trade[] {
  return entry.ticks.map(({ cost, amount, ...tick }) => ({
    ...tick,
    amount: formatEther(amount),
    bnb: formatEther(cost),
    price: priceOf(cost, amount),
  }));
}
function stats(entry: Entry) {
  return {
    trades: entry.ticks.length,
    volume: formatEther(entry.ticks.reduce((v, t) => v + t.cost, 0n)),
    trend: entry.ticks.slice(-32).map((t) => Number(priceOf(t.cost, t.amount))),
  };
}
async function head() {
  if ((await rpc.getChainId()) !== 56) throw new Error("chain");
  const blockNumber = (await rpc.getBlockNumber({ cacheTime: 0 })) - 3n;
  const { timestamp, hash } = await rpc.getBlock({ blockNumber });
  const result = { to: Number(blockNumber), timestamp: Number(timestamp), hash };
  telemetry.recordBscHead(result.to, result.timestamp);
  return result;
}
async function latestBlock() {
  if ((await rpc.getChainId()) !== 56) throw new Error("chain");
  const blockNumber = await rpc.getBlockNumber({ cacheTime: 0 });
  const { timestamp } = await rpc.getBlock({ blockNumber });
  const result = { to: Number(blockNumber), timestamp: Number(timestamp) };
  telemetry.recordBscHead(result.to, result.timestamp);
  return result;
}
const windowSize = 6000;
const backfillSize = 1500;
async function rangedLogs<T>(
  start: number,
  to: number,
  read: (fromBlock: bigint, toBlock: bigint) => Promise<T[]>,
) {
  const rows: T[] = [];
  for (let i = start; i <= to; i += 3000) {
    const pages: Promise<T[]>[] = [];
    for (let j = i; j <= to && j < i + 3000; j += 1000) {
      pages.push(read(BigInt(j), BigInt(Math.min(j + 999, to))));
    }
    for (const page of await Promise.all(pages)) for (const row of page) rows.push(row);
  }
  return rows;
}
async function loadFrame(previous?: Frame): Promise<Frame> {
  const { to, timestamp, hash } = await head().catch((error) => { failures.head++; throw error; });
  if (previous && to <= previous.to && (to < previous.to || hash === previous.hash)) return previous;
  let checkpoint: ReturnType<MarketIndex["checkpoint"]>;
  try { checkpoint = index?.checkpoint(); }
  catch { failures.index++; }
  let parent: Frame["parent"];
  if (checkpoint && checkpoint.block <= to) {
    const block = await rpc.getBlock({ blockNumber: BigInt(checkpoint.block) }).catch(() => undefined);
    if (block) parent = { block: checkpoint.block, hash: block.hash };
    else failures.index++;
    if (parent && parent.hash !== checkpoint.hash) {
      previous = undefined;
      blockTimes.clear();
      backfills.clear();
      latestBoard = undefined;
      cache.clear();
    }
  }
  const from = Math.max(0, to - windowSize + 1);
  const start = Math.max(from, (previous?.to ?? -1) + 1);
  const [classicResult, openResult] = await Promise.allSettled([
    rangedLogs(previous?.missing?.has("Classic") ? from : start, to, (fromBlock, toBlock) =>
      rpc.getLogs({ address: manager, events: classicEvents, fromBlock, toBlock, strict: true }),
    ),
    rangedLogs(previous?.missing?.has("OpenFour") ? from : start, to, (fromBlock, toBlock) =>
      rpc.getLogs({ address: core, events: openEvents, fromBlock, toBlock, strict: true }),
    ),
  ]);
  const missing = new Set<Listing["source"]>();
  if (classicResult.status === "rejected") { failures.classicLogs++; missing.add("Classic"); }
  if (openResult.status === "rejected") { failures.openLogs++; missing.add("OpenFour"); }
  if (missing.size === 2) throw new MarketError(503, "logs_unavailable");
  const classic = classicResult.status === "fulfilled" ? classicResult.value : [];
  const open = openResult.status === "fulfilled" ? openResult.value : [];
  const entries = new Map<Address, Entry>();
  for (const [key, item] of previous?.entries ?? []) {
    if (missing.has(item.source)) continue;
    const ticks = item.ticks.filter((t) => t.block >= from);
    const created = item.created && item.block >= from;
    if (created || ticks.length)
      entries.set(key, { ...item, ticks, created, block: created ? item.block : ticks[0]!.block });
  }
  function entry(address: Address, source: Listing["source"], block: bigint): Entry {
    const current = entries.get(address) ?? {
      address,
      source,
      block: Number(block),
      created: false,
      ticks: [],
    };
    entries.set(address, current);
    return current;
  }
  for (const l of classic) {
    const e = entry(l.args.token, "Classic", l.blockNumber);
    if (l.eventName === "TokenCreate") e.created = true;
    else record(e, l, l.eventName === "TokenPurchase", l.args.cost, l.args.amount);
  }
  for (const l of open) {
    if (l.args.quoteAsset !== wbnb) continue;
    const e = entry(l.args.token, "OpenFour", l.blockNumber);
    if (l.eventName === "TokenCreated") {
      e.created = true;
      e.creatorIncentives = matchesCreatorPreset(l.args);
    } else record(e, l, l.args.isBuy, l.args.curveQuoteAmount, l.args.tokenAmount);
  }
  return { from, to, timestamp, entries, missing, hash, parent };
}

function label(s: string) {
  return s
    .replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, "")
    .trim()
    .slice(0, 80);
}
async function readClassic(entries: Entry[], blockNumber: bigint, failed?: () => void): Promise<Listing[]> {
  if (!entries.length) return [];
  const calls = entries.flatMap(
    ({ address }) =>
      [
        { address: helper, abi, functionName: "getTokenInfo", args: [address] },
        { address, abi, functionName: "name" },
        { address, abi, functionName: "symbol" },
        { address, abi, functionName: "decimals" },
      ] as const,
  );
  const results = await rpc.multicall({ contracts: calls, blockNumber, batchSize: 4096 });
  return entries.flatMap((entry, i) => {
    if (results[i * 4]?.status === "failure" || results[i * 4 + 1]?.status === "failure" ||
        results[i * 4 + 2]?.status === "failure" || results[i * 4 + 3]?.status === "failure") failed?.();
    const info = results[i * 4]?.result;
    const name = results[i * 4 + 1]?.result,
      symbol = results[i * 4 + 2]?.result;
    if (
      !Array.isArray(info) ||
      info[1] !== manager ||
      info[2] !== zeroAddress ||
      typeof name !== "string" ||
      typeof symbol !== "string" ||
      results[i * 4 + 3]?.result !== 18
    )
      return [];
    return [
      {
        address: entry.address,
        source: entry.source,
        block: entry.block,
        created: entry.created,
        name: label(name),
        symbol: label(symbol),
        raised: formatEther(info[9]),
        target: formatEther(info[10]),
        graduated: Boolean(info[11]),
        price: info[11] ? null : formatEther(info[3]),
        ...stats(entry),
      },
    ];
  });
}

async function readOpen(entry: Entry, blockNumber: bigint) {
  const data = await rpc.readContract({
    address: core,
    abi,
    functionName: "tokens",
    args: [entry.address],
    blockNumber,
  });
  if (!data[17] || data[3] !== entry.address || data[9] !== wbnb) return;
  const [phase, raised, decimals] = await Promise.all([
    rpc.readContract({ address: data[10], abi, functionName: "phase", blockNumber }),
    rpc.readContract({ address: data[10], abi, functionName: "totalRaised", blockNumber }),
    rpc.readContract({ address: entry.address, abi, functionName: "decimals", blockNumber }),
  ]);
  if (decimals !== 18) return;
  const last = entry.ticks.at(-1);
  const listing: Listing = {
    address: entry.address,
    source: "OpenFour",
    creator: data[1],
    presetId: String(data[2]),
    block: Number(data[16]),
    created: entry.created,
    name: label(data[4]),
    symbol: label(data[5]),
    raised: formatEther(raised),
    target: formatEther(data[8]),
    graduated: phase === 3,
    price: phase === 1 && last ? priceOf(last.cost, last.amount) : null,
    ...stats(entry),
  };
  return { listing, paused: data[18] || (phase !== 1 && phase !== 3) };
}

let last: Frame | undefined;
let refreshing: Promise<Frame> | undefined;
let expiry = 0;
async function frame() {
  if (last && Date.now() < expiry) return last;
  refreshing ??= loadFrame(last)
    .then((f) => {
      expiry = Date.now() + 5000;
      last = f;
      return f;
    })
    .finally(() => {
      refreshing = undefined;
    });
  return refreshing;
}
const cache = new Map<string, Promise<Snapshot | Detail>>();
function cached<T extends Snapshot | Detail>(key: string, load: () => Promise<T>) {
  const pending = cache.get(key);
  if (pending) return pending as Promise<T>;
  if (cache.size >= 100) cache.delete(cache.keys().next().value!);
  const p = load().catch((err) => {
    cache.delete(key);
    throw err;
  });
  cache.set(key, p);
  return p;
}
export async function feed() {
  const f = await frame();
  const { from, to, timestamp, entries } = f;
  return cached(String(to), async (): Promise<Snapshot> => {
    let partial = !!f.missing?.size;
    function classicFailure() { failures.classicReads++; partial = true; }
    const recent = [...entries.values()]
      .sort((a, b) => (b.ticks.at(-1)?.block ?? b.block) - (a.ticks.at(-1)?.block ?? a.block))
      .slice(0, 160);
    const [classic, open] = await Promise.all([
      readClassic(
        recent.filter((e) => e.source === "Classic"),
        BigInt(to), classicFailure,
      ).catch(() => { classicFailure(); return []; }),
      Promise.all(recent.filter((e) => e.source === "OpenFour").map((e) =>
        readOpen(e, BigInt(to)).catch(() => { failures.openReads++; partial = true; }),
      )),
    ]);
    const listings = [...classic, ...open.flatMap((o) => (o ? [o.listing] : []))].sort(
      (a, b) => b.block - a.block,
    );
    if (partial && !listings.length) throw new MarketError(503, "markets_incomplete");
    const trades = new Map<Address, Trade[]>();
    const tape: NonNullable<Snapshot["tape"]> = [];
    for (const { address } of listings) {
      const ticks = history(entries.get(address)!);
      trades.set(address, ticks);
      for (const t of ticks.slice(-40)) tape.push({ ...t, address });
    }
    tape.sort((a, b) => b.block - a.block || b.index - a.index);
    if (tape.length > 40) tape.length = 40;
    const snapshot = { from, to, timestamp, listings, tape, partial };
    if (index && last === f) {
      try { index.record(snapshot, trades, f.parent, f.hash); }
      catch { failures.index++; }
    }
    return snapshot;
  });
}

async function resolve(address: Address, f: Frame) {
  const blockNumber = BigInt(f.to);
  const entry: Entry = f.entries.get(address) ?? {
    address,
    block: 0,
    source: "Classic",
    created: false,
    ticks: [],
  };
  const [classic] = entry.source === "Classic" ? await readClassic([entry], blockNumber) : [];
  const open = classic ? undefined : await readOpen(entry, blockNumber);
  const listing = classic ?? open?.listing;
  if (!listing) throw new MarketError(404, "unsupported");
  if (open?.paused) return { listing, venue: "Unavailable" as const };
  if (!listing.graduated) return { listing, venue: listing.source };
  const pair = await rpc.readContract({
    address: factory,
    abi,
    functionName: "getPair",
    args: [address, wbnb],
    blockNumber,
  });
  if (pair !== zeroAddress) {
    const [r0, r1] = await rpc.readContract({ address: pair, abi, functionName: "getReserves", blockNumber });
    if (r0 && r1) {
      listing.price = BigInt(address) < BigInt(wbnb) ? priceOf(r1, r0) : priceOf(r0, r1);
      return { listing, venue: "PCS V2" as const, pair };
    }
  }
  return { listing, venue: "Unavailable" as const };
}

function matchesCreatorPreset(args: { presetId: bigint; encodedTags: string }) {
  return args.presetId === BigInt(creatorPreset) && args.encodedTags === creatorTags;
}

async function verifyCreatorPreset(listing: Listing, entry?: Entry) {
  if (listing.presetId !== String(creatorPreset)) return false;
  if (entry?.creatorIncentives !== undefined) return entry.creatorIncentives;
  // Older launches fall outside the rolling scan. Check the tags actually emitted at creation.
  const block = BigInt(listing.block);
  return launchChecks.getOrLoad(`${listing.address}:${block}`, async () => {
    for (const reader of launchReaders) {
      const logs = await reader.getLogs({
        address: core,
        event: openEvents[0],
        args: { token: listing.address },
        fromBlock: block,
        toBlock: block,
        strict: true,
      }).catch(() => undefined);
      if (!logs?.length) continue;
      const launch = logs[0];
      if (logs.length !== 1 || !launch || launch.removed || launch.args.token !== listing.address ||
          launch.args.quoteAsset !== wbnb) throw Error("invalid_launch_event");
      return matchesCreatorPreset(launch.args);
    }
    throw Error("launch_event_unavailable");
  });
}

async function classicTaxes(address: Address, blockNumber: bigint) {
  const info = await rpc.readContract({ address: manager, abi, functionName: "_tokenInfos", args: [address], blockNumber });
  if (info[0] !== address || info[1] !== zeroAddress) return;
  const creator = (info[2] >> 10n) & 63n;
  if (creator === 0n) return { buyTax: 0, sellTax: 0 };
  if (creator !== 8n && creator !== 9n) return;
  const [buy, sell] = await rpc.multicall({
    contracts: [
      { address, abi, functionName: "feeRateBuy" },
      { address, abi, functionName: "feeRateSell" },
    ],
    blockNumber,
  });
  const rate = (value?: bigint) => (value !== undefined && value < 100n ? Number(value) : null);
  return { buyTax: rate(buy.result), sellTax: rate(sell.result) };
}

async function readTrades(address: Address, result: { listing: Listing; pair?: Address }, f: Frame, tipLogStart?: number) {
  const { from, to } = f;
  const market: Entry = { address, block: 0, created: false, source: result.listing.source, ticks: [] };
  if (result.pair) {
    const pairAddress = result.pair;
    const swaps = await rangedLogs(from, to, (fromBlock, toBlock) =>
      rpc.getLogs({ address: pairAddress, events: swapEvents, fromBlock, toBlock, strict: true }),
    );
    const first = BigInt(address) < BigInt(wbnb);
    for (const l of swaps) {
      const { amount0In, amount0Out, amount1In, amount1Out } = l.args;
      const base = first ? amount0Out - amount0In : amount1Out - amount1In;
      const quote = first ? amount1In - amount1Out : amount0In - amount0Out;
      const buy = base > 0n;
      record(market, l, buy, buy ? quote : -quote, buy ? base : -base);
    }
    Object.assign(result.listing, stats(market));
  } else if (tipLogStart !== undefined) {
    const start = Math.max(from, tipLogStart, to - windowSize + 1);
    if (result.listing.source === "Classic") {
      const logs = await rangedLogs(start, to, (fromBlock, toBlock) =>
        rpc.getLogs({ address: manager, events: classicEvents, fromBlock, toBlock, strict: true }),
      );
      for (const l of logs) {
        if (l.args.token.toLowerCase() !== address.toLowerCase()) continue;
        if (l.eventName === "TokenCreate") {
          market.created = true;
          market.block = Number(l.blockNumber);
        } else {
          record(market, l, l.eventName === "TokenPurchase", l.args.cost, l.args.amount);
        }
      }
    } else {
      const logs = await rangedLogs(start, to, (fromBlock, toBlock) =>
        rpc.getLogs({ address: core, events: openEvents, fromBlock, toBlock, strict: true }),
      );
      for (const l of logs) {
        if (l.args.token.toLowerCase() !== address.toLowerCase() || l.args.quoteAsset !== wbnb) continue;
        if (l.eventName === "TokenCreated") {
          market.created = true;
          market.block = Number(l.blockNumber);
          market.creatorIncentives = matchesCreatorPreset(l.args);
        } else {
          record(market, l, l.args.isBuy, l.args.curveQuoteAmount, l.args.tokenAmount);
        }
      }
    }
    const lastTick = market.ticks.at(-1);
    Object.assign(result.listing, {
      ...(market.created ? { created: true, block: market.block } : {}),
      ...(result.listing.source === "OpenFour" && !result.listing.graduated && lastTick
        ? { price: priceOf(lastTick.cost, lastTick.amount) }
        : {}),
      ...stats(market),
    });
  } else {
    market.ticks = f.entries.get(address)?.ticks ?? [];
  }
  return history(market);
}

async function timestamps(trades: Trade[]) {
  const missing = [...new Set(trades.filter((t) => !t.time).map((t) => t.block))];
  if (!missing.length) return;
  const times = new Map<number, number>();
  for (let i = 0; i < missing.length; i += 6) {
    await Promise.all(
      missing.slice(i, i + 6).map(async (n) => {
        const time = await blockTimes.getOrLoad(String(n), async () =>
          Number((await rpc.getBlock({ blockNumber: BigInt(n) })).timestamp));
        times.set(n, time);
      }),
    );
  }
  for (const t of trades) if (!t.time) t.time = times.get(t.block)!;
}

async function loadDetail(address: Address, f: Frame, tipLogStart?: number): Promise<Detail> {
  const { from, to, timestamp } = f;
  const result = await resolve(address, f);
  const incomplete = !result.pair && f.missing?.has(result.listing.source);
  const trades = await readTrades(address, result, f, incomplete ? from : tipLogStart);
  await timestamps(trades);
  if (index && !tipLogStart && f === last) {
    try { index.recordRange(address, result.pair, from, to, trades); }
    catch { failures.index++; }
  }
  let buyCount = 0,
    sellCount = 0,
    buyWei = 0n,
    sellWei = 0n;
  for (const tick of trades) {
    if (tick.buy) {
      buyCount++;
      buyWei += parseEther(tick.bnb);
    } else {
      sellCount++;
      sellWei += parseEther(tick.bnb);
    }
  }
  const netWei = buyWei - sellWei;
  let remainingToGraduate = "0";
  if (!result.listing.graduated) {
    try {
      const rem = parseEther(result.listing.target) - parseEther(result.listing.raised);
      remainingToGraduate = formatEther(rem > 0n ? rem : 0n);
    } catch {
      remainingToGraduate = "0";
    }
  }
  const classic = result.listing.source === "Classic";
  const taxes = classic ? await classicTaxes(address, BigInt(to)).catch(() => undefined) : undefined;
  const creatorIncentives = classic
    ? undefined
    : await verifyCreatorPreset(result.listing, f.entries.get(address)).catch(() => null);
  const mechanics: TokenMechanics = {
    venueContract: result.pair ?? (result.listing.source === "OpenFour" ? core : manager),
    remainingToGraduate,
    buyTax: taxes?.buyTax ?? null,
    sellTax: taxes?.sellTax ?? null,
    creatorIncentives,
    buyCount,
    sellCount,
    buyVolume: formatEther(buyWei),
    sellVolume: formatEther(sellWei),
    netFlow: (netWei < 0n ? "-" : "") + formatEther(netWei < 0n ? -netWei : netWei),
  };
  const hasOlder = from > 0 && !result.listing.created &&
    (result.listing.source === "Classic" || result.listing.block < from);
  return { ...result, from, to, timestamp, history: trades.reverse(), mechanics, hasOlder };
}

// Only query verified venues. An empty scan still advances the exclusive block cursor.
const backfills = new SingleFlightCache<TradePage>({ maxEntries: 64, ttlMs: 60000 });
async function olderTrades(address: Address, params: URLSearchParams) {
  const before = Number(params.get("before"));
  if (!Number.isSafeInteger(before) || before <= 0) throw new MarketError(400, "invalid_cursor");
  const store = marketIndex();
  const latest = await detail(address);
  const pair = latest.pair;
  if (params.get("pair") !== (pair ?? null)) throw new MarketError(409, "venue_changed");
  const floor = Math.max(1, latest.to - 192000, latest.listing.source === "OpenFour" ? latest.listing.block : 0);
  if (before > latest.from) throw new MarketError(400, "invalid_cursor");
  if (before <= floor) return { history: [], before, hasOlder: false, gap: false };
  return backfills.getOrLoad(`${address}:${pair}:${before}`, async () => {
    const start = Math.max(floor, store.coveredFrom(address, pair, before));
    let canContinue = start > floor;
    if (start === before) {
      const from = Math.max(floor, before - backfillSize);
      const listing = { ...latest.listing, created: false };
      const range = { from, to: before - 1, timestamp: 0, entries: new Map<Address, Entry>() };
      const trades = await readTrades(address, { listing, pair }, range, from);
      store.recordRange(address, pair, from, range.to, trades);
      canContinue = from > floor && !listing.created;
    }
    const page = store.history(address, pair, before, 500);
    const covered = store.coveredFrom(address, pair, before);
    // Do not jump across an unscanned gap just because the index has older trades.
    const rows = page.history.filter((t) => t.block >= covered && t.block >= floor);
    await timestamps(rows);
    const cursor = rows[0]?.block ?? Math.max(covered, floor);
    const hasOlder = cursor > floor && (cursor > covered || canContinue);
    return { history: rows, before: cursor, hasOlder, gap: false };
  }).catch((error) => { failures.history++; throw error; });
}

let latestBoard: Snapshot | undefined;
function warm(address: Address) {
  void metadata(address).catch(() => undefined);
}
let lastFourDiscovery: FourDiscovery | undefined;
let fourListings: Listing[] = [];
let fourRefresh: Promise<void> | undefined;
function withMetadata(row: Listing): Listing {
  return { ...row, ...fourListings.find((candidate) => candidate.address.toLowerCase() === row.address.toLowerCase()), ...peekMetadata(row.address) };
}
async function refreshFourListings(snapshot: Snapshot) {
  const discovery = await discoverFour().catch(() => undefined);
  if (!discovery || discovery === lastFourDiscovery) return;
  lastFourDiscovery = discovery;
  const rows: Listing[] = [];
  for (let i = 0; i < discovery.candidates.length && rows.length < 80; i += 12) {
    const batch = await Promise.all(discovery.candidates.slice(i, i + 12).map(async (candidate) => {
      try {
        const resolved = await resolve(candidate.address, { from: snapshot.from, to: snapshot.to, timestamp: snapshot.timestamp, entries: new Map() });
        return { ...resolved.listing, ...candidate };
      } catch {
        return undefined;
      }
    }));
    for (const row of batch) if (row) rows.push(row);
  }
  fourListings = rows;
}
async function officialFourListings(snapshot: Snapshot) {
  if (process.env.FOUR_MARKET_API === "0") return fourListings;
  fourRefresh ??= refreshFourListings(snapshot).finally(() => { fourRefresh = undefined; });
  return fourListings;
}
export async function boardSnapshot(): Promise<Snapshot> {
  marketIndex();
  let snapshot: Snapshot;
  try {
    snapshot = await feed();
  } catch (error) {
    if (!latestBoard || Date.now() / 1000 - latestBoard.timestamp > 300) throw error;
    snapshot = { ...latestBoard, stale: true };
  }
  if (!snapshot.stale) {
    const current = new Set(snapshot.listings.map((row) => row.address.toLowerCase()));
    const official = await officialFourListings(snapshot);
    const extra = official.filter((row) => !current.has(row.address.toLowerCase()));
    if (extra.length) snapshot = { ...snapshot, listings: snapshot.listings.concat(extra) };
  }
  if (!snapshot.stale && snapshot !== latestBoard && (!latestBoard || latestBoard.to <= snapshot.to)) {
    latestBoard = snapshot;
    for (const row of [...snapshot.listings].sort((a, b) => b.trades - a.trades)) warm(row.address);
    if (snapshot.tape?.some((t) => !t.time)) void timestamps(snapshot.tape).catch(() => { failures.history++; });
  }
  telemetry.recordMarkets(snapshot.timestamp, snapshot.listings.length, snapshot.partial || snapshot.stale);
  return { ...snapshot, listings: snapshot.listings.map(withMetadata) };
}

export async function detail(address: Address) {
  const f = await frame();
  try {
    return await cached(f.to + address, () => loadDetail(address, f));
  } catch (err) {
    // Newly launched tokens confirm before the rolling head - 3 board catches up.
    if (!(err instanceof MarketError) || err.status !== 404) throw err;
    const tip = await latestBlock();
    if (tip.to <= f.to) throw err;
    const tipFrame: Frame = { from: f.from, to: tip.to, timestamp: tip.timestamp, entries: new Map() };
    return cached(tip.to + address, () => loadDetail(address, tipFrame, f.to + 1));
  }
}

export async function estimate(address: Address, buy: boolean, input: string): Promise<Estimate> {
  if (!validAmount(input)) throw new MarketError(400, "invalid_amount");
  const amount = parseEther(input);
  let { to, timestamp } = await head();
  let resolved: Awaited<ReturnType<typeof resolve>>;
  try {
    resolved = await resolve(address, { from: to, to, timestamp, entries: new Map() });
  } catch (err) {
    if (!(err instanceof MarketError) || err.status !== 404) throw err;
    const tip = await latestBlock();
    if (tip.to <= to) throw err;
    to = tip.to;
    timestamp = tip.timestamp;
    resolved = await resolve(address, { from: to, to, timestamp, entries: new Map() });
  }
  const blockNumber = BigInt(to);
  const { venue, listing } = resolved;
  if (venue === "Unavailable") throw new MarketError(422, "unavailable");
  let out: bigint,
    fee: bigint | undefined,
    spent = amount;
  let tax: number | undefined;
  if (venue === "Classic") {
    if (buy) ({ output: out, fee, value: spent, tax } = await classicBuy(rpc, address, amount, blockNumber));
    else ({ output: out, fee, tax } = await classicSell(rpc, address, amount, blockNumber));
  } else if (venue === "OpenFour") {
    const { result } = await rpc.simulateContract({
      address: tools,
      abi,
      functionName: buy ? "estimateBuyByBudget" : "estimateSell",
      args: [address, zeroAddress, amount, 0n, "0x"],
      blockNumber,
    });
    out = buy ? result.tokenAmount : result.userReceives;
    if (buy) spent = result.userPays;
    fee = result.totalFee;
  } else {
    ({ output: out, tax } = await pcsQuote(
      rpc,
      address,
      listing.source === "Classic",
      buy,
      amount,
      blockNumber,
    ));
  }
  if (out <= 0n || spent <= 0n) throw new MarketError(422, "unavailable");
  return {
    venue,
    block: to,
    timestamp,
    input: formatEther(spent),
    output: formatEther(out),
    tax,
    fee: fee === undefined ? undefined : formatEther(fee),
  };
}

const dexBoard = createBoard(
  feed,
  (addresses, block) =>
    readClassic(
      addresses.map((address) => ({ address, source: "Classic", block: 0, created: false, ticks: [] })),
      block,
    ),
  async (addresses, blockNumber) => {
    const results = await rpc.multicall({
      contracts: addresses.map(
        (address) => ({ address: factory, abi, functionName: "getPair", args: [address, wbnb] }) as const,
      ),
      blockNumber,
    });
    const pairs = new Map<Address, Address>();
    for (const [index, address] of addresses.entries()) {
      const pair = results[index]?.result;
      if (typeof pair === "string" && isAddress(pair) && pair !== zeroAddress) pairs.set(address, pair);
    }
    return pairs;
  },
);
const MARKET_CONCURRENCY_LIMIT = 24;
const readLimiter = new SlidingWindowLimiter({ limit: 240, windowMs: 60_000 });
const iconLimiter = new SlidingWindowLimiter({ limit: 360, windowMs: 60_000 });
let pending = 0;
export async function marketApi(req: IncomingMessage, res: ServerResponse, next: () => void) {
  if (!req.url?.startsWith("/api/spot/")) return next();
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  const startedAt = Date.now();
  let group: RouteGroup | null = null;
  function send(code: number, value: unknown) {
    res.statusCode = code;
    if (group) telemetry.recordRequest(group, code, Date.now() - startedAt);
    res.end(JSON.stringify(value));
  }
  if (req.url.startsWith("/api/spot/issue")) return issueApi(req, res, req.url, rpc);
  if (req.method !== "GET") return send(405, { error: "method" });
  const { pathname, searchParams } = new URL(req.url, "http://localhost");
  if (pathname === "/api/spot/health") return send(200, { ok: true });
  if (pathname === "/api/spot/status") {
    group = "status";
    return send(200, { ...telemetry.snapshot({ market: MARKET_CONCURRENCY_LIMIT, issue: 5 }), failures });
  }
  const key = pathname.match(/^\/api\/spot\/icon\/([a-zA-Z0-9_-]{8,100})$/)?.[1];
  const limiter = key ? iconLimiter : readLimiter;
  const limit = limiter.check(clientKey(req));
  applyRateHeaders(res, limit);
  if (!limit.allowed) {
    telemetry.recordRateLimited();
    return send(429, { error: "rate_limited", retryAfterSec: limit.retryAfterSec });
  }
  if (pending >= MARKET_CONCURRENCY_LIMIT) return send(429, { error: "busy" });
  pending++;
  telemetry.setInflight("market", pending);
  try {
    if (key) {
      group = "icon";
      const icon = await getIcon(key, searchParams.get("sig"));
      if (!icon) return send(404, { error: "no_icon" });
      res.setHeader("Content-Type", icon.type);
      res.setHeader("Cache-Control", "public,max-age=86400");
      res.setHeader("X-Content-Type-Options", "nosniff");
      telemetry.recordRequest("icon", 200, Date.now() - startedAt);
      res.end(icon.bytes);
      return;
    }
    if (pathname === "/api/spot/dex") {
      group = "dex";
      const board = await dexBoard();
      telemetry.recordDexBoard(board.fetched, board.partial, board.listings.length);
      for (const row of board.listings) warm(row.address);
      return send(200, { ...board, listings: board.listings.map((row) => ({ ...row, ...peekMetadata(row.address) })) });
    }
    if (pathname === "/api/spot/markets") {
      group = "markets";
      const snapshot = await boardSnapshot();
      return send(200, snapshot);
    }
    if (pathname === "/api/spot/archive") {
      const current = new Set(latestBoard?.listings.map((t) => t.address));
      return send(200, { listings: marketIndex().archive(current, 1000) });
    }
    const [, action, token] = pathname.match(/^\/api\/spot\/(token|quote|history)\/(0x[0-9a-fA-F]{40})$/) ?? [];
    group = action === "quote" ? "quote" : "token";
    if (!token || !isAddress(token)) throw new MarketError(400, "invalid_token");
    const address = getAddress(token);
    if (action === "history") return send(200, await olderTrades(address, searchParams));
    if (action === "token") {
      marketIndex();
      const result = await detail(address);
      warm(address);
      return send(200, { ...result, listing: withMetadata(result.listing) });
    }
    const side = searchParams.get("side");
    if (side !== "buy" && side !== "sell") throw new MarketError(400, "invalid_side");
    return send(200, await estimate(address, side === "buy", searchParams.get("amount") ?? ""));
  } catch (e) {
    if (e instanceof MarketError) send(e.status, { error: e.message });
    else send(503, { error: "read_failed" });
  } finally {
    pending--;
    telemetry.setInflight("market", pending);
  }
}
