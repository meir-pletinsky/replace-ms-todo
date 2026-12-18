import type { AuthController } from '../auth/types';
import type { RepoSnapshot } from './repository';

export const MIN_REFRESH_GAP_MS = 60_000;
export const REFRESH_INTERVAL_MS = 5 * 60_000;

/** The slice of the repository that auto refresh needs. */
export interface RefreshTarget {
  getSnapshot(): Pick<RepoSnapshot, 'sync' | 'paused' | 'pending' | 'lastRefreshed'>;
  refreshAll(): Promise<unknown>;
}

export interface AutoRefreshOptions {
  now?: () => number;
  minGapMs?: number;
  intervalMs?: number;
  win?: EventTarget;
  doc?: EventTarget & { readonly visibilityState: DocumentVisibilityState };
}

/**
 * Background refresh (spec §6): on window focus and on a visible-tab interval, never closer
 * than `minGapMs` to the previous refresh, and never while the account state is not a plain
 * signed-in session (expired, signing in, parked writes).
 */
export class AutoRefresh {
  private readonly now: () => number;
  private readonly minGapMs: number;
  private readonly intervalMs: number;
  private readonly win: EventTarget;
  private readonly doc: NonNullable<AutoRefreshOptions['doc']>;
  private lastAttempt = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly auth: Pick<AuthController, 'getState'>,
    private readonly repo: RefreshTarget,
    options: AutoRefreshOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.minGapMs = options.minGapMs ?? MIN_REFRESH_GAP_MS;
    this.intervalMs = options.intervalMs ?? REFRESH_INTERVAL_MS;
    this.win = options.win ?? window;
    this.doc = options.doc ?? document;
  }

  start(): () => void {
    const onFocus = () => this.maybeRefresh();
    const onVisibility = () => {
      if (this.doc.visibilityState === 'visible') this.maybeRefresh();
    };
    const timer = setInterval(() => {
      if (this.doc.visibilityState === 'visible') this.maybeRefresh();
    }, this.intervalMs);
    this.win.addEventListener('focus', onFocus);
    this.doc.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearInterval(timer);
      this.win.removeEventListener('focus', onFocus);
      this.doc.removeEventListener('visibilitychange', onVisibility);
    };
  }

  /** Returns true when a refresh was started. */
  maybeRefresh(): boolean {
    if (this.auth.getState().status !== 'signed-in') return false;
    const snapshot = this.repo.getSnapshot();
    if (snapshot.sync === 'updating' || snapshot.paused || snapshot.pending > 0) return false;
    const now = this.now();
    const last = Math.max(this.lastAttempt, snapshot.lastRefreshed ?? Number.NEGATIVE_INFINITY);
    if (now - last < this.minGapMs) return false;
    this.lastAttempt = now;
    void this.repo.refreshAll();
    return true;
  }
}
