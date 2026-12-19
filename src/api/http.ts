import { ApiError, type ApiErrorKind } from './errors';

export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'DELETE';
export type QueryValue = string | number | boolean | undefined;

export interface HttpRequest {
  method: HttpMethod;
  url: string;
  query?: Record<string, QueryValue>;
  body?: unknown;
  signal?: AbortSignal | undefined;
  /**
   * Safe to repeat after an ambiguous failure. Defaults to `method !== 'POST'`; creations are
   * never retried after a timeout or 5xx (spec §6).
   */
  idempotent?: boolean;
}

export interface HttpClientOptions {
  getToken: () => string | undefined;
  /** Called on 401 with the token that was rejected (undefined when there was none). */
  onUnauthorized?: (token: string | undefined) => void;
  /** Called when a request succeeded with the token that was sent. */
  onAuthorized?: (token: string) => void;
  fetchImpl?: typeof fetch;
  maxConcurrent?: number;
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  timeoutMs?: number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  random?: () => number;
}

export const DEFAULT_MAX_CONCURRENT = 4;
const RATE_LIMIT_REASONS = new Set(['rateLimitExceeded', 'userRateLimitExceeded', 'quotaExceeded']);

export function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new ApiError({ kind: 'aborted', message: 'Request aborted' }));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new ApiError({ kind: 'aborted', message: 'Request aborted' }));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function parseRetryAfter(value: string | null, now = Date.now()): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  const date = Date.parse(value);
  if (Number.isNaN(date)) return undefined;
  return Math.max(0, date - now);
}

interface GoogleErrorBody {
  error?: { message?: string; errors?: { reason?: string }[]; status?: string };
}

function readErrorDetails(text: string): { message?: string; reason?: string } {
  try {
    const body = JSON.parse(text) as GoogleErrorBody;
    const reason = body.error?.errors?.[0]?.reason ?? body.error?.status;
    return {
      ...(body.error?.message === undefined ? {} : { message: body.error.message }),
      ...(reason === undefined ? {} : { reason }),
    };
  } catch {
    return {};
  }
}

function kindForStatus(status: number, reason: string | undefined): ApiErrorKind {
  if (status === 401) return 'auth';
  if (status === 429) return 'rate_limited';
  if (status === 403) {
    return reason !== undefined && RATE_LIMIT_REASONS.has(reason) ? 'rate_limited' : 'forbidden';
  }
  if (status === 404) return 'not_found';
  if (status === 409 || status === 412) return 'conflict';
  if (status >= 500) return 'server';
  return 'bad_request';
}

/** Fetch wrapper: concurrency cap, retry with exponential backoff and jitter, abort and timeout. */
export class HttpClient {
  private readonly options: Required<
    Omit<HttpClientOptions, 'onUnauthorized' | 'onAuthorized' | 'fetchImpl'>
  > &
    Pick<HttpClientOptions, 'onUnauthorized' | 'onAuthorized' | 'fetchImpl'>;
  private active = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(options: HttpClientOptions) {
    this.options = {
      maxConcurrent: DEFAULT_MAX_CONCURRENT,
      maxRetries: 3,
      baseDelayMs: 500,
      maxDelayMs: 30_000,
      timeoutMs: 30_000,
      sleep: defaultSleep,
      random: Math.random,
      ...options,
    };
  }

  get inFlight(): number {
    return this.active;
  }

  async request<T>(req: HttpRequest): Promise<T> {
    const idempotent = req.idempotent ?? req.method !== 'POST';
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.attempt<T>(req, idempotent);
      } catch (error) {
        const retryable =
          error instanceof ApiError &&
          attempt < this.options.maxRetries &&
          (error.kind === 'rate_limited' ||
            (idempotent &&
              (error.kind === 'server' || error.kind === 'network' || error.kind === 'timeout')));
        if (!retryable) throw error;
        await this.options.sleep(
          this.delayFor(attempt, (error as ApiError).retryAfterMs),
          req.signal,
        );
      }
    }
  }

  private delayFor(attempt: number, retryAfterMs: number | undefined): number {
    const { baseDelayMs, maxDelayMs, random } = this.options;
    const exponential = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt);
    const jittered = exponential * (0.5 + random() / 2);
    return Math.min(maxDelayMs, Math.max(jittered, retryAfterMs ?? 0));
  }

  private async acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) throw new ApiError({ kind: 'aborted', message: 'Request aborted' });
    if (this.active >= this.options.maxConcurrent) {
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    } else {
      this.active += 1;
    }
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      const next = this.waiting.shift();
      if (next) next();
      else this.active -= 1;
    };
    if (signal?.aborted) {
      release();
      throw new ApiError({ kind: 'aborted', message: 'Request aborted' });
    }
    return release;
  }

  private buildUrl(req: HttpRequest): string {
    const url = new URL(req.url);
    for (const [key, value] of Object.entries(req.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
    return url.toString();
  }

  private async attempt<T>(req: HttpRequest, idempotent: boolean): Promise<T> {
    const release = await this.acquire(req.signal);
    // Read the token after queueing so a request that waited does not use a stale one.
    const token = this.options.getToken();
    if (!token) {
      release();
      this.options.onUnauthorized?.(undefined);
      throw new ApiError({ kind: 'auth', message: 'No access token', status: 401 });
    }
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.options.timeoutMs);
    const onAbort = () => controller.abort();
    req.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      };
      const init: RequestInit = { method: req.method, headers, signal: controller.signal };
      if (req.body !== undefined) {
        headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(req.body);
      }
      const doFetch = this.options.fetchImpl ?? globalThis.fetch.bind(globalThis);
      let response: Response;
      let text: string;
      try {
        response = await doFetch(this.buildUrl(req), init);
        text = await response.text();
      } catch (error) {
        if (req.signal?.aborted)
          throw new ApiError({ kind: 'aborted', message: 'Request aborted' });
        throw new ApiError({
          kind: timedOut ? 'timeout' : 'network',
          message: timedOut ? 'Request timed out' : 'Network error',
          ambiguous: !idempotent,
          cause: error,
        });
      }
      if (response.ok) {
        this.options.onAuthorized?.(token);
        return this.parseSuccess<T>(text, idempotent);
      }
      throw this.toError(response, text, idempotent, token);
    } finally {
      clearTimeout(timer);
      req.signal?.removeEventListener('abort', onAbort);
      release();
    }
  }

  private parseSuccess<T>(text: string, idempotent: boolean): T {
    if (text.trim() === '') return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch (error) {
      throw new ApiError({
        kind: 'server',
        message: 'Unreadable response',
        ambiguous: !idempotent,
        cause: error,
      });
    }
  }

  private toError(response: Response, text: string, idempotent: boolean, token: string): ApiError {
    const { message, reason } = readErrorDetails(text);
    const kind = kindForStatus(response.status, reason);
    if (kind === 'auth') this.options.onUnauthorized?.(token);
    const retryAfterMs = parseRetryAfter(response.headers.get('Retry-After'));
    return new ApiError({
      kind,
      status: response.status,
      message: message ?? `HTTP ${response.status}`,
      ambiguous: kind === 'server' && !idempotent,
      ...(reason === undefined ? {} : { reason }),
      ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
    });
  }
}
