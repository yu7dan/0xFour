import type {
  Contract,
  DeferredTopicFilter,
  JsonRpcProvider,
  Block,
} from "ethers";
import { Log, EventLog } from "ethers";

export const TOKEN_CREATED =
  "event TokenCreated(uint256 requestId, uint256 indexed presetId, address indexed creator, address indexed token, string name, string symbol, uint256 maxSupply, uint256 saleAmount, uint256 raiseAmount, uint256 initialPrice, address quoteAsset, address vault, address curveModule, address tradeModule, address migrateModule, address customData, address tokenModule, string tokenMetaUri, uint256 flags, bytes encodedTags)";

type Head = Pick<Block, "number" | "hash" | "parentHash">;
type Row = { blockNumber: number; index: number; blockHash: string };
type Page<T> = (start: number, end: number) => Promise<T[]>;
type Fill<T> = (block: number) => Promise<T[]>;
type Snapshot<T> = { head: Head; rows: T[]; missing: number[] };

// A history node can drop logs for individual old blocks and answer
// "pruned history unavailable" for any range that includes them.
export function isPrunedHistory(error: any): boolean {
  const code =
    error?.info?.error?.code ?? error?.error?.code ?? error?.code;
  if (Number(code) === 4444) return true;
  return /pruned history unavailable/i.test(String(error?.message ?? ""));
}

// A second endpoint that can still serve one block's logs (block + receipts)
// when the history node pruned them. It is only ever a source of logs for a
// block whose hash, transaction list and receipts are verified against the
// history node's own canonical block; state and head checks stay with the
// history node.
export interface ReceiptBackfill {
  provider: JsonRpcProvider;
  // Maximum blocks one snapshot may fill. Bounds the work when a node prunes
  // many blocks, instead of splitting and requesting without end.
  maxBlocks?: number;
}

type RawLog = {
  address: string;
  topics: string[];
  data: string;
  transactionHash: string;
  index: number;
  transactionIndex: number;
};

const chains = new WeakMap<object, Promise<bigint>>();
function chainOf(provider: JsonRpcProvider): Promise<bigint> {
  let chain = chains.get(provider);
  if (!chain) {
    chain = provider.send("eth_chainId", []).then((value) => BigInt(value));
    chains.set(provider, chain);
    chain.catch(() => chains.delete(provider));
  }
  return chain;
}

// Verified raw logs per block hash. Failures are remembered briefly so a
// broken or rate-limited source is not retried on every request.
const receiptCache = new Map<string, Promise<RawLog[]>>();
const receiptFailedAt = new Map<string, number>();
const RECEIPT_RETRY_MS = 30_000;

async function verifiedBlockLogs(
  main: JsonRpcProvider,
  source: JsonRpcProvider,
  block: number,
  expectedHash: string,
): Promise<RawLog[]> {
  const key = `${block}:${expectedHash.toLowerCase()}`;
  const failed = receiptFailedAt.get(key);
  if (failed !== undefined && Date.now() - failed < RECEIPT_RETRY_MS)
    throw Error("Backfill recently failed");
  let pending = receiptCache.get(key);
  if (!pending) {
    pending = (async () => {
      const [mainChain, sourceChain] = await Promise.all([
        chainOf(main),
        chainOf(source),
      ]);
      if (mainChain !== sourceChain) throw Error("Backfill chain mismatch");
      const [mainBlock, backfillBlock] = await Promise.all([
        main.getBlock(block),
        source.getBlock(block),
      ]);
      if (!mainBlock?.hash || mainBlock.hash.toLowerCase() !== expectedHash.toLowerCase())
        throw Error("History block changed");
      if (!backfillBlock?.hash || backfillBlock.hash.toLowerCase() !== expectedHash.toLowerCase())
        throw Error("Backfill block mismatch");
      const transactions = mainBlock.transactions.map((t) => t.toLowerCase());
      const backfillTransactions = backfillBlock.transactions.map((t) =>
        t.toLowerCase(),
      );
      const sorted = (list: string[]) => [...list].sort().join(",");
      if (
        transactions.length !== backfillTransactions.length ||
        sorted(transactions) !== sorted(backfillTransactions)
      )
        throw Error("Backfill transaction list mismatch");
      const receipts = await source.send("eth_getBlockReceipts", [
        "0x" + block.toString(16),
      ]);
      if (!Array.isArray(receipts) || receipts.length !== transactions.length)
        throw Error("Backfill receipts unavailable");
      const seenTx = new Set<string>();
      const seenIndex = new Set<number>();
      const logs: RawLog[] = [];
      for (const receipt of receipts as any[]) {
        const tx = String(receipt?.transactionHash ?? "").toLowerCase();
        if (!transactions.includes(tx) || seenTx.has(tx))
          throw Error("Backfill receipt does not belong to this block");
        seenTx.add(tx);
        if (
          receipt.blockHash &&
          String(receipt.blockHash).toLowerCase() !== expectedHash.toLowerCase()
        )
          throw Error("Backfill receipt block mismatch");
        if (
          receipt.blockNumber !== undefined &&
          Number(BigInt(receipt.blockNumber)) !== block
        )
          throw Error("Backfill receipt number mismatch");
        if (!Array.isArray(receipt.logs))
          throw Error("Backfill receipt logs missing");
        if (Number(BigInt(receipt.status ?? "0x1")) === 0) {
          if (receipt.logs.length)
            throw Error("Reverted receipt with logs");
          continue;
        }
        for (const log of receipt.logs as any[]) {
          if (String(log?.transactionHash ?? "").toLowerCase() !== tx)
            throw Error("Backfill log ownership mismatch");
          if (
            log.blockHash &&
            String(log.blockHash).toLowerCase() !== expectedHash.toLowerCase()
          )
            throw Error("Backfill log block mismatch");
          if (
            log.blockNumber !== undefined &&
            Number(BigInt(log.blockNumber)) !== block
          )
            throw Error("Backfill log number mismatch");
          if (!Array.isArray(log.topics) || typeof log.data !== "string")
            throw Error("Backfill log malformed");
          const index = Number(BigInt(log.logIndex ?? "0x0"));
          if (!Number.isSafeInteger(index) || index < 0 || seenIndex.has(index))
            throw Error("Backfill log index");
          seenIndex.add(index);
          logs.push({
            address: String(log.address).toLowerCase(),
            topics: log.topics.map((t: string) => String(t).toLowerCase()),
            data: log.data,
            transactionHash: tx,
            index,
            transactionIndex: Number(BigInt(log.transactionIndex ?? "0x0")),
          });
        }
      }
      return logs;
    })();
    receiptCache.set(key, pending);
    if (receiptCache.size > 64)
      receiptCache.delete(receiptCache.keys().next().value!);
    pending.catch(() => {
      if (receiptCache.get(key) === pending) receiptCache.delete(key);
      receiptFailedAt.set(key, Date.now());
      if (receiptFailedAt.size > 64)
        receiptFailedAt.delete(receiptFailedAt.keys().next().value!);
    });
  }
  return pending;
}

export class History<T extends Row> {
  private streams = new Map<string, Snapshot<T>>();
  private pending = new Map<string, Promise<T[]>>();
  private tails = new Map<string, Promise<T[]>>();
  private gaps = new Map<string, number[]>();
  constructor(
    private span = 1000,
    private capacity = 256,
    private parallel = 1,
  ) {
    if (!Number.isSafeInteger(parallel) || parallel < 1 || parallel > 4)
      throw Error("Invalid history parallelism");
    if (!Number.isSafeInteger(span) || span < 1 || span > 10000)
      throw Error("Invalid LOG_BLOCK_SPAN");
  }

  // Blocks whose logs this node could not serve, as of the last scan.
  missing(key: string): number[] {
    return (this.gaps.get(key) ?? []).slice();
  }

  async read(
    key: string,
    from: number,
    head: Head,
    hashAt: (height: number) => Promise<string>,
    page: Page<T>,
    fill?: Fill<T>,
    onPruned?: (block: number) => void,
  ): Promise<T[]> {
    if (
      !head.hash ||
      !Number.isSafeInteger(from) ||
      from < 0 ||
      from > head.number
    )
      throw Error("Invalid history range");
    const stream = JSON.stringify([key, from]);
    const id = stream + head.hash;
    let task = this.pending.get(id);
    if (!task) {
      // A newer head arriving during backfill should extend the completed
      // scan, not start another scan from deployment. Recheck ancestry below.
      const prior = this.tails.get(stream);
      const scan = () =>
        this.scan(stream, from, head, hashAt, page, fill, onPruned);
      task = (prior ? prior.then(scan, scan) : scan()).finally(() => {
        this.pending.delete(id);
        if (this.tails.get(stream) === task) this.tails.delete(stream);
      });
      this.tails.set(stream, task);
      this.pending.set(id, task);
    }
    // Response formatters may reverse the array in place.
    const rows = await task;
    // Publish gaps under the caller's key as well as the internal stream id.
    this.gaps.set(key, this.gaps.get(stream) ?? []);
    return rows.slice();
  }

  // Read one page; if the node reports pruned history, split the range until
  // only the unreadable blocks remain. Those blocks are recorded in `missing`
  // so callers can disclose the gap; every other page failure still throws.
  private async collect(
    page: Page<T>,
    first: number,
    end: number,
    missing: number[],
    fill?: Fill<T>,
    onPruned?: (block: number) => void,
  ): Promise<T[]> {
    try {
      return await page(first, end);
    } catch (error) {
      if (!isPrunedHistory(error)) throw error;
      if (first === end) {
        // One block the history node cannot serve. A verified backfill may
        // still answer it; anything it cannot prove stays a disclosed gap.
        onPruned?.(first);
        if (fill) {
          try {
            return await fill(first);
          } catch {
            // fall through to the gap
          }
        }
        missing.push(first);
        return [];
      }
      const mid = Math.floor((first + end) / 2);
      const left = await this.collect(page, first, mid, missing, fill, onPruned);
      const right = await this.collect(
        page,
        mid + 1,
        end,
        missing,
        fill,
        onPruned,
      );
      return left.concat(right);
    }
  }

  private async scan(
    key: string,
    from: number,
    head: Head,
    hashAt: (height: number) => Promise<string>,
    page: Page<T>,
    fill?: Fill<T>,
    onPruned?: (block: number) => void,
  ) {
    const previous = this.streams.get(key);
    if (previous?.head.hash === head.hash) return previous!.rows;
    let start = from;
    let rows: T[] = [];
    let missing: number[] = [];
    if (previous && previous.head.number < head.number) {
      const old = previous.head;
      const ancestor =
        old.number + 1 === head.number
          ? head.parentHash
          : await hashAt(old.number);
      if (old.hash === ancestor) {
        rows = previous.rows.slice();
        start = old.number + 1;
        // Retry earlier gaps: a node may restore logs, and a recovered block
        // must join the snapshot instead of staying hidden forever.
        for (const block of previous.missing) {
          let batch: T[] | null = null;
          try {
            batch = await page(block, block);
          } catch (error) {
            if (!isPrunedHistory(error)) throw error;
            onPruned?.(block);
            if (fill) {
              try {
                batch = await fill(block);
              } catch {
                batch = null;
              }
            }
          }
          if (batch) rows.push(...batch);
          else missing.push(block);
        }
      }
    }
    while (start <= head.number) {
      const pages = [];
      for (let i = 0; i < this.parallel && start <= head.number; i++) {
        const first = start;
        const end = Math.min(first + this.span - 1, head.number);
        pages.push({ first, end });
        start = end + 1;
      }
      // Drain the whole window on failure before allowing a queued retry.
      const results = await Promise.allSettled(
        pages.map((p) =>
          Promise.resolve().then(() =>
            this.collect(page, p.first, p.end, missing, fill, onPruned),
          ),
        ),
      );
      for (const [i, result] of results.entries()) {
        if (result.status === "rejected") throw result.reason;
        const { first, end } = pages[i];
        const batch = result.value;
        batch.sort((a, b) => a.blockNumber - b.blockNumber || a.index - b.index);
        for (const row of batch) {
          if (
            !Number.isSafeInteger(row.blockNumber) ||
            row.blockNumber < first || row.blockNumber > end ||
            !Number.isSafeInteger(row.index) || row.index < 0 || !row.blockHash
          )
            throw Error("Unexpected event range");
          const last = rows.at(-1);
          if (last?.blockNumber === row.blockNumber) {
            if (last.blockHash !== row.blockHash)
              throw Error("Inconsistent block");
            if (last.index === row.index) continue;
          }
          rows.push(row);
        }
      }
    }
    // Publish only complete scans. A failed page must never advance the cursor.
    if ((await hashAt(head.number)) !== head.hash)
      throw Error("Chain changed during scan");
    rows.sort(
      (a, b) => a.blockNumber - b.blockNumber || a.index - b.index,
    );
    missing = [...new Set(missing)].sort((a, b) => a - b);
    if (this.streams.get(key) === previous) {
      this.streams.delete(key);
      this.streams.set(key, { head, rows, missing });
      if (this.streams.size > this.capacity)
        this.streams.delete(this.streams.keys().next().value!);
    }
    this.gaps.set(key, missing);
    return rows;
  }
}

type ChainEvent = Awaited<ReturnType<Contract["queryFilter"]>>[number];
// A cursor must never be shared across history nodes, even when the two
// report the same head. Each node verifies its own pages and block hashes.
function streams(wide = false) {
  // A long testnet chain is hundreds of thousands of blocks from its
  // deployment. Wide pages (10k blocks, a few in flight) keep the first
  // scan of a stream within the market request budget; a local fork keeps
  // the smaller pages.
  const span = Number(process.env.LOG_BLOCK_SPAN ?? (wide ? 10000 : 1000));
  const parallel = wide && !process.env.LOG_BLOCK_SPAN ? 4 : 1;
  return {
    history: new History<ChainEvent>(span, 256, parallel),
    launches: new History<ChainEvent>(
      Number(process.env.LOG_BLOCK_SPAN ?? 10000),
      4,
      wide ? 4 : 3,
    ),
  };
}
const byProvider = new WeakMap<JsonRpcProvider, ReturnType<typeof streams>>();
const prunedBlocks = new WeakMap<object, Map<number, number>>();
// A block the node refused is skipped for a while, then tried again so a
// healed node is noticed instead of being backfilled forever.
const PRUNED_SKIP_MS = 10 * 60_000;

export function snapshot(
  provider: JsonRpcProvider,
  head: Block,
  backfill?: ReceiptBackfill,
) {
  if (!head.hash) throw Error("Missing block hash");
  let stores = byProvider.get(provider);
  if (!stores) {
    // public BSC testnet chains are long; large page spans there.
    const wide = Number((provider as any)._network?.chainId ?? 0) === 97;
    stores = streams(wide);
    byProvider.set(provider, stores);
  }
  const { history, launches } = stores;
  const ancestors = new Map<number, Promise<string>>();
  // Blocks this provider reported as pruned (pruning rarely heals), kept per
  // provider so later streams on the same node skip the binary search.
  let pruned = prunedBlocks.get(provider);
  if (!pruned) {
    pruned = new Map<number, number>();
    prunedBlocks.set(provider, pruned);
  }
  const missingByKey = new Map<string, number[]>();
  async function hash(height: number) {
    const block = await provider.getBlock(height);
    if (!block?.hash) throw Error("Missing block");
    return block.hash;
  }
  function hashAt(height: number) {
    // A late page must verify the tip again, even if an earlier scan finished.
    if (height === head.number) return hash(height);
    if (!ancestors.has(height)) ancestors.set(height, hash(height));
    return ancestors.get(height)!;
  }
  return {
    head,
    async logs(contract: Contract, filter: DeferredTopicFilter, from: number) {
      const topics = await filter.getTopicFilter();
      const key = JSON.stringify([contract.target, topics]);
      const store = filter.fragment.name === "TokenCreated" ? launches : history;
      // The backfill is scoped to this snapshot and filter: it can only answer
      // blocks whose hash, transactions and receipts match this node.
      let budget = backfill?.maxBlocks ?? 8;
      const address = String(contract.target).toLowerCase();
      const fragment: any = (filter as any).fragment;
      const fill: Fill<any> | undefined = backfill
        ? async (blockNumber: number) => {
            if (budget <= 0) throw Error("Backfill budget exhausted");
            budget--;
            const blockHash = await hashAt(blockNumber);
            const raw = await verifiedBlockLogs(
              provider,
              backfill.provider,
              blockNumber,
              blockHash,
            );
            return raw
              .filter(
                (log) =>
                  log.address === address &&
                  topics.every(
                    (topic, i) =>
                      topic == null ||
                      log.topics[i]?.toLowerCase() ===
                        String(topic).toLowerCase(),
                  ),
              )
              .map((entry) => {
                const log = new Log(
                  {
                    ...entry,
                    blockHash,
                    blockNumber,
                    removed: false,
                    provider,
                  } as any,
                  provider,
                );
                try {
                  if (!fragment) return log;
                  return new EventLog(log, (contract as any).interface, fragment);
                } catch {
                  return log;
                }
              });
          }
        : undefined;
      const page = (start: number, end: number) => {
        // Blocks this node already reported as pruned. Skip them without a
        // request: the range is split around them and only the block itself
        // is backfilled or recorded as a gap.
        if (pruned.size) {
          const now = Date.now();
          for (const [block, at] of pruned) {
            if (
              now - at < PRUNED_SKIP_MS &&
              block >= start &&
              block <= end
            )
              throw Object.assign(Error("pruned history unavailable"), {
                code: 4444,
              });
          }
        }
        return contract.queryFilter(filter, start, end);
      };
      const rows = await store.read(
        key,
        from,
        head,
        hashAt,
        page,
        fill,
        (block) => pruned.set(block, Date.now()),
      );
      missingByKey.set(key, store.missing(key));
      return rows;
    },
    // Blocks whose logs this node pruned while serving the streams read in
    // this snapshot. Callers must disclose these gaps, never treat them as
    // an empty history.
    missing(): number[] {
      return [
        ...new Set([...missingByKey.values()].flat()),
      ].sort((a, b) => a - b);
    },
    async verify() {
      if ((await hash(head.number)) !== head.hash)
        throw Error("Chain changed during market read");
    },
  };
}
