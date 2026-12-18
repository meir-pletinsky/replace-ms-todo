import { describe, expect, it, vi } from 'vitest';
import { ApiError, DiscardedError } from '../api/errors';
import { MutationQueue } from './mutationQueue';

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const authError = () => new ApiError({ kind: 'auth', status: 401 });
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('MutationQueue ordering', () => {
  it('runs jobs for the same list strictly one after another, in order', async () => {
    const queue = new MutationQueue();
    const log: string[] = [];
    const gate = deferred();
    const first = queue.enqueue(['L'], async () => {
      log.push('a:start');
      await gate.promise;
      log.push('a:end');
      return 1;
    });
    const second = queue.enqueue(['L'], () => {
      log.push('b');
      return Promise.resolve(2);
    });
    await tick();
    expect(log).toEqual(['a:start']);
    expect(queue.pending).toBe(2);
    gate.resolve();
    await expect(Promise.all([first, second])).resolves.toEqual([1, 2]);
    expect(log).toEqual(['a:start', 'a:end', 'b']);
    expect(queue.pending).toBe(0);
  });

  it('lets different lists proceed in parallel, but a two-list job waits for both', async () => {
    const queue = new MutationQueue();
    const log: string[] = [];
    const gateA = deferred();
    const a = queue.enqueue(['A'], async () => {
      log.push('A');
      await gateA.promise;
    });
    const b = queue.enqueue(['B'], () => {
      log.push('B');
      return Promise.resolve();
    });
    const both = queue.enqueue(['A', 'B'], () => {
      log.push('AB');
      return Promise.resolve();
    });
    const later = queue.enqueue(['B'], () => {
      log.push('B2');
      return Promise.resolve();
    });
    await b;
    await tick();
    expect(log).toEqual(['A', 'B']);
    gateA.resolve();
    await Promise.all([a, both, later]);
    expect(log).toEqual(['A', 'B', 'AB', 'B2']);
  });

  it('rejects a failing job without blocking the next one', async () => {
    const queue = new MutationQueue();
    const failing = queue.enqueue(['L'], () => Promise.reject(new Error('boom')));
    const next = queue.enqueue(['L'], () => Promise.resolve('ok'));
    await expect(failing).rejects.toThrow('boom');
    await expect(next).resolves.toBe('ok');
  });
});

describe('MutationQueue authentication pause (test 32)', () => {
  it('parks work on 401 and replays each item exactly once, in order, after resume', async () => {
    const queue = new MutationQueue();
    const calls: string[] = [];
    let failFirst = true;
    const first = queue.enqueue(['L'], () => {
      calls.push('first');
      if (failFirst) {
        failFirst = false;
        return Promise.reject(authError());
      }
      return Promise.resolve('one');
    });
    const second = queue.enqueue(['L'], () => {
      calls.push('second');
      return Promise.resolve('two');
    });
    const settled = vi.fn();
    void first.then(settled);
    void second.then(settled);
    await queue.idle();
    expect(queue.isPaused).toBe(true);
    expect(queue.pending).toBe(2);
    expect(calls).toEqual(['first']);
    expect(settled).not.toHaveBeenCalled();

    const added = queue.enqueue(['L'], () => {
      calls.push('third');
      return Promise.resolve('three');
    });
    await tick();
    expect(calls).toEqual(['first']);

    queue.resume();
    await expect(Promise.all([first, second, added])).resolves.toEqual(['one', 'two', 'three']);
    expect(calls).toEqual(['first', 'first', 'second', 'third']);
    expect(queue.isPaused).toBe(false);
  });

  it('pauses again when the replay is rejected once more', async () => {
    const queue = new MutationQueue();
    let attempts = 0;
    const job = queue.enqueue(['L'], () => {
      attempts += 1;
      return attempts < 3 ? Promise.reject(authError()) : Promise.resolve('done');
    });
    await queue.idle();
    queue.resume();
    await queue.idle();
    expect(queue.isPaused).toBe(true);
    expect(attempts).toBe(2);
    queue.resume();
    await expect(job).resolves.toBe('done');
    expect(attempts).toBe(3);
  });

  it('ignores resume when not paused', () => {
    const queue = new MutationQueue();
    expect(() => queue.resume()).not.toThrow();
    expect(queue.isPaused).toBe(false);
  });

  it('keeps other in-flight jobs running while one parks', async () => {
    const queue = new MutationQueue();
    const gate = deferred<string>();
    const other = queue.enqueue(['B'], () => gate.promise);
    const parked = queue.enqueue(['A'], () => Promise.reject(authError()));
    void parked.catch(() => undefined);
    await tick();
    expect(queue.isPaused).toBe(true);
    let idle = false;
    void queue.idle().then(() => (idle = true));
    await tick();
    expect(idle).toBe(false);
    gate.resolve('fine');
    await expect(other).resolves.toBe('fine');
    await tick();
    expect(idle).toBe(true);
    expect(queue.pending).toBe(1);
  });
});

describe('MutationQueue purge and notifications', () => {
  it('discards queued, running and parked work and ignores late results', async () => {
    const queue = new MutationQueue();
    const gate = deferred<string>();
    const running = queue.enqueue(['A'], () => gate.promise);
    const queued = queue.enqueue(['A'], () => Promise.resolve('never'));
    const parked = queue.enqueue(['B'], () => Promise.reject(authError()));
    const results = Promise.allSettled([running, queued, parked]);
    await tick();
    expect(queue.isPaused).toBe(true);
    queue.purge();
    const settled = await results;
    for (const result of settled) {
      expect(result.status).toBe('rejected');
      expect((result as PromiseRejectedResult).reason).toBeInstanceOf(DiscardedError);
    }
    expect(queue.pending).toBe(0);
    expect(queue.isPaused).toBe(false);
    gate.resolve('late');
    await tick();
    expect(queue.pending).toBe(0);
  });

  it('does not report a late authentication error of a purged job', async () => {
    const queue = new MutationQueue();
    const gate = deferred<string>();
    const job = queue.enqueue(['A'], () => gate.promise);
    const outcome = job.catch((error: unknown) => error);
    queue.purge();
    gate.reject(authError());
    expect(await outcome).toBeInstanceOf(DiscardedError);
    expect(queue.isPaused).toBe(false);
  });

  it('notifies subscribers and lets idle() waiters through', async () => {
    const queue = new MutationQueue();
    const listener = vi.fn();
    const unsubscribe = queue.subscribe(listener);
    const gate = deferred();
    const job = queue.enqueue(['A'], () => gate.promise);
    let idle = false;
    void queue.idle().then(() => (idle = true));
    await tick();
    expect(idle).toBe(false);
    gate.resolve();
    await job;
    await tick();
    expect(idle).toBe(true);
    expect(listener).toHaveBeenCalled();
    unsubscribe();
    const calls = listener.mock.calls.length;
    await queue.enqueue(['A'], () => Promise.resolve());
    expect(listener.mock.calls.length).toBe(calls);
    await expect(queue.idle()).resolves.toBeUndefined();
  });
});
