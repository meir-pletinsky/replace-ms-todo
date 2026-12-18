import { describe, expect, it } from 'vitest';
import { ApiError, isApiError, isAuthError, isNotFound } from './errors';
import { defaultSleep, HttpClient, parseRetryAfter } from './http';
import { createApiHarness } from '../test/harness';
import { http as mswHttp, HttpResponse, mswServer } from '../test/msw';

const LISTS_URL = 'https://tasks.googleapis.com/tasks/v1/users/@me/lists';

async function catchError(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    expect(isApiError(error)).toBe(true);
    return error as ApiError;
  }
  throw new Error('expected the request to fail');
}

describe('HttpClient request building', () => {
  it('sends the bearer token, JSON body and only defined query values', async () => {
    const { http, fake } = createApiHarness();
    await http.request({
      method: 'POST',
      url: LISTS_URL,
      query: { a: 1, b: undefined, c: false },
      body: { title: 'x' },
    });
    const [sent] = fake.requests;
    expect(sent?.headers['authorization']).toMatch(/^Bearer fake-token-/);
    expect(sent?.headers['content-type']).toBe('application/json');
    expect(sent?.query).toEqual({ a: '1', c: 'false' });
    expect(sent?.body).toEqual({ title: 'x' });
  });

  it('returns undefined for empty (204) responses', async () => {
    const { http } = createApiHarness();
    mswServer.use(
      mswHttp.delete(
        'https://tasks.googleapis.com/x',
        () => new HttpResponse(null, { status: 204 }),
      ),
    );
    await expect(
      http.request({ method: 'DELETE', url: 'https://tasks.googleapis.com/x' }),
    ).resolves.toBeUndefined();
  });

  it('treats an unreadable 2xx body as a (possibly ambiguous) server error', async () => {
    const { http } = createApiHarness();
    mswServer.use(
      mswHttp.post(
        'https://tasks.googleapis.com/bad',
        () => new HttpResponse('<html>', { status: 200 }),
      ),
    );
    const error = await catchError(
      http.request({ method: 'POST', url: 'https://tasks.googleapis.com/bad' }),
    );
    expect(error.kind).toBe('server');
    expect(error.ambiguous).toBe(true);
  });
});

describe('HttpClient error mapping (test 20)', () => {
  it('401 notifies the owner once and is never retried', async () => {
    const { http, fake, auth } = createApiHarness();
    fake.revokeAllTokens();
    const error = await catchError(http.request({ method: 'GET', url: LISTS_URL }));
    expect(error.kind).toBe('auth');
    expect(isAuthError(error)).toBe(true);
    expect(auth.unauthorized).toBe(1);
    expect(fake.requests).toHaveLength(1);
  });

  it('reports which token was rejected so a stale 401 can be ignored', async () => {
    const { fake, auth } = createApiHarness();
    const rejected: (string | undefined)[] = [];
    const client = new HttpClient({
      getToken: () => auth.token,
      onUnauthorized: (token) => rejected.push(token),
    });
    const sent = auth.token;
    fake.revokeAllTokens();
    await catchError(client.request({ method: 'GET', url: LISTS_URL }));
    auth.token = undefined;
    await catchError(client.request({ method: 'GET', url: LISTS_URL }));
    expect(rejected).toEqual([sent, undefined]);
  });

  it('without a token it fails as auth expired and never touches the network', async () => {
    const { http, fake, auth } = createApiHarness();
    auth.token = undefined;
    const error = await catchError(http.request({ method: 'GET', url: LISTS_URL }));
    expect(error.kind).toBe('auth');
    expect(auth.unauthorized).toBe(1);
    expect(fake.requests).toHaveLength(0);
  });

  it('403 is a permission error and is not retried', async () => {
    const { http, fake } = createApiHarness();
    fake.fail({ match: () => true, status: 403 });
    const error = await catchError(http.request({ method: 'GET', url: LISTS_URL }));
    expect(error.kind).toBe('forbidden');
    expect(fake.requests).toHaveLength(1);
  });

  it('403 rateLimitExceeded is treated as rate limiting and retried', async () => {
    const { http, fake, delays } = createApiHarness();
    fake.fail({
      match: () => true,
      status: 403,
      body: {
        error: { code: 403, message: 'slow down', errors: [{ reason: 'rateLimitExceeded' }] },
      },
    });
    await expect(http.request({ method: 'GET', url: LISTS_URL })).resolves.toBeDefined();
    expect(fake.requests).toHaveLength(2);
    expect(delays).toHaveLength(1);
  });

  it('404 and other 4xx are reported without retry', async () => {
    const { http, fake } = createApiHarness();
    const notFound = await catchError(
      http.request({
        method: 'GET',
        url: 'https://tasks.googleapis.com/tasks/v1/lists/nope/tasks/x',
      }),
    );
    expect(notFound.kind).toBe('not_found');
    expect(isNotFound(notFound)).toBe(true);
    expect(isNotFound(new Error('x'))).toBe(false);
    fake.fail({ match: () => true, status: 400 });
    expect((await catchError(http.request({ method: 'GET', url: LISTS_URL }))).kind).toBe(
      'bad_request',
    );
    fake.fail({ match: () => true, status: 409 });
    expect((await catchError(http.request({ method: 'GET', url: LISTS_URL }))).kind).toBe(
      'conflict',
    );
  });

  it('429 honours Retry-After and then succeeds, even for creations', async () => {
    const { http, fake, delays, list } = createApiHarness();
    fake.fail({ match: () => true, status: 429, headers: { 'Retry-After': '2' } });
    const task = await http.request<{ id: string }>({
      method: 'POST',
      url: `https://tasks.googleapis.com/tasks/v1/lists/${list.id}/tasks`,
      body: { title: 'once' },
    });
    expect(task.id).toBeTruthy();
    expect(delays).toEqual([2000]);
    expect(fake.getTasksSnapshot(list.id)).toHaveLength(1);
  });

  it('gives up on persistent 429 after the retry budget', async () => {
    const { http, fake, delays } = createApiHarness({ maxRetries: 2 });
    fake.fail({ match: () => true, status: 429, times: 99 });
    const error = await catchError(http.request({ method: 'GET', url: LISTS_URL }));
    expect(error.kind).toBe('rate_limited');
    expect(fake.requests).toHaveLength(3);
    expect(delays).toHaveLength(2);
  });

  it('retries 5xx on idempotent requests with exponential backoff and jitter', async () => {
    const { http, fake, delays } = createApiHarness();
    fake.fail({ match: () => true, status: 503, times: 3 });
    await expect(http.request({ method: 'GET', url: LISTS_URL })).resolves.toBeDefined();
    expect(fake.requests).toHaveLength(4);
    expect(delays).toEqual([375, 750, 1500]);
  });

  it('stops retrying persistent 5xx and reports the server error', async () => {
    const { http, fake } = createApiHarness();
    fake.fail({ match: () => true, status: 500, times: 99 });
    const error = await catchError(http.request({ method: 'GET', url: LISTS_URL }));
    expect(error.kind).toBe('server');
    expect(error.status).toBe(500);
    expect(error.ambiguous).toBe(false);
    expect(fake.requests).toHaveLength(4);
  });

  it('never retries a creation after 5xx and flags the outcome as ambiguous', async () => {
    const { http, fake, list } = createApiHarness();
    fake.fail({ match: (r) => r.method === 'POST', status: 503, afterApply: true });
    const error = await catchError(
      http.request({
        method: 'POST',
        url: `https://tasks.googleapis.com/tasks/v1/lists/${list.id}/tasks`,
        body: { title: 'maybe' },
      }),
    );
    expect(error.ambiguous).toBe(true);
    expect(fake.requests).toHaveLength(1);
    expect(fake.getTasksSnapshot(list.id)).toHaveLength(1);
  });

  it('retries network failures for idempotent requests but not for creations', async () => {
    const { http, fake, list } = createApiHarness();
    fake.fail({ match: () => true, network: true });
    await expect(http.request({ method: 'GET', url: LISTS_URL })).resolves.toBeDefined();
    expect(fake.requests).toHaveLength(2);

    fake.fail({ match: (r) => r.method === 'POST', network: true });
    const error = await catchError(
      http.request({
        method: 'POST',
        url: `https://tasks.googleapis.com/tasks/v1/lists/${list.id}/tasks`,
        body: { title: 'x' },
      }),
    );
    expect(error.kind).toBe('network');
    expect(error.ambiguous).toBe(true);
    expect(fake.requests).toHaveLength(3);
  });

  it('retries POST requests explicitly marked idempotent', async () => {
    const { http, delays } = createApiHarness();
    let calls = 0;
    mswServer.use(
      mswHttp.post('https://tasks.googleapis.com/idem', () => {
        calls += 1;
        return calls === 1
          ? new HttpResponse(null, { status: 502 })
          : HttpResponse.json({ ok: true });
      }),
    );
    await expect(
      http.request({ method: 'POST', url: 'https://tasks.googleapis.com/idem', idempotent: true }),
    ).resolves.toEqual({ ok: true });
    expect(calls).toBe(2);
    expect(delays).toHaveLength(1);
  });

  it('reports a timeout when the server never answers', async () => {
    const { http, fake } = createApiHarness({ timeoutMs: 20, maxRetries: 0 });
    fake.fail({ match: () => true, hang: true });
    const error = await catchError(http.request({ method: 'GET', url: LISTS_URL }));
    expect(error.kind).toBe('timeout');
  });
});

describe('HttpClient abort and concurrency', () => {
  it('rejects immediately when the caller already aborted', async () => {
    const { http, fake } = createApiHarness();
    const controller = new AbortController();
    controller.abort();
    const error = await catchError(
      http.request({ method: 'GET', url: LISTS_URL, signal: controller.signal }),
    );
    expect(error.kind).toBe('aborted');
    expect(fake.requests).toHaveLength(0);
  });

  it('aborts an in-flight request without retrying', async () => {
    const { http, fake } = createApiHarness();
    const controller = new AbortController();
    fake.fail({ match: () => true, hang: true });
    const pending = http.request({ method: 'GET', url: LISTS_URL, signal: controller.signal });
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();
    expect((await catchError(pending)).kind).toBe('aborted');
    expect(fake.requests).toHaveLength(1);
  });

  it('never has more than four requests in flight', async () => {
    const { http, fake } = createApiHarness();
    let active = 0;
    let peak = 0;
    fake.beforeHandle = async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 15));
      active -= 1;
    };
    await Promise.all(
      Array.from({ length: 12 }, () => http.request({ method: 'GET', url: LISTS_URL })),
    );
    expect(peak).toBe(4);
    expect(http.inFlight).toBe(0);
  });

  it('exposes a configurable concurrency cap', async () => {
    const { http, fake } = createApiHarness({ maxConcurrent: 1 });
    let active = 0;
    let peak = 0;
    fake.beforeHandle = async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
    };
    await Promise.all(
      Array.from({ length: 4 }, () => http.request({ method: 'GET', url: LISTS_URL })),
    );
    expect(peak).toBe(1);
  });

  it('a waiting request that is aborted while queued is rejected on its turn', async () => {
    const { http, fake } = createApiHarness({ maxConcurrent: 1 });
    fake.beforeHandle = () => new Promise((resolve) => setTimeout(resolve, 20));
    const first = http.request({ method: 'GET', url: LISTS_URL });
    const controller = new AbortController();
    const queued = http.request({ method: 'GET', url: LISTS_URL, signal: controller.signal });
    controller.abort();
    await first;
    expect((await catchError(queued)).kind).toBe('aborted');
  });
});

describe('helpers', () => {
  it('parses Retry-After seconds, HTTP dates and garbage', () => {
    expect(parseRetryAfter('3')).toBe(3000);
    expect(parseRetryAfter('0.5')).toBe(500);
    expect(parseRetryAfter(null)).toBeUndefined();
    expect(parseRetryAfter('')).toBeUndefined();
    expect(parseRetryAfter('soon')).toBeUndefined();
    const now = Date.parse('2026-12-18T10:00:00Z');
    expect(parseRetryAfter('Fri, 18 Dec 2026 10:00:10 GMT', now)).toBe(10_000);
    expect(parseRetryAfter('Fri, 18 Dec 2026 09:00:00 GMT', now)).toBe(0);
  });

  it('defaultSleep resolves and can be aborted', async () => {
    await expect(defaultSleep(1)).resolves.toBeUndefined();
    const controller = new AbortController();
    const pending = defaultSleep(10_000, controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ kind: 'aborted' });
    await expect(defaultSleep(1, controller.signal)).rejects.toMatchObject({ kind: 'aborted' });
  });

  it('ApiError keeps its details and cause', () => {
    const cause = new Error('boom');
    const error = new ApiError({
      kind: 'server',
      status: 500,
      reason: 'r',
      retryAfterMs: 5,
      cause,
    });
    expect(error.cause).toBe(cause);
    expect(error.reason).toBe('r');
    expect(error.retryAfterMs).toBe(5);
    expect(new ApiError({ kind: 'network' }).message).toBe('network');
  });

  it('uses the default retry budget and global fetch when not configured', async () => {
    const client = new HttpClient({ getToken: () => 'token' });
    mswServer.use(
      mswHttp.get('https://tasks.googleapis.com/ok', () => HttpResponse.json({ ok: 1 })),
    );
    await expect(
      client.request({ method: 'GET', url: 'https://tasks.googleapis.com/ok' }),
    ).resolves.toEqual({ ok: 1 });
  });
});
