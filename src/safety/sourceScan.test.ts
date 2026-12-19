import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GOOGLE_SCOPES, GOOGLE_TASKS_SCOPE } from '../auth/google';

/**
 * Negative-scope checks (spec §11, acceptance 23–25): the shipped source never touches browser
 * persistence, never mentions Drive/Sheets/Calendar/Gmail or `appDataFolder`, and only names the
 * allow-listed hosts. The runtime guards in `src/test/guards.ts` cover behaviour; this covers code.
 */
interface SourceFile {
  path: string;
  text: string;
}

interface Rule {
  pattern: RegExp;
  label: string;
}

const SRC = join(process.cwd(), 'src');

function shippedSource(): SourceFile[] {
  return (readdirSync(SRC, { recursive: true }) as string[])
    .filter(
      (name) =>
        /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) && !name.startsWith(`test${sep}`),
    )
    .map((name) => ({
      path: name.split(sep).join('/'),
      text: readFileSync(join(SRC, name), 'utf8'),
    }));
}

function violations(files: readonly SourceFile[], rules: readonly Rule[]): string[] {
  return files.flatMap((file) =>
    rules
      .filter((rule) => rule.pattern.test(file.text))
      .map((rule) => `${file.path}: ${rule.label}`),
  );
}

// The only documented exception: the Google sign-in cache (one token key, one email-hint key).
const SESSION_CACHE_FILE = 'auth/sessionCache.ts';

const STORAGE_RULES: Rule[] = [
  { pattern: /\blocalStorage\b/, label: 'localStorage' },
  { pattern: /\bsessionStorage\b/, label: 'sessionStorage' },
  { pattern: /\bindexedDB\b|\bIDBFactory\b|\bopenDatabase\b/, label: 'IndexedDB / WebSQL' },
  { pattern: /\bdocument\s*\.\s*cookie\b|\bcookieStore\b/, label: 'cookies' },
  { pattern: /\bcaches\s*\.\s*(open|put|match|keys)\b|\bCacheStorage\b/, label: 'Cache API' },
  { pattern: /\bnavigator\s*\.\s*storage\b/, label: 'StorageManager' },
  { pattern: /\bserviceWorker\b/, label: 'service worker' },
];

const GOOGLE_SCOPE_RULES: Rule[] = [
  { pattern: /drive\.googleapis\.com|googleapis\.com\/auth\/drive/i, label: 'Drive' },
  { pattern: /sheets\.googleapis\.com|googleapis\.com\/auth\/spreadsheets/i, label: 'Sheets' },
  { pattern: /calendar\/v3|googleapis\.com\/auth\/calendar/i, label: 'Calendar' },
  { pattern: /gmail\.googleapis\.com|mail\.google\.com/i, label: 'Gmail' },
  { pattern: /appDataFolder/, label: 'appDataFolder' },
];

const METADATA_RULES: Rule[] = [
  { pattern: /\b(btoa|atob)\s*\(/, label: 'base64 encoding (metadata smuggling)' },
  { pattern: /\bBuffer\s*\.\s*from\b/, label: 'Buffer encoding (metadata smuggling)' },
];

const TRANSPORT_RULES: Rule[] = [
  { pattern: /\bnew\s+WebSocket\b/, label: 'WebSocket' },
  { pattern: /\bnew\s+EventSource\b/, label: 'EventSource' },
  { pattern: /\bXMLHttpRequest\b/, label: 'XMLHttpRequest' },
  { pattern: /\bsendBeacon\b/, label: 'sendBeacon' },
];

const ALLOWED_HOSTS = new Set([
  'tasks.googleapis.com',
  'www.googleapis.com',
  'accounts.google.com',
  'graph.microsoft.com',
  'login.microsoftonline.com',
]);

const FETCH_OWNERS = ['api/http.ts', 'auth/google.ts', 'import/graphClient.ts', 'services.ts'];

function hostsIn(text: string): string[] {
  return [...text.matchAll(/https?:\/\/([A-Za-z0-9.-]+)/g)].map((match) => match[1] as string);
}

describe('shipped source stays inside the product scope', () => {
  const files = shippedSource();

  it('finds the source it is supposed to scan', () => {
    expect(files.length).toBeGreaterThan(40);
    expect(files.map((file) => file.path)).toEqual(
      expect.arrayContaining(['main.tsx', 'api/http.ts', 'import/runner.ts', 'fake/index.ts']),
    );
    expect(files.some((file) => file.path.startsWith('test/'))).toBe(false);
  });

  it('never uses browser persistence outside the documented sign-in cache', () => {
    const others = files.filter((file) => file.path !== SESSION_CACHE_FILE);
    expect(violations(others, STORAGE_RULES)).toEqual([]);
    // Even the cache module may only touch web storage, nothing else persistent.
    const cache = files.filter((file) => file.path === SESSION_CACHE_FILE);
    expect(cache).toHaveLength(1);
    expect(
      violations(
        cache,
        STORAGE_RULES.filter((rule) => !/^(local|session)Storage$/.test(rule.label)),
      ),
    ).toEqual([]);
  });

  it('keeps the sign-in cache to exactly one session key and one local hint key', () => {
    const cache = files.find((file) => file.path === SESSION_CACHE_FILE)?.text ?? '';
    expect([...cache.matchAll(/'(alttodo\.[A-Za-z.]+)'/g)].map((match) => match[1])).toEqual([
      'alttodo.google.token',
      'alttodo.google.hint',
    ]);
    // No other module may name the keys or reach for Storage methods directly.
    const others = files.filter((file) => file.path !== SESSION_CACHE_FILE);
    expect(others.filter((file) => /alttodo\.google\./.test(file.text))).toEqual([]);
    expect(others.filter((file) => /\.(setItem|getItem|removeItem)\s*\(/.test(file.text))).toEqual(
      [],
    );
  });

  it('never references Drive, Sheets, Calendar, Gmail or appDataFolder', () => {
    expect(violations(files, GOOGLE_SCOPE_RULES)).toEqual([]);
  });

  it('never encodes metadata into titles or notes', () => {
    expect(violations(files, METADATA_RULES)).toEqual([]);
  });

  it('defines exactly two title markers, each in its own domain module (⭐ tasks, 🔄 lists)', () => {
    const definedOutside = (pattern: RegExp, allowed: readonly string[]) =>
      files
        .filter((file) => pattern.test(file.text))
        .map((file) => file.path)
        .filter((path) => !allowed.some((prefix) => path.startsWith(prefix)));
    // Catalogues explain the markers to the user and the fake backend seeds sample data.
    expect(definedOutside(/🔄|\\u\{1F504\}/u, ['domain/listMarker.ts', 'i18n/', 'fake/'])).toEqual(
      [],
    );
    expect(definedOutside(/⭐|\\u\{?2B50\}?/u, ['domain/title.ts', 'i18n/', 'fake/'])).toEqual([]);
    const defined = files.filter((file) => /export const (STAR|IMPORTED_MARKER) =/.test(file.text));
    expect(defined.map((file) => file.path).sort()).toEqual([
      'domain/listMarker.ts',
      'domain/title.ts',
    ]);
  });

  it('requests exactly the Tasks scope plus the identity scopes', () => {
    expect(GOOGLE_TASKS_SCOPE).toBe('https://www.googleapis.com/auth/tasks');
    expect(GOOGLE_SCOPES.split(' ')).toEqual([GOOGLE_TASKS_SCOPE, 'openid', 'email', 'profile']);
    const named = files.flatMap((file) =>
      [...file.text.matchAll(/googleapis\.com\/auth\/[A-Za-z._-]+/g)].map((match) => match[0]),
    );
    expect(new Set(named)).toEqual(new Set(['googleapis.com/auth/tasks']));
  });

  it('only names allow-listed hosts', () => {
    const named = new Set(files.flatMap((file) => hostsIn(file.text)));
    expect([...named].filter((host) => !ALLOWED_HOSTS.has(host))).toEqual([]);
    expect(named.size).toBeGreaterThan(0);
  });

  it('has no custom-backend transports and only four modules that call fetch', () => {
    expect(violations(files, TRANSPORT_RULES)).toEqual([]);
    const callers = files
      .filter((file) => /\bfetch\s*\(|\.fetch\.bind\(/.test(file.text))
      .map((file) => file.path)
      .filter((path) => !path.startsWith('fake/'))
      .sort();
    expect(callers).toEqual([...FETCH_OWNERS].sort());
  });
});

describe('the scanner itself', () => {
  it('flags each kind of violation it is meant to catch', () => {
    const sample = (text: string): SourceFile[] => [{ path: 'x.ts', text }];
    expect(violations(sample("window.localStorage.setItem('a','b')"), STORAGE_RULES)).toHaveLength(
      1,
    );
    expect(violations(sample("sessionStorage.getItem('a')"), STORAGE_RULES)).toHaveLength(1);
    expect(violations(sample('indexedDB.open("x")'), STORAGE_RULES)).toHaveLength(1);
    expect(violations(sample("document.cookie = 'a=b'"), STORAGE_RULES)).toHaveLength(1);
    expect(violations(sample("await caches.open('v1')"), STORAGE_RULES)).toHaveLength(1);
    expect(violations(sample("cacheLocation: 'memoryStorage'"), STORAGE_RULES)).toEqual([]);
    expect(
      violations(sample("'https://www.googleapis.com/auth/drive.file'"), GOOGLE_SCOPE_RULES),
    ).toHaveLength(1);
    expect(violations(sample("spaces: 'appDataFolder'"), GOOGLE_SCOPE_RULES)).toHaveLength(1);
    expect(violations(sample('btoa(JSON.stringify(meta))'), METADATA_RULES)).toHaveLength(1);
    expect(violations(sample('new WebSocket(url)'), TRANSPORT_RULES)).toHaveLength(1);
    expect(hostsIn('fetch("https://evil.example/x"); http://localhost:5173/')).toEqual([
      'evil.example',
      'localhost',
    ]);
  });
});
