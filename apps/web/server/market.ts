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
  type Trade,
} from "../src/lib/spot.ts";

import { manager, helper, core, tools, wbnb, router, factory, abi } from "../src/lib/bsc.ts";
import { classicBuy, classicSell, pcsQuote } from "../src/lib/classicQuote.ts";
import { issueApi } from "./issue.ts";
import { createBoard, getIcon } from "./dex.ts";
const rpc = createPublicClient({
  chain: bsc,
  transport: fallback(
    [process.env.BSC_MARKET_RPC, "https://bsc-rpc.publicnode.com", "https://56.rpc.thirdweb.com"]
      .filter((url): url is string => Boolean(url))
      .map((url) => http(url, { timeout: 7000, retryCount: 0 })),
    { retryCount: 0 },
  ),
});
const classicEvents = parseAbi([
  "event TokenCreate(address creator,address token,uint256 requestId,string name,string symbol,uint256 totalSupply,uint256 launchTime,uint256 launchFee)",
  "event TokenPurchase(address token,address account,uint256 price,uint256 amount,uint256 cost,uint256 fee,uint256 offers,uint256 funds)",
  "event TokenSale(address token,address account,uint256 price,uint256 amount,uint256 cost,uint256 fee,uint256 offers,uint256 funds)",
]);
const openEvents = parseAbi([
  "event TokenCreated(uint256 requestId, uint256 indexed presetId, address indexed creator, address indexed token, string name, string symbol, uint256 maxSupply, uint256 saleAmount, uint256 raiseAmount, uint256 initialPrice, address quoteAsset, address vault, address curveModule, address tradeModule, address migrateModule, address customData, address tokenModule, string tokenMetaUri, uint256 flags, bytes encodedTags)",
  "event TradeExecuted(address indexed token, address indexed trader, uint256 indexed presetId, bool isBuy, address quoteAsset, address vault, uint256 requestedTokenAmount, uint256 tokenAmount, uint256 curveQuoteAmount, uint256 traderQuoteAmount, uint256 lastPrice, uint256 slippageLimit, uint256 protocolFee, uint256 taxFee, uint256 devFee, uint256 antiSniperFee, uint256 totalRaised, uint256 remainingForSale)",
]);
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
type Entry = { address: Address; source: Listing["source"]; block: number; created: boolean; ticks: Tick[] };
type Frame = Omit<Snapshot, "listings"> & { entries: Map<Address, Entry> };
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
  const { timestamp } = await rpc.getBlock({ blockNumber });
  return { to: Number(blockNumber), timestamp: Number(timestamp) };
}
const windowSize = 1500;
async function rangedLogs<T>(
  start: number,
  to: number,
  read: (fromBlock: bigint, toBlock: bigint) => Promise<T[]>,
) {
  const pages: Promise<T[]>[] = [];
  for (let i = start; i <= to; i += 1000) pages.push(read(BigInt(i), BigInt(Math.min(i + 999, to))));
  return (await Promise.all(pages)).flat();
}
async function loadFrame(previous?: Frame): Promise<Frame> {
  const { to, timestamp } = await head();
  if (previous && to <= previous.to) return previous;
  const from = to - windowSize + 1;
  const start = Math.max(from, (previous?.to ?? 0) + 1);
  const [classic, open] = await Promise.all([
    rangedLogs(start, to, (fromBlock, toBlock) =>
      rpc.getLogs({ address: manager, events: classicEvents, fromBlock, toBlock, strict: true }),
    ),
    rangedLogs(start, to, (fromBlock, toBlock) =>
      rpc.getLogs({ address: core, events: openEvents, fromBlock, toBlock, strict: true }),
    ),
  ]);
  const entries = new Map<Address, Entry>();
  for (const [key, item] of previous?.entries ?? []) {
    const ticks = item.ticks.filter((t) => t.block >= from);
    const created = item.created && item.block >= from;
    if (created || ticks.length)
      entries.set(key, { ...item, ticks, created, block: created ? item.block : ticks[0]!.block });
  }
  function entry(address: Address, source: Listing["source"], block: bigint) {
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
    if (l.eventName === "TokenCreated") e.created = true;
    else record(e, l, l.args.isBuy, l.args.curveQuoteAmount, l.args.tokenAmount);
  }
  return { from, to, timestamp, entries };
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
  const last = entry.ticks.at(-1);
  const listing: Listing = {
    address: entry.address,
    source: "OpenFour",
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
      expiry = Date.now() + 8000;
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
  const { from, to, timestamp, entries } = await frame();
  return cached(String(to), async (): Promise<Snapshot> => {
    const recent = [...entries.values()]
      .sort((a, b) => (b.ticks.at(-1)?.block ?? b.block) - (a.ticks.at(-1)?.block ?? a.block))
      .slice(0, 80);
    const [classic, open] = await Promise.all([
      readClassic(
        recent.filter((e) => e.source === "Classic"),
        BigInt(to),
      ),
      Promise.all(recent.filter((e) => e.source === "OpenFour").map((e) => readOpen(e, BigInt(to)))),
    ]);
    const listings = [...classic, ...open.flatMap((o) => (o ? [o.listing] : []))].sort(
      (a, b) => b.block - a.block,
    );
    return { from, to, timestamp, listings };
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

export async function detail(address: Address) {
  const f = await frame();
  const { from, to, timestamp } = f;
  return cached(to + address, async (): Promise<Detail> => {
    const result = await resolve(address, f);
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
    } else {
      market.ticks = f.entries.get(address)?.ticks ?? [];
    }
    const trades = history(market);
    // Some BSC endpoints omit blockTimestamp from eth_getLogs.
    const missing = [...new Set(trades.filter((t) => !t.time).map((t) => t.block))];
    for (let i = 0; i < missing.length; i += 6) {
      await Promise.all(
        missing.slice(i, i + 6).map(async (n) => {
          const block = await rpc.getBlock({ blockNumber: BigInt(n) });
          for (const t of trades) if (t.block === n) t.time = Number(block.timestamp);
        }),
      );
    }
    return { ...result, from, to, timestamp, history: trades.reverse() };
  });
}

export async function estimate(address: Address, buy: boolean, input: string): Promise<Estimate> {
  if (!validAmount(input)) throw new MarketError(400, "invalid_amount");
  const amount = parseEther(input);
  const { to, timestamp } = await head();
  const blockNumber = BigInt(to);
  const { venue, listing } = await resolve(address, { from: to, to, timestamp, entries: new Map() });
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
let pending = 0;
export async function marketApi(req: IncomingMessage, res: ServerResponse, next: () => void) {
  if (!req.url?.startsWith("/api/spot/")) return next();
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  function send(code: number, value: unknown) {
    res.statusCode = code;
    res.end(JSON.stringify(value));
  }
  if (req.url.startsWith("/api/spot/issue")) return issueApi(req, res, req.url);
  if (req.method !== "GET") return send(405, { error: "method" });
  if (pending >= 24) return send(429, { error: "busy" });
  pending++;
  try {
    const { pathname, searchParams } = new URL(req.url, "http://localhost");
    const key = pathname.match(/^\/api\/spot\/icon\/([a-zA-Z0-9_-]{8,100})$/)?.[1];
    if (key) {
      const icon = await getIcon(key, searchParams.get("sig"));
      if (!icon) return send(404, { error: "no_icon" });
      res.setHeader("Content-Type", icon.type);
      res.setHeader("Cache-Control", "public,max-age=86400");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.end(icon.bytes);
      return;
    }
    if (pathname === "/api/spot/dex") return send(200, await dexBoard());
    if (pathname === "/api/spot/markets") return send(200, await feed());
    const [, action, token] = pathname.match(/^\/api\/spot\/(token|quote)\/(0x[0-9a-fA-F]{40})$/) ?? [];
    if (!token || !isAddress(token)) throw new MarketError(400, "invalid_token");
    const address = getAddress(token);
    if (action === "token") return send(200, await detail(address));
    const side = searchParams.get("side");
    if (side !== "buy" && side !== "sell") throw new MarketError(400, "invalid_side");
    return send(200, await estimate(address, side === "buy", searchParams.get("amount") ?? ""));
  } catch (e) {
    if (e instanceof MarketError) send(e.status, { error: e.message });
    else send(503, { error: "read_failed" });
  } finally {
    pending--;
  }
}
