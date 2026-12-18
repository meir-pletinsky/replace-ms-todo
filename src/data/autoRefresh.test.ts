import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AutoRefresh,
  MIN_REFRESH_GAP_MS,
  REFRESH_INTERVAL_MS,
  type RefreshTarget,
} from './autoRefresh';

type Snapshot = ReturnType<RefreshTarget['getSnapshot']>;

function setup(overrides: Partial<Snapshot> = {}, status = 'signed-in') {
  let now = 1_000_000;
  const snapshot: Snapshot = {
    sync: 'idle',
    paused: false,
    pending: 0,
    lastRefreshed: null,
    ...overrides,
  };
  const state = { status };
  const repo: RefreshTarget = {
    getSnapshot: () => snapshot,
    refreshAll: vi.fn(() => Promise.resolve()),
  };
  const win = new EventTarget();
  const doc = Object.assign(new EventTarget(), {
    visibilityState: 'visible' as DocumentVisibilityState,
  });
  const auto = new AutoRefresh({ getState: () => state as never }, repo, {
    now: () => now,
    win,
    doc,
  });
  return {
    auto,
    repo,
    win,
    doc,
    snapshot,
    state,
    advance: (ms: number) => (now += ms),
    refreshes: () => (repo.refreshAll as ReturnType<typeof vi.fn>).mock.calls.length,
  };
}

describe('AutoRefresh (spec §6)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('refreshes on focus but not twice within 60 seconds', () => {
    const t = setup();
    const stop = t.auto.start();
    t.win.dispatchEvent(new Event('focus'));
    expect(t.refreshes()).toBe(1);
    t.advance(MIN_REFRESH_GAP_MS - 1);
    t.win.dispatchEvent(new Event('focus'));
    expect(t.refreshes()).toBe(1);
    t.advance(1);
    t.win.dispatchEvent(new Event('focus'));
    expect(t.refreshes()).toBe(2);
    stop();
  });

  it('counts a recent refresh by the user toward the minimum gap', () => {
    const t = setup({ lastRefreshed: 1_000_000 - 10_000 });
    expect(t.auto.maybeRefresh()).toBe(false);
    t.advance(50_000);
    expect(t.auto.maybeRefresh()).toBe(true);
  });

  it('refreshes when the tab becomes visible, not when it becomes hidden', () => {
    const t = setup();
    t.auto.start();
    t.doc.visibilityState = 'hidden';
    t.doc.dispatchEvent(new Event('visibilitychange'));
    expect(t.refreshes()).toBe(0);
    t.doc.visibilityState = 'visible';
    t.doc.dispatchEvent(new Event('visibilitychange'));
    expect(t.refreshes()).toBe(1);
  });

  it('refreshes on the 5 minute interval only while the tab is visible', () => {
    const t = setup();
    t.auto.start();
    t.doc.visibilityState = 'hidden';
    t.advance(REFRESH_INTERVAL_MS);
    vi.advanceTimersByTime(REFRESH_INTERVAL_MS);
    expect(t.refreshes()).toBe(0);
    t.doc.visibilityState = 'visible';
    t.advance(REFRESH_INTERVAL_MS);
    vi.advanceTimersByTime(REFRESH_INTERVAL_MS);
    expect(t.refreshes()).toBe(1);
  });

  it.each(['expired', 'signing-in', 'signed-out'])('never refreshes while %s', (status) => {
    const t = setup({}, status);
    expect(t.auto.maybeRefresh()).toBe(false);
    expect(t.refreshes()).toBe(0);
  });

  it.each([
    ['a refresh is already running', { sync: 'updating' as const }],
    ['writes are parked', { paused: true }],
    ['writes are pending', { pending: 2 }],
  ])('skips when %s', (_name, overrides) => {
    const t = setup(overrides);
    expect(t.auto.maybeRefresh()).toBe(false);
  });

  it('stops listening after the returned cleanup runs', () => {
    const t = setup();
    t.auto.start()();
    t.win.dispatchEvent(new Event('focus'));
    t.doc.dispatchEvent(new Event('visibilitychange'));
    vi.advanceTimersByTime(REFRESH_INTERVAL_MS * 2);
    expect(t.refreshes()).toBe(0);
  });

  it('defaults to the real window and document', () => {
    const auto = new AutoRefresh(
      { getState: () => ({ status: 'signed-out' }) },
      {
        getSnapshot: () => ({ sync: 'idle', paused: false, pending: 0, lastRefreshed: null }),
        refreshAll: () => Promise.resolve(),
      },
    );
    expect(auto.start()).toBeTypeOf('function');
  });
});
