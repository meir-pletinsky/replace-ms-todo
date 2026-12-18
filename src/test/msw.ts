import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { requestFromUrl, type FakeTasksServer } from '../fake/fakeTasksServer';
import type { FakeGraphServer } from '../fake/fakeGraph';

/** Shared MSW server. Handlers added with `use()` are reset after every test. */
export const mswServer = setupServer();

function headersRecord(headers: Headers): Record<string, string> {
  const record: Record<string, string> = {};
  headers.forEach((value, key) => {
    record[key.toLowerCase()] = value;
  });
  return record;
}

/** Route the Google Tasks and userinfo endpoints to a `FakeTasksServer` instance. */
export function routeToFakeGoogle(fake: FakeTasksServer): void {
  const handler = async ({ request }: { request: Request }) => {
    const text = await request.text();
    const body = text === '' ? undefined : (JSON.parse(text) as unknown);
    let outcome;
    try {
      outcome = await fake.handle(
        requestFromUrl(request.method, request.url, headersRecord(request.headers), body),
        request.signal,
      );
    } catch {
      return HttpResponse.error();
    }
    if ('network' in outcome || 'hang' in outcome) return HttpResponse.error();
    if (outcome.status === 204 || outcome.body === undefined) {
      return new HttpResponse(null, { status: outcome.status, headers: outcome.headers });
    }
    return HttpResponse.json(outcome.body as Record<string, unknown>, {
      status: outcome.status,
      headers: outcome.headers,
    });
  };
  mswServer.use(
    http.all('https://tasks.googleapis.com/tasks/v1/*', handler),
    http.get('https://www.googleapis.com/oauth2/v3/userinfo', handler),
  );
}

/** Route Microsoft Graph requests to a `FakeGraphServer` instance. */
export function routeToFakeGraph(graph: FakeGraphServer): void {
  mswServer.use(
    http.get('https://graph.microsoft.com/v1.0/*', ({ request }) => {
      const outcome = graph.handle(request.url, request.headers.get('Authorization'));
      return HttpResponse.json(outcome.body as Record<string, unknown>, {
        status: outcome.status,
        headers: outcome.headers,
      });
    }),
  );
}

export { http, HttpResponse };
