import { SessionCache } from '../auth/sessionCache';

/** A Map-backed stand-in for Web Storage, so cache tests never touch the real window storages. */
export class MemoryStorage {
  readonly data = new Map<string, string>();
  get length(): number {
    return this.data.size;
  }
  key(index: number): string | null {
    return [...this.data.keys()][index] ?? null;
  }
  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.data.set(key, value);
  }
  removeItem(key: string): void {
    this.data.delete(key);
  }
  clear(): void {
    this.data.clear();
  }
}

export function memoryCache(now: () => number = Date.now) {
  const session = new MemoryStorage();
  const local = new MemoryStorage();
  const cache = new SessionCache({
    session: () => session as unknown as Storage,
    local: () => local as unknown as Storage,
    now,
  });
  return { cache, session, local };
}
