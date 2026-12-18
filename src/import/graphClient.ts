import type { GraphChecklistItem, GraphTodoList, GraphTodoTask } from './graphTypes';

export const GRAPH_ORIGIN = 'https://graph.microsoft.com';
const GRAPH_BASE = `${GRAPH_ORIGIN}/v1.0`;

export type GraphErrorKind =
  | 'auth'
  | 'forbidden'
  | 'not_found'
  | 'bad_request'
  | 'rate_limited'
  | 'server'
  | 'network'
  | 'timeout'
  | 'aborted'
  | 'invalid_response';

export class GraphError extends Error {
  constructor(
    readonly kind: GraphErrorKind,
    readonly status?: number,
    message?: string,
  ) {
    super(message ?? (status ? `${kind} (${status})` : kind));
    this.name = 'GraphError';
  }
}

export const isGraphError = (value: unknown): value is GraphError => value instanceof GraphError;

export interface GraphClientOptions {
  getToken: () => string | Promise<string>;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  timeoutMs?: number;
  maxAttempts?: number;
  /** A `Retry-After` longer than this is not waited for; the request fails as rate limited. */
  maxRetryDelayMs?: number;
}

const MAX_PAGES = 500;

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new GraphError('aborted'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new GraphError('aborted'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** `Retry-After` is either a number of seconds or an HTTP date. */
export function parseRetryAfter(value: string | null, now: number = Date.now()): number | null {
  if (value === null) return null;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const date = Date.parse(trimmed);
  return Number.isNaN(date) ? null : Math.max(0, date - now);
}

function statusToKind(status: number): GraphErrorKind {
  if (status === 401) return 'auth';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 429) return 'rate_limited';
  if (status >= 500) return 'server';
  return 'bad_request';
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Read-only client for the few Microsoft Graph To Do endpoints the importer needs. */
export class GraphClient {
  private readonly getToken: () => string | Promise<string>;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly timeoutMs: number;
  private readonly maxAttempts: number;
  private readonly maxRetryDelayMs: number;

  constructor(options: GraphClientOptions) {
    this.getToken = options.getToken;
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.sleep = options.sleep ?? defaultSleep;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.maxAttempts = options.maxAttempts ?? 5;
    this.maxRetryDelayMs = options.maxRetryDelayMs ?? 60_000;
  }

  async getLists(signal?: AbortSignal): Promise<GraphTodoList[]> {
    return this.getAll<GraphTodoList>(`${GRAPH_BASE}/me/todo/lists`, signal);
  }

  async getTasks(listId: string, signal?: AbortSignal): Promise<GraphTodoTask[]> {
    const base = `${GRAPH_BASE}/me/todo/lists/${encodeURIComponent(listId)}/tasks`;
    try {
      return await this.getAll<GraphTodoTask>(`${base}?$expand=checklistItems&$top=100`, signal);
    } catch (error) {
      // Some accounts reject `$expand`; fall back to reading the steps task by task.
      const unsupported =
        error instanceof GraphError && (error.status === 400 || error.status === 501);
      if (!unsupported) throw error;
    }
    const tasks = await this.getAll<GraphTodoTask>(`${base}?$top=100`, signal);
    for (const task of tasks) {
      task.checklistItems = await this.getAll<GraphChecklistItem>(
        `${base}/${encodeURIComponent(task.id)}/checklistItems`,
        signal,
      );
    }
    return tasks;
  }

  private async getAll<T extends { id?: string }>(
    firstUrl: string,
    signal?: AbortSignal,
  ): Promise<T[]> {
    const items: T[] = [];
    let url: string | undefined = firstUrl;
    for (let page = 0; url !== undefined; page += 1) {
      if (page >= MAX_PAGES) throw new GraphError('invalid_response', undefined, 'too many pages');
      const body = await this.getJson(url, signal);
      const value = body['value'];
      if (!Array.isArray(value) || !value.every(isRecord)) {
        throw new GraphError('invalid_response', undefined, 'unexpected collection');
      }
      items.push(...(value as T[]));
      const next = body['@odata.nextLink'];
      url = typeof next === 'string' ? this.checkedNextLink(next) : undefined;
    }
    return items;
  }

  /** The bearer token must never be sent anywhere but Microsoft Graph. */
  private checkedNextLink(link: string): string {
    let parsed: URL;
    try {
      parsed = new URL(link);
    } catch {
      throw new GraphError('invalid_response', undefined, 'malformed nextLink');
    }
    if (parsed.origin !== GRAPH_ORIGIN) {
      throw new GraphError('invalid_response', undefined, 'nextLink points to another host');
    }
    return parsed.href;
  }

  private async getJson(url: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
    for (let attempt = 1; ; attempt += 1) {
      const response = await this.fetchOnce(url, signal);
      if (response.ok) {
        let body: unknown;
        try {
          body = await response.json();
        } catch {
          throw new GraphError('invalid_response', response.status, 'not JSON');
        }
        if (!isRecord(body)) throw new GraphError('invalid_response', response.status);
        return body;
      }
      const retryable = response.status === 429 || response.status === 503;
      if (retryable) {
        const advised = parseRetryAfter(response.headers.get('Retry-After'));
        const delay = advised ?? Math.min(2 ** (attempt - 1) * 1000, this.maxRetryDelayMs);
        if (attempt < this.maxAttempts && delay <= this.maxRetryDelayMs) {
          await this.sleep(delay, signal);
          continue;
        }
      }
      throw new GraphError(statusToKind(response.status), response.status);
    }
  }

  private async fetchOnce(url: string, signal?: AbortSignal): Promise<Response> {
    if (signal?.aborted) throw new GraphError('aborted');
    const token = await this.getToken();
    if (signal?.aborted) throw new GraphError('aborted');
    const controller = new AbortController();
    let timedOut = false;
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);
    try {
      return await this.fetchImpl(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        signal: controller.signal,
      });
    } catch {
      if (signal?.aborted) throw new GraphError('aborted');
      throw new GraphError(timedOut ? 'timeout' : 'network');
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }
}
