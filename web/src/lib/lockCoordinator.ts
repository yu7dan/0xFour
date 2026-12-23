import { DeviceVault, broadcastLock, idleMs } from "./deviceVault";

type Sink = { setItem(key: string, value: string): void };
type Lockable = Pick<DeviceVault, "lock">;

// One browser tab's vault lock state.
//
// Explicit locks, disconnects, account changes and the idle timeout broadcast
// to the other tabs of the same browser. A lock received from another tab, a
// storage clear, or this tab closing never broadcasts. Once locked the tab is
// silent, so the 5 second idle ticker can never re-lock a tab the user opened
// again in another tab.
export class LockCoordinator {
  private current: Lockable | null = null;
  private lastActive: number;
  private epoch = 0;
  constructor(
    private sink: Sink,
    private onChange: (session: Lockable | null) => void = () => {},
    private now: () => number = () => Date.now(),
    private idle: number = idleMs,
  ) {
    this.lastActive = this.now();
  }
  get unlocked() {
    return this.current !== null;
  }
  // Captured before an unlock starts. A lock that lands while the unlock is
  // still running changes the ticket, and the late session is discarded.
  get ticket() {
    return this.epoch;
  }
  open(next: Lockable, ticket: number): boolean {
    if (ticket !== this.epoch) {
      next.lock();
      return false;
    }
    this.current = next;
    this.lastActive = this.now();
    this.onChange(next);
    return true;
  }
  expired() {
    return this.current !== null && this.now() - this.lastActive >= this.idle;
  }
  // Pointer or key activity. If the session already went idle, it locks now
  // instead of being kept alive by the event that woke the tab.
  touch() {
    if (this.expired()) this.lock(true);
    this.lastActive = this.now();
  }
  tick() {
    if (this.expired()) this.lock(true);
  }
  // A user lock, a wallet disconnect / account change, or an idle timeout.
  lock(broadcast: boolean) {
    if (!this.current) return false;
    this.drop();
    if (broadcast) {
      try {
        broadcastLock(this.sink as unknown as Storage);
      } catch {
        // The local lock already happened; broadcasting is best effort.
      }
    }
    return true;
  }
  // A lock signal from another tab, a storage clear, or this page closing.
  lockLocal() {
    if (!this.current) return false;
    this.drop();
    return true;
  }
  private drop() {
    const session = this.current;
    this.current = null;
    this.epoch++;
    session?.lock();
    this.onChange(null);
  }
}
