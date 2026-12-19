import { afterEach, describe, expect, it, vi } from 'vitest';
import { memoryCache } from '../test/memoryStorage';
import {
  EXPIRY_MARGIN_MS,
  GOOGLE_SCOPES,
  GOOGLE_TASKS_SCOPE,
  GoogleAuthController,
  type GoogleOAuth2,
} from './google';
import { HINT_KEY, SessionCache, TOKEN_KEY, type StoredToken } from './sessionCache';
import type { AuthUser } from './types';

const NOW = 1_800_000_000_000;
const SCOPE = `${GOOGLE_TASKS_SCOPE} openid email profile`;
const ANN: AuthUser = { sub: 'sub-1', email: 'ann@example.test', name: 'Ann' };
const BOB: AuthUser = { sub: 'sub-2', email: 'bob@example.test', name: 'Bob' };

function stored(overrides: Partial<StoredToken> = {}): StoredToken {
  return {
    accessToken: 'stored-tok',
    expiresAt: NOW + 30 * 60_000,
    scope: SCOPE,
    email: 'ann@example.test',
    ...overrides,
  };
}

interface TokenResponse {
  access_token?: string;
  expires_in?: number | string;
  scope?: string;
  error?: string;
}

interface Options {
  clientId?: string;
  /** A record, or raw text to simulate corrupt storage. */
  token?: StoredToken | string;
  hint?: string;
  userinfo?: (token: string) => Promise<Response>;
  cache?: SessionCache;
}

function setup(options: Options = {}) {
  const store = memoryCache(() => NOW);
  if (options.token !== undefined) {
    const raw = typeof options.token === 'string' ? options.token : JSON.stringify(options.token);
    store.session.setItem(TOKEN_KEY, raw);
  }
  if (options.hint !== undefined) store.local.setItem(HINT_KEY, options.hint);

  const requests: { prompt?: string; login_hint?: string }[] = [];
  const revoked: string[] = [];
  let callback: (response: TokenResponse) => void = () => undefined;
  let errorCallback: (error: { type?: string }) => void = () => undefined;
  const oauth2: GoogleOAuth2 = {
    initTokenClient(config) {
      callback = config.callback;
      errorCallback = config.error_callback ?? (() => undefined);
      return { requestAccessToken: (overrides) => void requests.push(overrides ?? {}) };
    },
    revoke(token, done) {
      revoked.push(token);
      done?.();
    },
  };
  const userinfo = vi.fn((_url: string, init: RequestInit) => {
    const bearer = (init.headers as { Authorization: string }).Authorization.slice(7);
    return (options.userinfo ?? (() => Promise.resolve(Response.json(ANN))))(bearer);
  });
  const auth = new GoogleAuthController({
    clientId: options.clientId ?? 'client-id',
    fetchImpl: userinfo as unknown as typeof fetch,
    loadScript: () => Promise.resolve(),
    getOAuth2: () => oauth2,
    cache: options.cache ?? store.cache,
    now: () => NOW,
  });
  return {
    auth,
    ...store,
    requests,
    revoked,
    userinfo,
    tokenRecord: () => JSON.parse(store.session.data.get(TOKEN_KEY) ?? 'null') as unknown,
    grant: (response: TokenResponse = {}) =>
      callback({ access_token: 'tok-1', expires_in: 3599, scope: SCOPE, ...response }),
    deny: (error: string) => callback({ error }),
    clientError: (type: string) => errorCallback({ type }),
    waitForRequest: (count = 1) => vi.waitFor(() => expect(requests).toHaveLength(count)),
    waitForState: (status: string) => vi.waitFor(() => expect(auth.getState().status).toBe(status)),
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('restoring a cached session', () => {
  it('signs in again with a still-valid token, with no prompt and no popup', async () => {
    const t = setup({ token: stored() });
    expect(t.auth.getHint()).toBe('ann@example.test');
    t.auth.prepare();
    expect(t.auth.getState().status).toBe('signing-in');
    await t.waitForState('signed-in');
    expect(t.auth.getState()).toEqual({ status: 'signed-in', user: ANN });
    expect(t.auth.getAccessToken()).toBe('stored-tok');
    expect(t.requests).toHaveLength(0);
    expect(t.userinfo).toHaveBeenCalledTimes(1);
    expect(t.tokenRecord()).toEqual(stored());
    expect(t.local.data.get(HINT_KEY)).toBe('ann@example.test');
  });

  it('renews silently just before the restored token dies, then falls back to the banner', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const t = setup({ token: stored({ expiresAt: NOW + 10 * 60_000 }) });
    t.auth.prepare();
    await t.waitForState('signed-in');
    vi.advanceTimersByTime(10 * 60_000 - EXPIRY_MARGIN_MS);
    expect(t.auth.getState()).toStrictEqual({ status: 'expired', user: ANN, reconnecting: true });
    expect(t.auth.getAccessToken()).toBeUndefined();
    expect(t.session.data.has(TOKEN_KEY)).toBe(false);
    await t.waitForRequest();
    expect(t.requests[0]).toEqual({ prompt: 'none', login_hint: 'ann@example.test' });
    t.grant({ access_token: 'fresh' });
    await t.waitForState('signed-in');
    expect(t.auth.getAccessToken()).toBe('fresh');
    expect(t.tokenRecord()).toEqual({
      accessToken: 'fresh',
      expiresAt: NOW + 3_599_000,
      scope: SCOPE,
      email: 'ann@example.test',
    });

    vi.advanceTimersByTime(3_599_000 - EXPIRY_MARGIN_MS);
    await t.waitForRequest(2);
    t.clientError('popup_failed_to_open');
    await t.waitForState('expired');
    expect(t.auth.getState()).toStrictEqual({ status: 'expired', user: ANN });
  });

  it.each([
    ['expired', stored({ expiresAt: NOW - 1 })],
    ['about to expire', stored({ expiresAt: NOW + 4 * 60_000 })],
    ['missing the tasks scope', stored({ scope: 'openid email profile' })],
    ['malformed', '{nope'],
    ['carrying extra fields', JSON.stringify({ ...stored(), refresh_token: 'x' })],
  ])('ignores a %s token and quietly tries the remembered account', async (_name, token) => {
    const t = setup({ token, hint: 'ann@example.test' });
    t.auth.prepare();
    await t.waitForRequest();
    expect(t.requests[0]).toEqual({ prompt: 'none', login_hint: 'ann@example.test' });
    expect(t.userinfo).not.toHaveBeenCalled();
    expect(t.session.data.has(TOKEN_KEY)).toBe(false);
    t.clientError('popup_failed_to_open');
    await t.waitForState('signed-out');
    expect(t.auth.getState()).toStrictEqual({ status: 'signed-out' });
    expect(t.auth.getHint()).toBe('ann@example.test');
  });

  it('does nothing quietly when an unusable token comes without an email hint', async () => {
    const t = setup({ token: stored({ expiresAt: NOW - 1 }) });
    t.auth.prepare();
    expect(t.auth.getHint()).toBeUndefined();
    expect(t.auth.getState()).toEqual({ status: 'signed-out' });
    expect(t.requests).toHaveLength(0);
    expect(t.session.data.size).toBe(0);
  });

  it('discards a token Google rejects and offers the remembered account instead', async () => {
    const t = setup({
      token: stored(),
      userinfo: () => Promise.resolve(new Response('', { status: 401 })),
    });
    t.auth.prepare();
    await t.waitForRequest();
    expect(t.session.data.has(TOKEN_KEY)).toBe(false);
    expect(t.auth.getAccessToken()).toBeUndefined();
    expect(t.requests[0]).toEqual({ prompt: 'none', login_hint: 'ann@example.test' });
    t.clientError('popup_failed_to_open');
    await t.waitForState('signed-out');
    expect(t.auth.getState()).toStrictEqual({ status: 'signed-out' });
    expect(t.auth.getHint()).toBe('ann@example.test');
  });

  it('keeps the cached token when Google cannot be reached, and still tries the silent route', async () => {
    const t = setup({ token: stored(), userinfo: () => Promise.reject(new Error('offline')) });
    t.auth.prepare();
    await t.waitForRequest();
    expect(t.session.data.has(TOKEN_KEY)).toBe(true);
    expect(t.auth.getAccessToken()).toBeUndefined();
  });

  it('drops a restored token that the first Tasks call rejects and shows Continue as', async () => {
    const t = setup({ token: stored() });
    t.auth.prepare();
    await t.waitForState('signed-in');
    t.auth.markExpired();
    expect(t.session.data.has(TOKEN_KEY)).toBe(false);
    expect(t.auth.getAccessToken()).toBeUndefined();
    await t.waitForRequest();
    expect(t.requests[0]).toEqual({ prompt: 'none', login_hint: 'ann@example.test' });
    t.clientError('popup_failed_to_open');
    await t.waitForState('signed-out');
    expect(t.auth.getState()).toStrictEqual({ status: 'signed-out' });
    expect(t.auth.getHint()).toBe('ann@example.test');
  });

  it('treats a restored token as confirmed once a Tasks call succeeds', async () => {
    const t = setup({ token: stored() });
    t.auth.prepare();
    await t.waitForState('signed-in');
    t.auth.markVerified();
    t.auth.markExpired();
    expect(t.auth.getState()).toStrictEqual({ status: 'expired', user: ANN, reconnecting: true });
    await t.waitForRequest();
    expect(t.requests[0]).toEqual({ prompt: 'none', login_hint: 'ann@example.test' });
  });

  it('sign-out during a slow restore cancels it and revokes the token', async () => {
    let release: (response: Response) => void = () => undefined;
    const t = setup({
      token: stored(),
      userinfo: () => new Promise<Response>((resolve) => (release = resolve)),
    });
    t.auth.prepare();
    await t.auth.signOut();
    release(Response.json(ANN));
    await vi.waitFor(() => expect(t.revoked).toEqual(['stored-tok']));
    await Promise.resolve();
    expect(t.auth.getState()).toEqual({ status: 'signed-out' });
    expect(t.auth.getAccessToken()).toBeUndefined();
    expect(t.session.data.size + t.local.data.size).toBe(0);
  });
});

describe('hinted sign-in without a gesture', () => {
  it('signs in silently on load when only the email hint is known', async () => {
    const t = setup({ hint: 'ann@example.test' });
    t.auth.prepare();
    expect(t.auth.getState().status).toBe('signing-in');
    await t.waitForRequest();
    expect(t.requests[0]).toEqual({ prompt: 'none', login_hint: 'ann@example.test' });
    t.grant();
    await t.waitForState('signed-in');
    expect(t.tokenRecord()).toEqual({
      accessToken: 'tok-1',
      expiresAt: NOW + 3_599_000,
      scope: SCOPE,
      email: 'ann@example.test',
    });
  });

  it('falls back quietly to the Continue button when the popup cannot open, and tries only once', async () => {
    const t = setup({ hint: 'ann@example.test' });
    t.auth.prepare();
    await t.waitForRequest();
    t.clientError('popup_failed_to_open');
    await t.waitForState('signed-out');
    expect(t.auth.getState()).toStrictEqual({ status: 'signed-out' });
    t.auth.prepare();
    expect(t.requests).toHaveLength(1);
    expect(t.auth.getHint()).toBe('ann@example.test');
    expect(t.local.data.get(HINT_KEY)).toBe('ann@example.test');
  });

  it('falls back quietly on a consent error and remembers that interaction is needed', async () => {
    const t = setup({ hint: 'ann@example.test' });
    t.auth.prepare();
    await t.waitForRequest();
    t.deny('interaction_required');
    await t.waitForState('signed-out');
    expect(t.auth.getState()).toStrictEqual({ status: 'signed-out' });

    const done = t.auth.signIn();
    await t.waitForRequest(2);
    expect(t.requests[1]).toEqual({ login_hint: 'ann@example.test' });
    t.grant();
    await done;
    expect(t.auth.getState().status).toBe('signed-in');
  });

  it('never tries a silent sign-in without a hint, and never when the app is not configured', async () => {
    const none = setup();
    none.auth.prepare();
    expect(none.auth.getState()).toEqual({ status: 'signed-out' });
    const off = setup({ clientId: '', hint: 'ann@example.test', token: stored() });
    off.auth.prepare();
    expect(off.auth.getHint()).toBeUndefined();
    expect(off.auth.getState()).toEqual({ status: 'signed-out' });
    await Promise.resolve();
    expect(none.requests.length + off.requests.length + off.userinfo.mock.calls.length).toBe(0);
  });
});

describe('Continue as and Use a different account', () => {
  it('tries prompt none first, then the default prompt, without leaving the signing-in state', async () => {
    const t = setup({ hint: 'ann@example.test' });
    const done = t.auth.signIn();
    expect(t.auth.getState()).toEqual({ status: 'signing-in' });
    await t.waitForRequest();
    expect(t.requests[0]).toEqual({ prompt: 'none', login_hint: 'ann@example.test' });
    t.deny('consent_required');
    await t.waitForRequest(2);
    expect(t.requests[1]).toEqual({ login_hint: 'ann@example.test' });
    expect(t.auth.getState().status).toBe('signing-in');
    t.grant();
    await done;
    expect(t.auth.getState()).toEqual({ status: 'signed-in', user: ANN });
  });

  it('reports a blocked popup immediately instead of retrying', async () => {
    const t = setup({ hint: 'ann@example.test' });
    const done = t.auth.signIn();
    await t.waitForRequest();
    t.clientError('popup_failed_to_open');
    await done;
    expect(t.requests).toHaveLength(1);
    expect(t.auth.getState()).toEqual({ status: 'signed-out', error: { kind: 'popup_blocked' } });
    expect(t.auth.getHint()).toBe('ann@example.test');
  });

  it('keeps the hint when the user closes the consent window', async () => {
    const t = setup({ hint: 'ann@example.test' });
    const done = t.auth.signIn();
    await t.waitForRequest();
    t.deny('interaction_required');
    await t.waitForRequest(2);
    t.clientError('popup_closed');
    await done;
    expect(t.auth.getState()).toEqual({ status: 'signed-out', error: { kind: 'popup_closed' } });
    expect(t.local.data.get(HINT_KEY)).toBe('ann@example.test');
  });

  it('skips the silent attempt after one already failed for lack of interaction', async () => {
    const t = setup({ hint: 'ann@example.test' });
    let done = t.auth.signIn();
    await t.waitForRequest();
    t.deny('interaction_required');
    await t.waitForRequest(2);
    t.clientError('popup_closed');
    await done;
    done = t.auth.signIn();
    await t.waitForRequest(3);
    expect(t.requests[2]).toEqual({ login_hint: 'ann@example.test' });
    t.grant();
    await done;
  });

  it('a first-ever sign-in sends no hint and remembers the account afterwards', async () => {
    const t = setup();
    const done = t.auth.signIn();
    await t.waitForRequest();
    expect(t.requests[0]).toEqual({});
    t.grant();
    await done;
    expect(t.auth.getHint()).toBe('ann@example.test');
    expect(t.local.data.get(HINT_KEY)).toBe('ann@example.test');
    expect(t.tokenRecord()).toMatchObject({ accessToken: 'tok-1', email: 'ann@example.test' });
  });

  it('forgets the hint and forces the account chooser for a different account', async () => {
    const t = setup({
      hint: 'ann@example.test',
      userinfo: () => Promise.resolve(Response.json(BOB)),
    });
    const done = t.auth.signIn({ selectAccount: true });
    expect(t.auth.getHint()).toBeUndefined();
    expect(t.local.data.has(HINT_KEY)).toBe(false);
    await t.waitForRequest();
    expect(t.requests[0]).toEqual({ prompt: 'select_account' });
    t.grant();
    await done;
    expect(t.auth.getState()).toEqual({ status: 'signed-in', user: BOB });
    expect(t.auth.getHint()).toBe('bob@example.test');
    expect(t.local.data.get(HINT_KEY)).toBe('bob@example.test');
    expect(t.tokenRecord()).toMatchObject({ email: 'bob@example.test' });
  });

  it('stays without a hint when the account chooser is cancelled', async () => {
    const t = setup({ hint: 'ann@example.test', token: stored({ expiresAt: NOW - 1 }) });
    const done = t.auth.signIn({ selectAccount: true });
    await t.waitForRequest();
    t.clientError('popup_closed');
    await done;
    expect(t.auth.getState()).toEqual({ status: 'signed-out', error: { kind: 'popup_closed' } });
    expect(t.auth.getHint()).toBeUndefined();
    expect(t.session.data.size + t.local.data.size).toBe(0);
  });

  it('replaces the hint when another account than the remembered one signs in', async () => {
    const t = setup({
      hint: 'ann@example.test',
      userinfo: () => Promise.resolve(Response.json(BOB)),
    });
    const done = t.auth.signIn();
    await t.waitForRequest();
    t.grant();
    await done;
    expect(t.auth.getState()).toEqual({ status: 'signed-in', user: BOB });
    expect(t.local.data.get(HINT_KEY)).toBe('bob@example.test');
    expect(t.tokenRecord()).toMatchObject({ email: 'bob@example.test' });
  });
});

describe('what is written and when', () => {
  it('writes nothing for an account without an email, and removes older entries', async () => {
    const t = setup({
      hint: 'ann@example.test',
      userinfo: () => Promise.resolve(Response.json({ sub: 'sub-9' })),
    });
    const done = t.auth.signIn();
    await t.waitForRequest();
    t.grant();
    await done;
    expect(t.auth.getState()).toEqual({ status: 'signed-in', user: { sub: 'sub-9' } });
    expect(t.auth.getHint()).toBeUndefined();
    expect(t.session.data.size + t.local.data.size).toBe(0);
  });

  it('writes nothing when the grant lacks the Tasks scope', async () => {
    const t = setup();
    const done = t.auth.signIn();
    await t.waitForRequest();
    t.grant({ scope: 'openid email' });
    await done;
    expect(t.auth.getState()).toEqual({ status: 'signed-out', error: { kind: 'scope_missing' } });
    expect(t.revoked).toEqual(['tok-1']);
    expect(t.session.data.size + t.local.data.size).toBe(0);
  });

  it('writes nothing when sign-in fails or is denied', async () => {
    const t = setup();
    const done = t.auth.signIn();
    await t.waitForRequest();
    t.deny('access_denied');
    await done;
    expect(t.auth.getState()).toEqual({ status: 'signed-out', error: { kind: 'denied' } });
    expect(t.session.data.size + t.local.data.size).toBe(0);
  });

  it('keeps only the email hint when the token lifetime is unusable', async () => {
    const t = setup();
    const done = t.auth.signIn();
    await t.waitForRequest();
    t.grant({ expires_in: 'abc' });
    await done;
    expect(t.session.data.size).toBe(0);
    expect(t.local.data.get(HINT_KEY)).toBe('ann@example.test');
  });

  it('never stores anything but the four token fields and the bare email', async () => {
    const t = setup();
    const done = t.auth.signIn();
    await t.waitForRequest();
    t.grant();
    await done;
    expect([...t.session.data.keys()]).toEqual([TOKEN_KEY]);
    expect([...t.local.data.keys()]).toEqual([HINT_KEY]);
    expect(Object.keys(t.tokenRecord() as object).sort()).toEqual([
      'accessToken',
      'email',
      'expiresAt',
      'scope',
    ]);
    expect(JSON.stringify([...t.session.data.values(), ...t.local.data.values()])).not.toMatch(
      /Ann|sub-1|refresh/,
    );
    expect(GOOGLE_SCOPES).toContain(GOOGLE_TASKS_SCOPE);
  });
});

describe('signing out and storage failures', () => {
  it('sign-out removes both keys, revokes the token and forgets the hint', async () => {
    const t = setup({ token: stored() });
    t.auth.prepare();
    await t.waitForState('signed-in');
    await t.auth.signOut();
    expect(t.session.data.size + t.local.data.size).toBe(0);
    expect(t.revoked).toEqual(['stored-tok']);
    expect(t.auth.getHint()).toBeUndefined();
    expect(t.auth.getState()).toEqual({ status: 'signed-out' });
    t.auth.prepare();
    expect(t.requests).toHaveLength(0);
  });

  it('a mid-session expiry that cannot be renewed silently leaves the reconnect banner', async () => {
    const t = setup();
    const done = t.auth.signIn();
    await t.waitForRequest();
    t.grant();
    await done;
    t.auth.markVerified();
    t.auth.markExpired();
    await t.waitForRequest(2);
    t.deny('interaction_required');
    await t.waitForState('expired');
    expect(t.auth.getState()).toStrictEqual({ status: 'expired', user: ANN });
    const again = t.auth.signIn();
    await t.waitForRequest(3);
    expect(t.requests[2]).toEqual({ login_hint: 'ann@example.test' });
    t.grant({ access_token: 'tok-2' });
    await again;
    expect(t.auth.getAccessToken()).toBe('tok-2');
  });

  it('works in memory only when storage is blocked', async () => {
    const blocked = (): never => {
      throw new Error('storage blocked');
    };
    const t = setup({ cache: new SessionCache({ session: blocked, local: blocked }) });
    t.auth.prepare();
    expect(t.auth.getHint()).toBeUndefined();
    const done = t.auth.signIn();
    await t.waitForRequest();
    t.grant();
    await done;
    expect(t.auth.getState()).toEqual({ status: 'signed-in', user: ANN });
    await expect(t.auth.signOut()).resolves.toBeUndefined();
    expect(t.auth.getState()).toEqual({ status: 'signed-out' });
  });
});
