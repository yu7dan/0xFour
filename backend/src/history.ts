import type {
  Contract,
  DeferredTopicFilter,
  JsonRpcProvider,
  Block,
} from "ethers";

export const TOKEN_CREATED =
  "event TokenCreated(uint256 requestId, uint256 indexed presetId, address indexed creator, address indexed token, string name, string symbol, uint256 maxSupply, uint256 saleAmount, uint256 raiseAmount, uint256 initialPrice, address quoteAsset, address vault, address curveModule, address tradeModule, address migrateModule, address customData, address tokenModule, string tokenMetaUri, uint256 flags, bytes encodedTags)";

type Head = Pick<Block, "number" | "hash" | "parentHash">;
type Row = { blockNumber: number; index: number; blockHash: string };
type Page<T> = (start: number, end: number) => Promise<T[]>;
type Snapshot<T> = { head: Head; rows: T[] };

export class History<T extends Row> {
  private streams = new Map<string, Snapshot<T>>();
  private pending = new Map<string, Promise<T[]>>();
  private tails = new Map<string, Promise<T[]>>();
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

  async read(
    key: string,
    from: number,
    head: Head,
    hashAt: (height: number) => Promise<string>,
    page: Page<T>,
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
      const scan = () => this.scan(stream, from, head, hashAt, page);
      task = (prior ? prior.then(scan, scan) : scan()).finally(() => {
        this.pending.delete(id);
        if (this.tails.get(stream) === task) this.tails.delete(stream);
      });
      this.tails.set(stream, task);
      this.pending.set(id, task);
    }
    // Response formatters may reverse the array in place.
    return (await task).slice();
  }

  private async scan(
    key: string,
    from: number,
    head: Head,
    hashAt: (height: number) => Promise<string>,
    page: Page<T>,
  ) {
    const previous = this.streams.get(key);
    if (previous?.head.hash === head.hash) return previous!.rows;
    let start = from;
    let rows: T[] = [];
    if (previous && previous.head.number < head.number) {
      const old = previous.head;
      const ancestor =
        old.number + 1 === head.number
          ? head.parentHash
          : await hashAt(old.number);
      if (old.hash === ancestor) {
        rows = previous.rows.slice();
        start = old.number + 1;
      }
    }
    while (start <= head.number) {
      const pages = [];
      for (let i = 0; i < this.parallel && start <= head.number; i++) {
        const first = start;
        const end = Math.min(first + this.span - 1, head.number);
        pages.push({ first, end, request: Promise.resolve().then(() => page(first, end)) });
        start = end + 1;
      }
      // Drain the whole window on failure before allowing a queued retry.
      const results = await Promise.allSettled(pages.map(p => p.request));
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
    if (this.streams.get(key) === previous) {
      this.streams.delete(key);
      this.streams.set(key, { head, rows });
      if (this.streams.size > this.capacity)
        this.streams.delete(this.streams.keys().next().value!);
    }
    return rows;
  }
}

type ChainEvent = Awaited<ReturnType<Contract["queryFilter"]>>[number];
// A cursor must never be shared across history nodes, even when the two
// report the same head. Each node verifies its own pages and block hashes.
function streams() {
  return {
    history: new History<ChainEvent>(Number(process.env.LOG_BLOCK_SPAN ?? 1000)),
    launches: new History<ChainEvent>(Number(process.env.LOG_BLOCK_SPAN ?? 10000), 4, 3),
  };
}
const byProvider = new WeakMap<JsonRpcProvider, ReturnType<typeof streams>>();

export function snapshot(provider: JsonRpcProvider, head: Block) {
  if (!head.hash) throw Error("Missing block hash");
  let stores = byProvider.get(provider);
  if (!stores) {
    stores = streams();
    byProvider.set(provider, stores);
  }
  const { history, launches } = stores;
  const ancestors = new Map<number, Promise<string>>();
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
      const key = JSON.stringify([
        contract.target,
        await filter.getTopicFilter(),
      ]);
      const store = filter.fragment.name === "TokenCreated" ? launches : history;
      return store.read(key, from, head, hashAt, (start, end) =>
        contract.queryFilter(filter, start, end),
      );
    },
    async verify() {
      if ((await hash(head.number)) !== head.hash)
        throw Error("Chain changed during market read");
    },
  };
}
