import type {
  Contract,
  DeferredTopicFilter,
  JsonRpcProvider,
  Block,
} from "ethers";

type Head = Pick<Block, "number" | "hash" | "parentHash">;
type Row = { blockNumber: number; index: number; blockHash: string };
type Page<T> = (start: number, end: number) => Promise<T[]>;
type Snapshot<T> = { head: Head; rows: T[] };

export class History<T extends Row> {
  private streams = new Map<string, Snapshot<T>>();
  private pending = new Map<string, Promise<T[]>>();
  constructor(
    private span = 1000,
    private capacity = 256,
  ) {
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
      task = this.scan(stream, from, head, hashAt, page).finally(() =>
        this.pending.delete(id),
      );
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
      const end = Math.min(start + this.span - 1, head.number);
      const batch = await page(start, end);
      batch.sort((a, b) => a.blockNumber - b.blockNumber || a.index - b.index);
      for (const row of batch) {
        if (row.blockNumber < start || row.blockNumber > end || !row.blockHash)
          throw Error("Unexpected event range");
        const last = rows.at(-1);
        if (last?.blockNumber === row.blockNumber) {
          if (last.blockHash !== row.blockHash)
            throw Error("Inconsistent block");
          if (last.index === row.index) continue;
        }
        rows.push(row);
      }
      start = end + 1;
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
const history = new History<ChainEvent>(
  Number(process.env.LOG_BLOCK_SPAN ?? 1000),
);

export function snapshot(provider: JsonRpcProvider, head: Block) {
  if (!head.hash) throw Error("Missing block hash");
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
      return history.read(key, from, head, hashAt, (start, end) =>
        contract.queryFilter(filter, start, end),
      );
    },
    async verify() {
      if ((await hash(head.number)) !== head.hash)
        throw Error("Chain changed during market read");
    },
  };
}
