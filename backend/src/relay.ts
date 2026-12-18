// One process owns one local relayer. Both routes use the same nonce sequence.
export class QueueFull extends Error {}
export class RelayQueue<T> {
  private pending = new Map<string, Promise<T>>();
  private tail = Promise.resolve();
  constructor(private limit = 16) {}

  run(key: string, action: () => Promise<T>): Promise<T> {
    const existing = this.pending.get(key);
    if (existing) return existing;
    if (this.pending.size >= this.limit) return Promise.reject(new QueueFull());
    const job = this.tail.then(action).finally(() => this.pending.delete(key));
    this.pending.set(key, job);
    this.tail = job.then(
      () => {},
      () => {},
    );
    return job;
  }
}
