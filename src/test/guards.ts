import { expect } from 'vitest';
import { HINT_KEY, TOKEN_KEY, isValidEmail, parseStoredToken } from '../auth/sessionCache';

/**
 * Negative-scope tooling (spec §11, tests 23 and 25). Installed once for the whole suite:
 * every network request, storage write, cookie write, IndexedDB and Cache API use is recorded,
 * and the global `afterEach` in `setup.ts` fails the test that caused a violation.
 */

export const GOOGLE_HOSTS: readonly string[] = [
  'tasks.googleapis.com',
  'www.googleapis.com',
  'accounts.google.com',
];
export const MICROSOFT_HOSTS: readonly string[] = [
  'graph.microsoft.com',
  'login.microsoftonline.com',
  'login.live.com',
];

export interface NetworkRecord {
  url: string;
  host: string;
  via: string;
  microsoftAllowed: boolean;
}

const networkLog: NetworkRecord[] = [];
const storageWrites: string[] = [];
const allowedStorageWrites: string[] = [];
let microsoftAllowed = false;

/**
 * The only Web Storage writes the app may ever make (spec §1 principle 6): the Google token record
 * in sessionStorage and the bare email hint in localStorage, each with a strictly valid shape.
 * Removing those two keys is allowed; `clear()` and every other key or value are violations.
 */
function isAllowedStorageWrite(
  storage: Storage,
  method: 'setItem' | 'removeItem' | 'clear',
  args: unknown[],
): boolean {
  const key = args[0];
  if (method === 'clear') return false;
  if (storage === window.sessionStorage && key === TOKEN_KEY) {
    return method === 'removeItem' || parseStoredToken(String(args[1])) !== undefined;
  }
  if (storage === window.localStorage && key === HINT_KEY) {
    return method === 'removeItem' || isValidEmail(args[1]);
  }
  return false;
}

/** Whitelisted writes recorded so far (they are not violations, but tests may assert on them). */
export function getAllowedStorageWrites(): readonly string[] {
  return allowedStorageWrites;
}

/** Microsoft hosts may be contacted only inside the import wizard after sign-in starts (§9.2). */
export function setMicrosoftAllowed(value: boolean): void {
  microsoftAllowed = value;
}

export function getNetworkLog(): readonly NetworkRecord[] {
  return networkLog;
}

export function getStorageWrites(): readonly string[] {
  return storageWrites;
}

export function resetGuardLogs(): void {
  networkLog.length = 0;
  storageWrites.length = 0;
  allowedStorageWrites.length = 0;
  microsoftAllowed = false;
}

function hostOf(input: string): string {
  try {
    return new URL(input, 'http://app.invalid/').host;
  } catch {
    return input;
  }
}

function record(url: string, via: string): void {
  networkLog.push({ url, host: hostOf(url), via, microsoftAllowed });
}

export function isAllowedHost(host: string, allowMicrosoft: boolean): boolean {
  return GOOGLE_HOSTS.includes(host) || (allowMicrosoft && MICROSOFT_HOSTS.includes(host));
}

export function collectViolations(): string[] {
  const violations: string[] = [];
  for (const entry of networkLog) {
    if (!isAllowedHost(entry.host, entry.microsoftAllowed)) {
      violations.push(`network: ${entry.via} ${entry.url}`);
    }
  }
  for (const write of storageWrites) violations.push(`storage: ${write}`);
  return violations;
}

let installed = false;

function defineGlobal(name: string, value: unknown): void {
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}

export function installGuards(): void {
  if (installed) return;
  installed = true;

  const originalFetch = globalThis.fetch;
  globalThis.fetch = function guardedFetch(input: RequestInfo | URL, init?: RequestInit) {
    const url = input instanceof Request ? input.url : String(input);
    record(url, 'fetch');
    return originalFetch.call(globalThis, input, init);
  } as typeof fetch;

  const originalOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function guardedOpen(
    this: XMLHttpRequest,
    method: string,
    url: string | URL,
    ...rest: unknown[]
  ) {
    record(String(url), 'xhr');
    return (originalOpen as (...args: unknown[]) => void).call(this, method, url, ...rest);
  } as typeof XMLHttpRequest.prototype.open;

  const OriginalWebSocket = globalThis.WebSocket;
  if (OriginalWebSocket) {
    defineGlobal(
      'WebSocket',
      new Proxy(OriginalWebSocket, {
        construct(target, args: [string | URL, (string | string[])?]) {
          record(String(args[0]), 'websocket');
          return Reflect.construct(target, args) as WebSocket;
        },
      }),
    );
  }

  const OriginalEventSource = (globalThis as { EventSource?: typeof EventSource }).EventSource;
  if (OriginalEventSource) {
    defineGlobal(
      'EventSource',
      new Proxy(OriginalEventSource, {
        construct(target, args: [string | URL, EventSourceInit?]) {
          record(String(args[0]), 'eventsource');
          return Reflect.construct(target, args) as EventSource;
        },
      }),
    );
  }

  if (typeof navigator !== 'undefined') {
    Object.defineProperty(navigator, 'sendBeacon', {
      configurable: true,
      value: (url: string | URL) => {
        record(String(url), 'beacon');
        return true;
      },
    });
  }

  const storageProto = Storage.prototype;
  for (const method of ['setItem', 'removeItem', 'clear'] as const) {
    const original = storageProto[method] as (...args: unknown[]) => void;
    Object.defineProperty(storageProto, method, {
      configurable: true,
      writable: true,
      value: function guardedStorage(this: Storage, ...args: unknown[]) {
        const description = `${method}(${args.map(String).join(', ')})`;
        if (isAllowedStorageWrite(this, method, args)) allowedStorageWrites.push(description);
        else storageWrites.push(description);
        return original.apply(this, args);
      },
    });
  }

  const cookieDescriptor = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie');
  if (cookieDescriptor?.get && cookieDescriptor.set) {
    const { get, set } = cookieDescriptor;
    Object.defineProperty(Document.prototype, 'cookie', {
      configurable: true,
      get() {
        return get.call(this) as string;
      },
      set(value: string) {
        storageWrites.push(`document.cookie = ${value}`);
        set.call(this, value);
      },
    });
  }

  const trap = (name: string) =>
    new Proxy(
      {},
      {
        get(_target, property) {
          storageWrites.push(`${name}.${String(property)} accessed`);
          return undefined;
        },
      },
    );
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: trap('indexedDB') });
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: trap('caches') });
}

export function expectNoViolations(): void {
  const violations = collectViolations();
  resetGuardLogs();
  expect(violations, 'negative-scope violations').toEqual([]);
}
