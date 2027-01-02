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
  type PublicClient,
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

import { manager, helper, core, tools, wbnb, factory, abi, classicEvents, openEvents } from "../src/lib/bsc.ts";
import { classicBuy, classicSell, pcsQuote } from "../src/lib/classicQuote.ts";
import { creatorPreset, creatorTags } from "../src/lib/openIssue.ts";
import { issueApi } from "./issue.ts";
import { getIcon } from "./icons.ts";
import { registeredLaunches, type PublicLaunch } from "./launches.ts";
import { applyRateHeaders, clientKey, SlidingWindowLimiter } from "./rateLimit.ts";
import { telemetry, type RouteGroup } from "./telemetry.ts";
import { SingleFlightCache } from "./cache.ts";
import { metadata, peekMetadata } from "./metadata.ts";
import { createMarketIndex, type MarketIndex } from "./marketIndex.ts";
import type { TradePage } from "../src/lib/spot.ts";

let index: MarketIndex | undefined;
function marketIndex() {
  return index ??= createMarketIndex(process.env.CAT_MARKET_DB || ":memory:");
}
const failures = { head: 0, classicLogs: 0, openLogs: 0, pairLogs: 0, classicReads: 0, openReads: 0, pairReads: 0, index: 0, history: 0 };
const blockTimes = new SingleFlightCache<number>({ maxEntries: 4096, ttlMs: 3600000 });

const archiveUrl = "https://56.rpc.thirdweb.com";
const currentUrl = "https://bsc-rpc.publicnode.com";
const rpcUrls = [process.env.BSC_MARKET_RPC, currentUrl, archiveUrl].filter(
  (url): url is string => Boolean(url),
);
telemetry.setRpcUrls(rpcUrls);
export const rpc: PublicClient = createPublicClient({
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
  pair?: Address;
  launchTx?: Hash;
};
type Frame = Pick<Snapshot, "from" | "to" | "timestamp"> & {
  hash?: string;
  parent?: { block: number; hash: string };
};
const unit = 10n ** 18n;
const priceOf = (cost: bigint | number, amount: bigint | number) => formatEther((BigInt(cost) * unit) / BigInt(amount));
function record(
  entry: Entry,
  log: { transactionHash: Hash; logIndex: number; blockNumber: bigint; blockTimestamp?: bigint | null },
  buy: boolean,
  cost: bigint,
  amount: bigint,
) {
  cost = BigInt(cost);
  amount = BigInt(amount);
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
async function head(minimum = 0) {
  if ((await rpc.getChainId()) !== 56) throw new Error("chain");
  const tip = await rpc.getBlockNumber({ cacheTime: 0 });
  // A confirmed launch may still be inside the three-block observation lag.
  if (tip < BigInt(minimum)) throw new MarketError(503, "head_behind_registry");
  const blockNumber = tip - 3n < BigInt(minimum) ? BigInt(minimum) : tip - 3n;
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
async function loadFrame(previous: Frame | undefined, minimum: number): Promise<Frame> {
  const { to, timestamp, hash } = await head(minimum).catch((error) => { failures.head++; throw error; });
  if (previous && to === previous.to && hash === previous.hash) return previous;
  let checkpoint: ReturnType<MarketIndex["checkpoint"]>;
  try { checkpoint = index?.checkpoint(); }
  catch { failures.index++; }
  let parent: Frame["parent"];
  if (checkpoint && checkpoint.block <= to) {
    const block = await rpc.getBlock({ blockNumber: BigInt(checkpoint.block) }).catch(() => undefined);
    if (block) parent = { block: checkpoint.block, hash: block.hash };
    else failures.index++;
    if (parent && parent.hash !== checkpoint.hash) {
      blockTimes.clear();
      backfills.clear();
      latestBoard = undefined;
      boardRead = undefined;
      details.clear();
      launchChecks.clear();
    }
  }
  const from = Math.max(0, to - windowSize + 1);
  return { from, to, timestamp, hash, parent };
}

function label(s: string) {
  return s
    .replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, "")
    .trim()
    .slice(0, 80);
}
async function readClassic(entries: Entry[], blockNumber: bigint): Promise<Listing[]> {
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
    price: null,
    ...stats(entry),
  };
  return { listing, paused: data[18] || (phase !== 1 && phase !== 3) };
}

let last: Frame | undefined;
let refreshing: Promise<Frame> | undefined;
let expiry = 0;
async function frame(minimum = 0) {
  if (last && last.to >= minimum && Date.now() < expiry) return last;
  refreshing ??= loadFrame(last, minimum)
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
const details = new SingleFlightCache<Detail>({ maxEntries: 100, ttlMs: 5000 });
type Board = { frame: Frame; snapshot: Snapshot; launches: PublicLaunch[]; entries: Map<Address, Entry> };
let latestBoard: Board | undefined;
let boardRead: { frame: Frame; launches: PublicLaunch[]; promise: Promise<Snapshot> } | undefined;

function sameLaunches(a: PublicLaunch[], b: PublicLaunch[]) {
  return a.length === b.length && a.every((l, i) => {
    const r = b[i]!;
    return l.address === r.address && l.tx === r.tx && l.source === r.source && l.block === r.block &&
      l.creator === r.creator && l.launchedAt === r.launchedAt && l.image === r.image && l.description === r.description &&
      l.website === r.website && l.twitter === r.twitter && l.telegram === r.telegram && l.debox === r.debox;
  });
}

function withLaunch(row: Listing, launch: PublicLaunch, created: boolean): Listing {
  const { tx, block, creator, launchedAt, image, description, website, twitter, telegram, debox } = launch;
  return { ...row, launchTx: tx, block, created, creator, launchedAt, image, description, website, twitter, telegram, debox };
}

// Bound concurrent RPC work without limiting which registered launches get checked.
async function batches<T>(items: T[], size: number, read: (batch: T[]) => Promise<void>) {
  for (let i = 0; i < items.length; i += size) await read(items.slice(i, i + size));
}

async function loadBoard(f: Frame, launches: PublicLaunch[]): Promise<Snapshot> {
  const { from, to, timestamp } = f;
  const blockNumber = BigInt(to);
  const registry = new Map(launches.map((launch) => [getAddress(launch.address), launch]));
  const classic: Entry[] = [], open: Entry[] = [];
  for (const [address, { source, block, tx }] of registry) {
    (source === "Classic" ? classic : open).push({ address, source, block, created: block >= from, ticks: [], launchTx: tx });
  }
  const verified = new Map<Address, Listing>();
  await Promise.all([
    batches(classic, 64, async (batch) => {
      const rows = await readClassic(batch, blockNumber).catch(() => []);
      failures.classicReads += batch.length - rows.length;
      for (const row of rows) verified.set(row.address, row);
    }),
    batches(open, 4, async (batch) => {
      await Promise.all(batch.map(async (e) => {
        const row = (await readOpen(e, blockNumber).catch(() => undefined))?.listing;
        if (!row || row.block !== e.block || row.creator !== getAddress(registry.get(e.address)!.creator)) {
          failures.openReads++;
          return;
        }
        verified.set(e.address, row);
      }));
    }),
  ]);
  const pairs = new Map<Address, Address>();
  await batches([...verified.values()].filter((row) => row.graduated), 6, async (batch) => {
    await Promise.all(batch.map(async (row) => {
      const pair = await readPair(row, blockNumber).catch(() => undefined);
      if (pair) pairs.set(row.address, pair);
      else { failures.pairReads++; verified.delete(row.address); }
    }));
  });

  const entries = new Map<Address, Entry>();
  const previous = latestBoard;
  const prior = previous && (previous.frame === f || (f.parent && previous.frame.hash === f.parent.hash &&
    previous.frame.to === f.parent.block)) ? previous : undefined;
  const curves: Entry[] = [], pools: Entry[] = [], openCurves: Entry[] = [];
  const starts = new Map<Address, number>();
  for (const group of [classic, open]) for (const e of group) {
    if (!verified.has(e.address)) continue;
    e.pair = pairs.get(e.address);
    const old = prior?.entries.get(e.address);
    let start = Math.max(from, e.block);
    if (prior && old && old.launchTx === e.launchTx && old.source === e.source && old.block === e.block && old.pair === e.pair) {
      e.ticks = old.ticks.filter((t) => t.block >= from);
      start = Math.max(start, prior.snapshot.to + 1);
    }
    entries.set(e.address, e);
    starts.set(e.address, start);
    if (start <= to) (e.pair ? pools : e.source === "Classic" ? curves : openCurves).push(e);
  }
  async function scan(group: Entry[], kind: "classicLogs" | "openLogs" | "pairLogs") {
    if (!group.length) return;
    try {
      await scanTrades(group, starts, to);
    } catch {
      failures[kind]++;
      // A missing range is unknown activity. Never count it as an idle market.
      for (const e of group) entries.delete(e.address);
    }
  }
  await Promise.all([
    scan(curves, "classicLogs"),
    batches(openCurves, 64, (batch) => scan(batch, "openLogs")),
    batches(pools, 64, (batch) => scan(batch, "pairLogs")),
  ]);
  let partial = entries.size !== registry.size;
  if (partial && !entries.size) throw new MarketError(503, "markets_incomplete");
  const listings: Listing[] = [];
  const trades = new Map<Address, Trade[]>();
  const tape: NonNullable<Snapshot["tape"]> = [];
  for (const [address, e] of entries) {
    const row = withLaunch(verified.get(address)!, registry.get(address)!, e.created);
    applyActivity(row, e);
    listings.push(row);
    const ticks = history(e);
    trades.set(address, ticks);
    for (let i = Math.max(0, ticks.length - 40); i < ticks.length; i++) tape.push({ ...ticks[i]!, address });
  }
  listings.sort((a, b) => b.block - a.block);
  tape.sort((a, b) => b.block - a.block || b.index - a.index);
  if (tape.length > 40) tape.length = 40;
  try { await timestamps(tape); }
  catch { failures.history++; partial = true; }
  const snapshot = { from, to, timestamp, listings, tape: partial ? tape.filter((t) => t.time) : tape, partial };
  if (last === f && boardRead?.launches === launches) {
    latestBoard = { frame: f, snapshot, launches, entries };
    try { index?.record(snapshot, trades, f.parent, f.hash, pairs); }
    catch { failures.index++; }
  }
  return snapshot;
}

export async function feed(): Promise<Snapshot> {
  const launches = registeredLaunches();
  const minimum = launches.reduce((block, launch) => Math.max(block, launch.block), 0);
  const f = await frame(minimum);
  if (f.to < minimum) throw new MarketError(503, "head_behind_registry");
  if (boardRead?.frame === f && sameLaunches(boardRead.launches, launches)) return boardRead.promise;
  const promise = loadBoard(f, launches).catch((error) => {
    if (boardRead?.launches === launches) boardRead = undefined;
    throw error;
  });
  boardRead = { frame: f, launches, promise };
  return promise;
}

async function resolve(address: Address, blockNumber: bigint) {
  const entry: Entry = { address, block: 0, source: "Classic", created: false, ticks: [] };
  const [classic] = await readClassic([entry], blockNumber);
  const open = classic ? undefined : await readOpen(entry, blockNumber);
  const listing = classic ?? open?.listing;
  if (!listing) throw new MarketError(404, "unsupported");
  if (open?.paused) return { listing, venue: "Unavailable" as const };
  if (!listing.graduated) return { listing, venue: listing.source };
  const pair = await readPair(listing, blockNumber);
  if (pair) return { listing, venue: "PCS V2" as const, pair };
  return { listing, venue: "Unavailable" as const };
}

async function readPair(listing: Listing, blockNumber: bigint) {
  const { address } = listing;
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
      return pair;
    }
  }
}

function matchesCreatorPreset(args: { presetId: bigint; encodedTags: string }) {
  return args.presetId === BigInt(creatorPreset) && args.encodedTags === creatorTags;
}

async function verifyCreatorPreset(listing: Listing) {
  if (listing.presetId !== String(creatorPreset)) return false;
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

// Classic token addresses are not indexed, so filter each decoded log before recording it.
// OpenFour and PCS can also be restricted by indexed token or pair at the RPC boundary.
async function scanTrades(group: Entry[], starts: Map<Address, number>, to: number) {
  const first = group[0]!;
  const from = group.reduce((start, e) => Math.min(start, starts.get(e.address)!), to + 1);
  const targets = new Map(group.map((e) => [e.pair ?? e.address, e]));
  const addresses = first.pair || first.source === "OpenFour" ? [...targets.keys()] : [];
  if (first.pair) {
    const swaps = await rangedLogs(from, to, (fromBlock, toBlock) =>
      rpc.getLogs({ address: group.length === 1 ? first.pair : addresses, events: swapEvents, fromBlock, toBlock, strict: true }),
    );
    for (const l of swaps) {
      const e = targets.get(getAddress(l.address));
      if (!e || l.removed || Number(l.blockNumber) < starts.get(e.address)!) continue;
      const { amount0In, amount0Out, amount1In, amount1Out } = l.args;
      const token0 = BigInt(e.address) < BigInt(wbnb);
      const base = token0 ? amount0Out - amount0In : amount1Out - amount1In;
      const quote = token0 ? amount1In - amount1Out : amount0In - amount0Out;
      record(e, l, base > 0n, base > 0n ? quote : -quote, base > 0n ? base : -base);
    }
  } else if (first.source === "Classic") {
    const events = first.launchTx ? [classicEvents[1], classicEvents[2]] as const : classicEvents;
    const logs = await rangedLogs(from, to, (fromBlock, toBlock) =>
      rpc.getLogs({ address: manager, events, fromBlock, toBlock, strict: true }),
    );
    for (const l of logs) {
      const e = targets.get(l.args.token);
      if (!e || l.removed || Number(l.blockNumber) < starts.get(e.address)!) continue;
      if (l.eventName === "TokenCreate") {
        if (!e.launchTx) { e.created = true; e.block = Number(l.blockNumber); }
      } else record(e, l, l.eventName === "TokenPurchase", l.args.cost, l.args.amount);
    }
  } else {
    const logs = await rangedLogs(from, to, (fromBlock, toBlock) =>
      rpc.getLogs({ address: core, event: openEvents[1], args: { token: addresses }, fromBlock, toBlock, strict: true }),
    );
    for (const l of logs) {
      const e = targets.get(l.args.token);
      if (!e || l.removed || l.args.quoteAsset !== wbnb || typeof l.args.isBuy !== "boolean" ||
          typeof l.args.curveQuoteAmount !== "bigint" || typeof l.args.tokenAmount !== "bigint" ||
          Number(l.blockNumber) < starts.get(e.address)!) continue;
      record(e, l, l.args.isBuy, l.args.curveQuoteAmount, l.args.tokenAmount);
    }
  }
}

function applyActivity(listing: Listing, e: Entry) {
  const lastTick = e.ticks.at(-1);
  if (listing.source === "OpenFour" && !listing.graduated && lastTick) listing.price = priceOf(lastTick.cost, lastTick.amount);
  if (e.created) { listing.created = true; listing.block = e.block; }
  Object.assign(listing, stats(e));
}

async function readTrades(address: Address, result: { listing: Listing; pair?: Address }, f: Frame) {
  const { listing, pair } = result;
  const { source, block } = listing;
  const known = latestBoard?.frame === f ? latestBoard.entries.get(address) : undefined;
  if (known && known.source === source && known.pair === pair) {
    applyActivity(listing, known);
    return history(known);
  }
  const e: Entry = { address, source, block, pair, created: block > 0 && block >= f.from, ticks: [] };
  await scanTrades([e], new Map([[address, Math.max(f.from, block)]]), f.to);
  applyActivity(listing, e);
  return history(e);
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

async function loadDetail(address: Address, f: Frame): Promise<Detail> {
  const { from, to, timestamp } = f;
  const result = await resolve(address, BigInt(to));
  const trades = await readTrades(address, result, f);
  await timestamps(trades);
  if (index && f === last) {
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
    : await verifyCreatorPreset(result.listing).catch(() => null);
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
  const floor = Math.max(1, latest.to - 192000, latest.listing.block);
  if (before > latest.from) throw new MarketError(400, "invalid_cursor");
  if (before <= floor) return { history: [], before, hasOlder: false, gap: false };
  return backfills.getOrLoad(`${address}:${pair}:${before}`, async () => {
    const start = Math.max(floor, store.coveredFrom(address, pair, before));
    let canContinue = start > floor;
    if (start === before) {
      const from = Math.max(floor, before - backfillSize);
      const listing = { ...latest.listing, created: false };
      const range = { from, to: before - 1, timestamp: 0 };
      const trades = await readTrades(address, { listing, pair }, range);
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

export async function boardSnapshot(): Promise<Snapshot> {
  marketIndex();
  let snapshot: Snapshot;
  try {
    snapshot = await feed();
  } catch (error) {
    const prior = latestBoard;
    if (!prior || Date.now() / 1000 - prior.snapshot.timestamp > 300 ||
        !sameLaunches(prior.launches, registeredLaunches())) throw error;
    snapshot = { ...prior.snapshot, stale: true };
  }
  telemetry.recordMarkets(snapshot.timestamp, snapshot.listings.length, snapshot.partial || snapshot.stale);
  return snapshot;
}

export async function detail(address: Address) {
  address = getAddress(address);
  const f = await frame();
  let result: Detail;
  try {
    result = await details.getOrLoad(`${f.to}:${address}`, () => loadDetail(address, f));
  } catch (err) {
    // Newly launched tokens confirm before the rolling head - 3 board catches up.
    if (!(err instanceof MarketError) || err.status !== 404) throw err;
    const tip = await latestBlock();
    if (tip.to <= f.to) throw err;
    const tipFrame: Frame = { from: f.to + 1, to: tip.to, timestamp: tip.timestamp };
    result = await details.getOrLoad(`tip:${tip.to}:${address}`, () => loadDetail(address, tipFrame));
  }
  const row = result.listing;
  let launches: PublicLaunch[];
  try { launches = registeredLaunches(); }
  catch { return result; } // Registration metadata is optional for direct chain reads.
  const launch = launches.find((l) => getAddress(l.address) === address && l.source === row.source &&
    l.block <= result.to && (!row.block || l.block === row.block) && (!row.creator || getAddress(l.creator) === row.creator));
  if (!launch) return result;
  const listing = withLaunch(row, launch, launch.block >= result.from);
  return { ...result, listing, hasOlder: !listing.created && result.from > 0 };
}

export async function estimate(address: Address, buy: boolean, input: string): Promise<Estimate> {
  if (!validAmount(input)) throw new MarketError(400, "invalid_amount");
  const amount = parseEther(input);
  let { to, timestamp } = await head();
  let resolved: Awaited<ReturnType<typeof resolve>>;
  try {
    resolved = await resolve(address, BigInt(to));
  } catch (err) {
    if (!(err instanceof MarketError) || err.status !== 404) throw err;
    const tip = await latestBlock();
    if (tip.to <= to) throw err;
    to = tip.to;
    timestamp = tip.timestamp;
    resolved = await resolve(address, BigInt(to));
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
    if (pathname === "/api/spot/markets") {
      group = "markets";
      const snapshot = await boardSnapshot();
      return send(200, snapshot);
    }
    if (pathname === "/api/spot/archive") {
      const launches = registeredLaunches();
      const current = new Set(latestBoard?.snapshot.listings.map((t) => t.address));
      const rows = marketIndex().archive(launches, current);
      const byAddress = new Map(launches.map((l) => [l.address.toLowerCase(), l]));
      return send(200, { listings: rows.map((row) => withLaunch(row, byAddress.get(row.address.toLowerCase())!, false)) });
    }
    const [, action, token] = pathname.match(/^\/api\/spot\/(token|quote|history)\/(0x[0-9a-fA-F]{40})$/) ?? [];
    if (!action && !/^\/api\/spot\/(token|quote|history)\//.test(pathname)) return send(404, { error: "not_found" });
    group = action === "quote" ? "quote" : "token";
    if (!token || !isAddress(token)) throw new MarketError(400, "invalid_token");
    const address = getAddress(token);
    if (action === "history") return send(200, await olderTrades(address, searchParams));
    if (action === "token") {
      marketIndex();
      const result = await detail(address);
      if (result.listing.launchTx) return send(200, result);
      void metadata(address).catch(() => undefined);
      return send(200, { ...result, listing: { ...peekMetadata(address), ...result.listing } });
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
