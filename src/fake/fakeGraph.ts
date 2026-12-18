import type { GraphListWithTasks } from '../import/graphTypes';

export interface GraphFault {
  match?: (url: URL) => boolean;
  status: number;
  headers?: Record<string, string>;
  /** Number of matching requests to fail; defaults to 1. */
  times?: number;
}

export interface GraphOutcome {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

export interface RecordedGraphRequest {
  url: string;
  authorization: string | null;
}

const PREFIX = '/v1.0';

const failure = (status: number): GraphOutcome => ({
  status,
  headers: {},
  body: { error: { code: 'error', message: `status ${status}` } },
});

/** Sample Microsoft To Do data for the fake-mode demo and tests. */
export function sampleGraphData(): GraphListWithTasks[] {
  return [
    {
      list: { id: 'gl-tasks', displayName: 'Tasks', wellknownListName: 'defaultList' },
      tasks: [
        {
          id: 'gt-holiday',
          title: 'Plan the summer holiday',
          importance: 'high',
          status: 'notStarted',
          body: { content: 'Book flights\nCheck passports', contentType: 'text' },
          dueDateTime: { dateTime: '2026-06-12T00:00:00.0000000', timeZone: 'UTC' },
          checklistItems: [
            { id: 'gs-1', displayName: 'Compare flights', isChecked: false },
            { id: 'gs-2', displayName: 'Book the hotel', isChecked: true },
          ],
        },
        {
          id: 'gt-rent',
          title: 'Pay the rent',
          importance: 'normal',
          status: 'notStarted',
          isReminderOn: true,
          reminderDateTime: { dateTime: '2026-05-01T08:00:00.0000000', timeZone: 'UTC' },
          recurrence: { pattern: { type: 'daily', interval: 1 } },
          dueDateTime: { dateTime: '2026-05-01T00:00:00.0000000', timeZone: 'UTC' },
        },
        {
          id: 'gt-old',
          title: 'Renew the library card',
          importance: 'normal',
          status: 'completed',
          completedDateTime: { dateTime: '2026-03-02T10:00:00.0000000', timeZone: 'UTC' },
          body: { content: '<p>Done <b>already</b></p>', contentType: 'html' },
        },
      ],
    },
    {
      list: { id: 'gl-groceries', displayName: 'Groceries', wellknownListName: 'none' },
      tasks: [
        { id: 'gt-milk', title: 'Milk', importance: 'normal', status: 'notStarted' },
        {
          id: 'gt-eggs',
          title: 'Eggs',
          importance: 'normal',
          status: 'notStarted',
          categories: ['Blue category'],
        },
        { id: 'gt-bread', title: 'לחם', importance: 'normal', status: 'notStarted' },
      ],
    },
    {
      list: { id: 'gl-flagged', displayName: 'Flagged email', wellknownListName: 'flaggedEmails' },
      tasks: [
        { id: 'gt-reply', title: 'Reply to Sam', importance: 'normal', status: 'notStarted' },
      ],
    },
  ];
}

/**
 * In-memory stand-in for the part of Microsoft Graph the importer reads. Served either through
 * `fetch` (fake mode in the browser) or through MSW (tests).
 */
export class FakeGraphServer {
  readonly requests: RecordedGraphRequest[] = [];
  lists: GraphListWithTasks[];
  /** Largest page the server returns, to exercise `@odata.nextLink` paging. */
  pageSize = 100;
  /** When false, `$expand=checklistItems` is answered with 400. */
  expandSupported = true;
  private readonly tokens = new Set<string>();
  private faults: (GraphFault & { remaining: number })[] = [];
  private counter = 0;

  constructor(lists: GraphListWithTasks[] = sampleGraphData()) {
    this.lists = lists;
  }

  issueToken(): string {
    this.counter += 1;
    const token = `fake-ms-token-${this.counter}`;
    this.tokens.add(token);
    return token;
  }

  revokeToken(token: string): void {
    this.tokens.delete(token);
  }

  fail(fault: GraphFault): void {
    this.faults.push({ ...fault, remaining: fault.times ?? 1 });
  }

  clearFaults(): void {
    this.faults = [];
  }

  handle(url: string, authorization: string | null): GraphOutcome {
    this.requests.push({ url, authorization });
    const token = authorization?.replace(/^Bearer /, '');
    if (!token || !this.tokens.has(token)) return failure(401);
    const parsed = new URL(url);
    for (const fault of this.faults) {
      if (fault.remaining > 0 && (fault.match?.(parsed) ?? true)) {
        fault.remaining -= 1;
        return { status: fault.status, headers: fault.headers ?? {}, body: { error: {} } };
      }
    }
    const path = parsed.pathname.startsWith(PREFIX) ? parsed.pathname.slice(PREFIX.length) : '';
    if (path === '/me/todo/lists')
      return this.page(
        parsed,
        this.lists.map((entry) => entry.list),
      );

    const match = /^\/me\/todo\/lists\/([^/]+)\/tasks(?:\/([^/]+)\/checklistItems)?$/.exec(path);
    const entry = match && this.lists.find((l) => l.list.id === decodeURIComponent(match[1] ?? ''));
    if (!match || !entry) return failure(404);
    if (match[2] !== undefined) {
      const task = entry.tasks.find((t) => t.id === decodeURIComponent(match[2] ?? ''));
      return task ? this.page(parsed, task.checklistItems ?? []) : failure(404);
    }
    const expand = parsed.searchParams.get('$expand') === 'checklistItems';
    if (expand && !this.expandSupported) return failure(400);
    return this.page(
      parsed,
      entry.tasks.map(({ checklistItems, ...rest }) =>
        expand ? { ...rest, checklistItems } : rest,
      ),
    );
  }

  private page(url: URL, items: unknown[]): GraphOutcome {
    const skip = Number(url.searchParams.get('$skiptoken') ?? 0);
    const requested = Number(url.searchParams.get('$top')) || this.pageSize;
    const size = Math.min(requested, this.pageSize);
    const body: Record<string, unknown> = { value: items.slice(skip, skip + size) };
    if (skip + size < items.length) {
      const next = new URL(url.href);
      next.searchParams.set('$skiptoken', String(skip + size));
      body['@odata.nextLink'] = next.href;
    }
    return { status: 200, headers: {}, body };
  }

  /** A `fetch` served by this server (fake mode in the browser). */
  readonly fetch: typeof fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (init?.signal?.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
    const authorization = new Headers(init?.headers).get('Authorization');
    const { status, headers, body } = this.handle(url, authorization);
    return Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json', ...headers },
      }),
    );
  };
}
