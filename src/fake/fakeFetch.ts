import { requestFromUrl, type FakeOutcome, type FakeTasksServer } from './fakeTasksServer';

function headersToRecord(headers: HeadersInit | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!headers) return result;
  new Headers(headers).forEach((value, key) => {
    result[key.toLowerCase()] = value;
  });
  return result;
}

export function outcomeToResponse(outcome: FakeOutcome): Response {
  if ('network' in outcome) throw new TypeError('Failed to fetch');
  if ('hang' in outcome) throw new TypeError('Failed to fetch');
  const { status, headers, body } = outcome;
  if (status === 204 || body === undefined) return new Response(null, { status, headers });
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

/** A `fetch` that is served by the in-memory fake Tasks server (fake mode in the browser). */
export function createFakeFetch(server: FakeTasksServer): typeof fetch {
  return async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    const signal = init?.signal ?? undefined;
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const body =
      typeof init?.body === 'string' && init.body !== ''
        ? (JSON.parse(init.body) as unknown)
        : undefined;
    const request = requestFromUrl(method, url, headersToRecord(init?.headers), body);
    const outcome = await server.handle(request, signal ?? undefined);
    return outcomeToResponse(outcome);
  };
}
