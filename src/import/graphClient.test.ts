import { describe, expect, it, vi } from 'vitest';
import type { GraphError } from './graphClient';
import { GraphClient, isGraphError, parseRetryAfter } from './graphClient';

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>;

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function setup(
  handler: Handler,
  options: Partial<ConstructorParameters<typeof GraphClient>[0]> = {},
) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return Promise.resolve(handler(String(input), init ?? {}));
  }) as unknown as typeof fetch;
  const sleeps: number[] = [];
  const client = new GraphClient({
    getToken: () => 'tok',
    fetchImpl,
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
    ...options,
  });
  return { client, calls, sleeps };
}

const rejection = async (promise: Promise<unknown>): Promise<GraphError> => {
  try {
    await promise;
  } catch (error) {
    if (isGraphError(error)) return error;
    throw error;
  }
  throw new Error('expected a rejection');
};

describe('GraphClient reads', () => {
  it('sends only GET requests with the bearer token and no credentials', async () => {
    const { client, calls } = setup(() => json({ value: [{ id: 'L1', displayName: 'Tasks' }] }));
    expect(await client.getLists()).toEqual([{ id: 'L1', displayName: 'Tasks' }]);
    expect(calls[0]!.url).toBe('https://graph.microsoft.com/v1.0/me/todo/lists');
    expect(calls[0]!.init).toMatchObject({
      method: 'GET',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      headers: { Authorization: 'Bearer tok' },
    });
  });

  it('follows @odata.nextLink until exhausted', async () => {
    const next = 'https://graph.microsoft.com/v1.0/me/todo/lists/L%2F1/tasks?$skip=1';
    const { client, calls } = setup((url) =>
      url.includes('$skip')
        ? json({ value: [{ id: 't2' }] })
        : json({ value: [{ id: 't1' }], '@odata.nextLink': next }),
    );
    const tasks = await client.getTasks('L/1');
    expect(tasks.map((t) => t.id)).toEqual(['t1', 't2']);
    expect(calls[0]!.url).toBe(
      'https://graph.microsoft.com/v1.0/me/todo/lists/L%2F1/tasks?$expand=checklistItems&$top=100',
    );
    expect(calls[1]!.url).toBe(next);
  });

  it('refuses a nextLink that would send the token to another host', async () => {
    for (const link of [
      'https://evil.example/steal',
      'http://graph.microsoft.com/x',
      'not a url',
    ]) {
      const { client, calls } = setup(() => json({ value: [], '@odata.nextLink': link }));
      const error = await rejection(client.getLists());
      expect(error.kind).toBe('invalid_response');
      expect(calls).toHaveLength(1);
    }
  });

  it('rejects unexpected response shapes and runaway pagination', async () => {
    for (const body of [[], { value: 'x' }, { value: [1] }, { nothing: true }]) {
      const { client } = setup(() => json(body));
      expect((await rejection(client.getLists())).kind).toBe('invalid_response');
    }
    const { client } = setup(() => new Response('<html>', { status: 200 }));
    expect((await rejection(client.getLists())).kind).toBe('invalid_response');
    const loop = setup(() =>
      json({ value: [], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/me/todo/lists?x' }),
    );
    expect((await rejection(loop.client.getLists())).message).toContain('too many pages');
  });

  it('falls back to per-task checklist reads when $expand is not supported', async () => {
    const { client, calls } = setup((url) => {
      if (url.includes('$expand')) return json({ error: {} }, 400);
      if (url.endsWith('/checklistItems')) {
        return json({ value: url.includes('/t1/') ? [{ id: 's1', displayName: 'step' }] : [] });
      }
      return json({ value: [{ id: 't1' }, { id: 't2' }] });
    });
    const tasks = await client.getTasks('L');
    expect(tasks[0]!.checklistItems).toEqual([{ id: 's1', displayName: 'step' }]);
    expect(tasks[1]!.checklistItems).toEqual([]);
    expect(calls).toHaveLength(4);
  });

  it('does not hide other failures behind the fallback', async () => {
    const { client } = setup(() => json({}, 403));
    expect((await rejection(client.getTasks('L'))).kind).toBe('forbidden');
  });
});

describe('GraphClient errors and retries', () => {
  it.each([
    [401, 'auth'],
    [403, 'forbidden'],
    [404, 'not_found'],
    [400, 'bad_request'],
    [500, 'server'],
  ])('maps HTTP %i to %s without retrying', async (status, kind) => {
    const { client, calls } = setup(() => json({}, status));
    const error = await rejection(client.getLists());
    expect(error).toMatchObject({ kind, status });
    expect(calls).toHaveLength(1);
  });

  it('honours Retry-After on 429 (seconds and HTTP date) and then succeeds', async () => {
    let n = 0;
    const date = new Date(Date.now() + 7000).toUTCString();
    const { client, sleeps } = setup(() => {
      n += 1;
      if (n === 1) return json({}, 429, { 'Retry-After': '3' });
      if (n === 2) return json({}, 503, { 'Retry-After': date });
      return json({ value: [] });
    });
    await client.getLists();
    expect(sleeps[0]).toBe(3000);
    expect(sleeps[1]).toBeGreaterThan(4000);
    expect(sleeps[1]).toBeLessThanOrEqual(7000);
  });

  it('backs off exponentially without a header and gives up after the attempt limit', async () => {
    const { client, calls, sleeps } = setup(() => json({}, 429), { maxAttempts: 3 });
    const error = await rejection(client.getLists());
    expect(error).toMatchObject({ kind: 'rate_limited', status: 429 });
    expect(calls).toHaveLength(3);
    expect(sleeps).toEqual([1000, 2000]);
  });

  it('does not wait for an excessive Retry-After', async () => {
    const { client, sleeps } = setup(() => json({}, 429, { 'Retry-After': '3600' }));
    expect((await rejection(client.getLists())).kind).toBe('rate_limited');
    expect(sleeps).toEqual([]);
  });

  it('reports network failures and per-request timeouts', async () => {
    const down = new GraphClient({
      getToken: () => 't',
      fetchImpl: (() => Promise.reject(new TypeError('offline'))) as typeof fetch,
    });
    expect((await rejection(down.getLists())).kind).toBe('network');

    const hang = new GraphClient({
      getToken: () => 't',
      timeoutMs: 10,
      fetchImpl: ((_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new DOMException('x', 'AbortError')));
        })) as unknown as typeof fetch,
    });
    expect((await rejection(hang.getLists())).kind).toBe('timeout');
  });

  it('aborts promptly when the caller cancels', async () => {
    const controller = new AbortController();
    controller.abort();
    const { client, calls } = setup(() => json({ value: [] }));
    expect((await rejection(client.getLists(controller.signal))).kind).toBe('aborted');
    expect(calls).toHaveLength(0);

    const during = new AbortController();
    const slow = new GraphClient({
      getToken: () => 't',
      fetchImpl: ((_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new DOMException('x', 'AbortError')));
        })) as unknown as typeof fetch,
    });
    const pending = rejection(slow.getLists(during.signal));
    during.abort();
    expect((await pending).kind).toBe('aborted');
  });

  it('can be cancelled while waiting to retry (default sleep)', async () => {
    const controller = new AbortController();
    const client = new GraphClient({
      getToken: () => 't',
      fetchImpl: (() => Promise.resolve(json({}, 429, { 'Retry-After': '30' }))) as typeof fetch,
    });
    const pending = rejection(client.getLists(controller.signal));
    setTimeout(() => controller.abort(), 5);
    expect((await pending).kind).toBe('aborted');
  });

  it('waits for the default sleep and falls back to global fetch', async () => {
    vi.useFakeTimers();
    try {
      let n = 0;
      const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
        n += 1;
        return Promise.resolve(
          n === 1 ? json({}, 429, { 'Retry-After': '1' }) : json({ value: [] }),
        );
      });
      const client = new GraphClient({ getToken: () => 't' });
      const pending = client.getLists();
      await vi.advanceTimersByTimeAsync(1000);
      expect(await pending).toEqual([]);
      spy.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects before sleeping when already aborted', async () => {
    const controller = new AbortController();
    let first = true;
    const client = new GraphClient({
      getToken: () => 't',
      fetchImpl: (() => {
        if (first) {
          first = false;
          controller.abort();
        }
        return Promise.resolve(json({}, 429, { 'Retry-After': '1' }));
      }) as typeof fetch,
    });
    expect((await rejection(client.getLists(controller.signal))).kind).toBe('aborted');
  });
});

describe('parseRetryAfter', () => {
  it('parses seconds, dates and garbage', () => {
    expect(parseRetryAfter(null)).toBeNull();
    expect(parseRetryAfter('5')).toBe(5000);
    expect(parseRetryAfter('soon')).toBeNull();
    expect(
      parseRetryAfter('Wed, 21 Oct 2015 07:28:00 GMT', Date.parse('2015-10-21T07:27:50Z')),
    ).toBe(10_000);
    expect(
      parseRetryAfter('Wed, 21 Oct 2015 07:28:00 GMT', Date.parse('2016-01-01T00:00:00Z')),
    ).toBe(0);
  });
});
