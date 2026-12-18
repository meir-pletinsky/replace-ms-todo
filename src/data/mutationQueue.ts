import { DiscardedError, isAuthError } from '../api/errors';

interface Item {
  keys: string[];
  run: () => Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
  running: boolean;
  settled: boolean;
}

/**
 * In-memory mutation queue (spec §2, §6). Work is serialised per key (a task list), in order.
 * An authentication failure means the request was not processed, so the item is parked and
 * replayed exactly once after `resume()`; the caller's promise simply stays pending meanwhile.
 * Nothing here is ever persisted.
 */
export class MutationQueue {
  private items: Item[] = [];
  private paused = false;
  private readonly listeners = new Set<() => void>();
  private idleWaiters: (() => void)[] = [];

  get pending(): number {
    return this.items.length;
  }

  get isPaused(): boolean {
    return this.paused;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  enqueue<T>(keys: string[], run: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.items.push({
        keys,
        run,
        resolve: resolve as (value: unknown) => void,
        reject,
        running: false,
        settled: false,
      });
      this.notify();
      this.pump();
    });
  }

  /** Re-run everything that was parked after an authentication failure. */
  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    this.notify();
    this.pump();
  }

  /** Reject all queued and running work (sign-out or account switch). */
  purge(): void {
    const discarded = this.items;
    this.items = [];
    this.paused = false;
    for (const item of discarded) {
      item.settled = true;
      item.reject(new DiscardedError());
    }
    this.notify();
    this.flushIdle();
  }

  /** Resolves when nothing is running and nothing can run (empty or parked). */
  idle(): Promise<void> {
    if (this.isIdle()) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  private isIdle(): boolean {
    const running = this.items.some((item) => item.running);
    return !running && (this.items.length === 0 || this.paused);
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener();
  }

  private flushIdle(): void {
    if (!this.isIdle()) return;
    const waiters = this.idleWaiters;
    this.idleWaiters = [];
    for (const resolve of waiters) resolve();
  }

  private pump(): void {
    if (this.paused) return;
    const blocked = new Set<string>();
    for (const item of this.items) {
      const conflicting = item.keys.some((key) => blocked.has(key));
      for (const key of item.keys) blocked.add(key);
      if (item.running || conflicting) continue;
      void this.execute(item);
    }
  }

  private async execute(item: Item): Promise<void> {
    item.running = true;
    try {
      const value = await item.run();
      this.complete(item, () => item.resolve(value));
    } catch (error) {
      if (item.settled) return;
      if (isAuthError(error)) {
        item.running = false;
        this.paused = true;
        this.notify();
        this.flushIdle();
        return;
      }
      this.complete(item, () => item.reject(error));
    }
  }

  private complete(item: Item, settle: () => void): void {
    if (item.settled) return;
    item.settled = true;
    this.items = this.items.filter((other) => other !== item);
    settle();
    this.notify();
    this.pump();
    this.flushIdle();
  }
}
