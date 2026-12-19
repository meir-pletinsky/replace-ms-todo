import { describe, expect, it } from 'vitest';
import { memoryCache } from '../test/memoryStorage';
import {
  HINT_KEY,
  MIN_VALID_MS,
  SessionCache,
  TOKEN_KEY,
  isValidEmail,
  parseStoredToken,
  type StoredToken,
} from './sessionCache';

const SCOPE = 'https://www.googleapis.com/auth/tasks openid email profile';
const REQUIRED = 'https://www.googleapis.com/auth/tasks';
const NOW = 1_800_000_000_000;

function token(overrides: Partial<StoredToken> = {}): StoredToken {
  return {
    accessToken: 'ya29.a0-token_value',
    expiresAt: NOW + 3_000_000,
    scope: SCOPE,
    email: 'ann@example.test',
    ...overrides,
  };
}

function setup() {
  return memoryCache(() => NOW);
}

describe('SessionCache token', () => {
  it('round-trips a valid token through sessionStorage under a single key', () => {
    const { cache, session, local } = setup();
    cache.writeToken(token());
    expect([...session.data.keys()]).toEqual([TOKEN_KEY]);
    expect(local.data.size).toBe(0);
    expect(JSON.parse(session.data.get(TOKEN_KEY) ?? '')).toEqual(token());
    expect(cache.readToken(REQUIRED)).toEqual(token());
  });

  it('accepts a token that is valid for exactly the minimum and rejects one a millisecond short', () => {
    const a = setup();
    a.cache.writeToken(token({ expiresAt: NOW + MIN_VALID_MS }));
    expect(a.cache.readToken(REQUIRED)).toBeDefined();
    const b = setup();
    b.cache.writeToken(token({ expiresAt: NOW + MIN_VALID_MS - 1 }));
    expect(b.cache.readToken(REQUIRED)).toBeUndefined();
    expect(b.session.data.size).toBe(0);
  });

  it.each([
    ['expired', token({ expiresAt: NOW - 1 })],
    ['near expiry', token({ expiresAt: NOW + 60_000 })],
    ['missing the tasks scope', token({ scope: 'openid email profile' })],
    [
      'with only a scope that merely contains the tasks URL',
      token({ scope: `${REQUIRED}.readonly` }),
    ],
  ])('drops a %s token and removes it from storage', (_name, stored) => {
    const { cache, session } = setup();
    session.setItem(TOKEN_KEY, JSON.stringify(stored));
    expect(cache.readToken(REQUIRED)).toBeUndefined();
    expect(session.data.has(TOKEN_KEY)).toBe(false);
  });

  it.each([
    ['not JSON', '{nope'],
    ['an array', '[]'],
    ['null', 'null'],
    ['a string', '"x"'],
    ['an extra field', JSON.stringify({ ...token(), refreshToken: 'r' })],
    ['a missing field', JSON.stringify({ accessToken: 'a', expiresAt: NOW + 9e6, scope: SCOPE })],
    ['a numeric token', JSON.stringify({ ...token(), accessToken: 5 })],
    ['a token with whitespace', JSON.stringify(token({ accessToken: 'a b' }))],
    ['an empty token', JSON.stringify(token({ accessToken: '' }))],
    ['a string expiry', JSON.stringify({ ...token(), expiresAt: String(NOW + 9e6) })],
    ['a fractional expiry', JSON.stringify(token({ expiresAt: NOW + 9e6 + 0.5 }))],
    ['a negative expiry', JSON.stringify(token({ expiresAt: -5 }))],
    ['a non-string scope', JSON.stringify({ ...token(), scope: [REQUIRED] })],
    ['a non-email address', JSON.stringify(token({ email: 'not-an-email' }))],
    ['an oversized token', JSON.stringify(token({ accessToken: 'x'.repeat(3000) }))],
    ['an oversized payload', ' '.repeat(5000) + JSON.stringify(token())],
  ])('rejects %s', (_name, raw) => {
    const { cache, session } = setup();
    session.setItem(TOKEN_KEY, raw);
    expect(cache.readToken(REQUIRED)).toBeUndefined();
    expect(session.data.has(TOKEN_KEY)).toBe(false);
  });

  it('refuses to write a record that would not pass validation and clears any older one', () => {
    const { cache, session } = setup();
    cache.writeToken(token());
    cache.writeToken(token({ accessToken: 'has space' }));
    expect(session.data.has(TOKEN_KEY)).toBe(false);
  });

  it('only ever writes the four known fields', () => {
    const { cache, session } = setup();
    cache.writeToken({ ...token(), refreshToken: 'secret', extra: 1 } as StoredToken);
    expect(Object.keys(JSON.parse(session.data.get(TOKEN_KEY) ?? '{}')).sort()).toEqual([
      'accessToken',
      'email',
      'expiresAt',
      'scope',
    ]);
  });

  it('reports nothing for an empty store', () => {
    expect(setup().cache.readToken(REQUIRED)).toBeUndefined();
  });
});

describe('SessionCache hint', () => {
  it('stores only the bare email in localStorage under a single key', () => {
    const { cache, session, local } = setup();
    cache.writeHint('ann@example.test');
    expect([...local.data.entries()]).toEqual([[HINT_KEY, 'ann@example.test']]);
    expect(session.data.size).toBe(0);
    expect(cache.readHint()).toBe('ann@example.test');
  });

  it.each(['', 'nope', 'a@b@c', 'a b@c.d', '<x>@y.z', `${'a'.repeat(400)}@x.test`, 'a@b\n.test'])(
    'rejects and removes an invalid hint %j',
    (value) => {
      const { cache, local } = setup();
      local.setItem(HINT_KEY, value);
      expect(cache.readHint()).toBeUndefined();
      expect(local.data.has(HINT_KEY)).toBe(false);
    },
  );

  it('does not write an invalid email and drops the previous hint', () => {
    const { cache, local } = setup();
    cache.writeHint('ann@example.test');
    cache.writeHint('bogus');
    expect(local.data.size).toBe(0);
  });

  it('validates emails', () => {
    expect(isValidEmail('ann@example.test')).toBe(true);
    expect(isValidEmail('ann+tag@sub.example.test')).toBe(true);
    expect(isValidEmail(undefined)).toBe(false);
    expect(isValidEmail(42)).toBe(false);
  });
});

describe('SessionCache clear and failing storage', () => {
  it('clear removes both keys and touches nothing else', () => {
    const { cache, session, local } = setup();
    session.setItem('other', 'x');
    local.setItem('other', 'y');
    cache.writeToken(token());
    cache.writeHint('ann@example.test');
    cache.clear();
    expect([...session.data.keys()]).toEqual(['other']);
    expect([...local.data.keys()]).toEqual(['other']);
  });

  it('degrades to a no-op when storage is missing', () => {
    const cache = new SessionCache({ session: () => undefined, local: () => undefined });
    cache.writeToken(token());
    cache.writeHint('ann@example.test');
    expect(cache.readToken(REQUIRED)).toBeUndefined();
    expect(cache.readHint()).toBeUndefined();
    expect(() => cache.clear()).not.toThrow();
  });

  it('never throws when every storage operation throws', () => {
    const boom = (): never => {
      throw new DOMException('denied', 'SecurityError');
    };
    const hostile = {
      getItem: boom,
      setItem: boom,
      removeItem: boom,
      clear: boom,
    } as unknown as Storage;
    const cache = new SessionCache({ session: () => hostile, local: () => hostile });
    expect(() => {
      cache.writeToken(token());
      cache.writeHint('ann@example.test');
      cache.readToken(REQUIRED);
      cache.readHint();
      cache.clear();
    }).not.toThrow();
  });

  it('never throws when merely obtaining the storage throws', () => {
    const cache = new SessionCache({
      session: () => boom(),
      local: () => boom(),
    });
    expect(cache.readHint()).toBeUndefined();
    expect(cache.readToken(REQUIRED)).toBeUndefined();
    expect(() => {
      cache.writeHint('ann@example.test');
      cache.clear();
    }).not.toThrow();
  });

  it('uses the window storages by default', () => {
    const cache = new SessionCache();
    cache.writeHint('ann@example.test');
    cache.writeToken({ ...token(), expiresAt: Date.now() + 3_000_000 });
    expect(window.localStorage.getItem(HINT_KEY)).toBe('ann@example.test');
    expect(cache.readToken(REQUIRED)?.email).toBe('ann@example.test');
    cache.clear();
    expect(window.localStorage.getItem(HINT_KEY)).toBeNull();
    expect(window.sessionStorage.getItem(TOKEN_KEY)).toBeNull();
  });
});

describe('parseStoredToken', () => {
  it('returns undefined for malformed JSON and the record for a valid one', () => {
    expect(parseStoredToken('{')).toBeUndefined();
    expect(parseStoredToken(JSON.stringify(token()))).toEqual(token());
  });
});

function boom(): never {
  throw new Error('storage disabled');
}
