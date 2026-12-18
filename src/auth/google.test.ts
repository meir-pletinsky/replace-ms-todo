import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EXPIRY_MARGIN_MS,
  GOOGLE_GIS_URL,
  GOOGLE_SCOPES,
  GOOGLE_TASKS_SCOPE,
  GoogleAuthController,
  loadGisScript,
  type GoogleOAuth2,
} from './google';
import type { AuthUser } from './types';

const USER: AuthUser = {
  sub: 'sub-1',
  email: 'a@example.test',
  name: 'Ann',
  picture: 'https://x/p.png',
};

interface TokenResponse {
  access_token?: string;
  expires_in?: number | string;
  scope?: string;
  error?: string;
  error_description?: string;
}

function setup(
  options: { clientId?: string | undefined; userinfo?: () => Promise<Response> } = {},
) {
  const requests: { prompt?: string; login_hint?: string }[] = [];
  const revoked: string[] = [];
  const configs: { client_id: string; scope: string }[] = [];
  let callback: (response: TokenResponse) => void = () => undefined;
  let errorCallback: (error: { type?: string; message?: string }) => void = () => undefined;
  const oauth2: GoogleOAuth2 = {
    initTokenClient(config) {
      configs.push(config);
      callback = config.callback;
      errorCallback = config.error_callback ?? (() => undefined);
      return { requestAccessToken: (overrides) => void requests.push(overrides ?? {}) };
    },
    revoke(token, done) {
      revoked.push(token);
      done?.();
    },
  };
  const loadScript = vi.fn(() => Promise.resolve());
  const userinfo = vi.fn(options.userinfo ?? (() => Promise.resolve(Response.json(USER))));
  const auth = new GoogleAuthController({
    clientId: 'clientId' in options ? options.clientId : 'client-id',
    fetchImpl: userinfo as unknown as typeof fetch,
    loadScript,
    getOAuth2: () => oauth2,
  });
  return {
    auth,
    requests,
    revoked,
    configs,
    loadScript,
    userinfo,
    grant: (response: TokenResponse = {}) =>
      callback({
        access_token: 'tok-1',
        expires_in: 3599,
        scope: `${GOOGLE_TASKS_SCOPE} openid email profile`,
        ...response,
      }),
    clientError: (error: { type?: string; message?: string }) => errorCallback(error),
    waitForRequest: (count = 1) => vi.waitFor(() => expect(requests).toHaveLength(count)),
  };
}

afterEach(() => {
  vi.useRealTimers();
  document.head.innerHTML = '';
  delete (globalThis as { google?: unknown }).google;
});

describe('GoogleAuthController configuration', () => {
  it.each([undefined, '', '   '])(
    'is not configured without a client id (%s)',
    async (clientId) => {
      const t = setup({ clientId });
      expect(t.auth.configured).toBe(false);
      t.auth.prepare();
      expect(t.loadScript).not.toHaveBeenCalled();
      await t.auth.signIn();
      expect(t.auth.getState()).toEqual({
        status: 'signed-out',
        error: { kind: 'not_configured' },
      });
      expect(t.requests).toHaveLength(0);
    },
  );

  it('loads GIS on prepare() but never opens a popup by itself (test 32)', async () => {
    const t = setup();
    t.auth.prepare();
    t.auth.prepare();
    await vi.waitFor(() => expect(t.loadScript).toHaveBeenCalledTimes(1));
    expect(t.requests).toHaveLength(0);
    expect(t.auth.getState().status).toBe('signed-out');
    expect(t.auth.getAccessToken()).toBeUndefined();
  });

  it('can retry preparing after the script failed to load', async () => {
    const t = setup();
    t.loadScript.mockRejectedValueOnce(new Error('offline'));
    t.auth.prepare();
    await vi.waitFor(() => expect(t.loadScript).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    t.auth.prepare();
    await vi.waitFor(() => expect(t.loadScript).toHaveBeenCalledTimes(2));
  });
});

describe('GoogleAuthController sign-in', () => {
  it('requests tasks + identity scopes, verifies the grant and reads the account', async () => {
    const t = setup();
    const states: string[] = [];
    t.auth.subscribe(() => states.push(t.auth.getState().status));
    const done = t.auth.signIn();
    expect(t.auth.getState().status).toBe('signing-in');
    await t.waitForRequest();
    expect(t.configs[0]).toMatchObject({ client_id: 'client-id', scope: GOOGLE_SCOPES });
    expect(t.requests[0]).toEqual({});
    t.grant();
    await done;
    expect(t.auth.getState()).toEqual({ status: 'signed-in', user: USER });
    expect(t.auth.getAccessToken()).toBe('tok-1');
    expect(t.userinfo).toHaveBeenCalledWith('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: 'Bearer tok-1' },
    });
    expect(states).toEqual(['signing-in', 'signed-in']);
  });

  it('keeps a sparse profile (only sub) working', async () => {
    const t = setup({ userinfo: () => Promise.resolve(Response.json({ sub: 'only', email: 7 })) });
    const done = t.auth.signIn();
    await t.waitForRequest();
    t.grant();
    await done;
    expect(t.auth.getState()).toEqual({ status: 'signed-in', user: { sub: 'only' } });
  });

  it('rejects a grant that lacks the tasks scope and revokes it', async () => {
    const t = setup();
    const done = t.auth.signIn();
    await t.waitForRequest();
    t.grant({ scope: 'openid email profile' });
    await done;
    expect(t.auth.getState()).toEqual({ status: 'signed-out', error: { kind: 'scope_missing' } });
    expect(t.auth.getAccessToken()).toBeUndefined();
    expect(t.revoked).toEqual(['tok-1']);
  });

  it('reports consent denial and unknown token errors', async () => {
    const t = setup();
    let done = t.auth.signIn();
    await t.waitForRequest();
    t.grant({
      access_token: undefined as never,
      error: 'access_denied',
      error_description: 'nope',
    });
    await done;
    expect(t.auth.getState()).toEqual({
      status: 'signed-out',
      error: { kind: 'denied', message: 'nope' },
    });
    done = t.auth.signIn();
    await t.waitForRequest(2);
    t.grant({ error: 'server_error' });
    await done;
    expect(t.auth.getState()).toEqual({ status: 'signed-out', error: { kind: 'unknown' } });
  });

  it.each([
    ['popup_closed', 'popup_closed'],
    ['popup_failed_to_open', 'popup_blocked'],
    ['unexpected', 'unknown'],
  ])('maps the popup error %s to %s', async (type, kind) => {
    const t = setup();
    const done = t.auth.signIn();
    await t.waitForRequest();
    t.clientError({ type, message: 'm' });
    await done;
    expect(t.auth.getState()).toEqual({
      status: 'signed-out',
      error: { kind, message: 'm' },
    });
  });

  it.each([
    ['non-ok response', () => Promise.resolve(new Response('no', { status: 401 }))],
    ['missing sub', () => Promise.resolve(Response.json({ email: 'x' }))],
    ['network failure', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('fails cleanly when userinfo has a %s', async (_name, userinfo) => {
    const t = setup({ userinfo });
    const done = t.auth.signIn();
    await t.waitForRequest();
    t.grant();
    await done;
    expect(t.auth.getState()).toEqual({ status: 'signed-out', error: { kind: 'userinfo_failed' } });
    expect(t.auth.getAccessToken()).toBeUndefined();
    expect(t.revoked).toEqual(['tok-1']);
  });

  it('reports a script load failure and recovers on the next attempt', async () => {
    const t = setup();
    t.loadScript.mockRejectedValueOnce(new Error('blocked'));
    await t.auth.signIn();
    expect(t.auth.getState()).toEqual({ status: 'signed-out', error: { kind: 'load_failed' } });
    const done = t.auth.signIn();
    await t.waitForRequest();
    t.grant();
    await done;
    expect(t.auth.getState().status).toBe('signed-in');
  });

  it('reports a load failure when GIS never defines the oauth2 API', async () => {
    const auth = new GoogleAuthController({
      clientId: 'id',
      loadScript: () => Promise.resolve(),
      getOAuth2: () => undefined,
    });
    await auth.signIn();
    expect(auth.getState()).toEqual({ status: 'signed-out', error: { kind: 'load_failed' } });
  });

  it('reports an unexpected failure while requesting a token', async () => {
    const auth = new GoogleAuthController({
      clientId: 'id',
      loadScript: () => Promise.resolve(),
      getOAuth2: () => ({
        initTokenClient: () => {
          throw new Error('boom');
        },
        revoke: () => undefined,
      }),
    });
    await auth.signIn();
    expect(auth.getState()).toEqual({
      status: 'signed-out',
      error: { kind: 'unknown', message: 'boom' },
    });
  });

  it('ignores token callbacks that nobody asked for and shares one popup between concurrent calls', async () => {
    const t = setup();
    const first = t.auth.signIn();
    const second = t.auth.signIn();
    await t.waitForRequest();
    expect(t.requests).toHaveLength(1);
    t.grant();
    await Promise.all([first, second]);
    expect(t.auth.getState().status).toBe('signed-in');
    t.grant({ access_token: 'late' });
    await Promise.resolve();
    expect(t.auth.getAccessToken()).toBe('tok-1');
  });
});

describe('GoogleAuthController expiry, reconnect and sign-out', () => {
  it('moves to expired shortly before the token dies and reconnects with a hint (test 32)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const t = setup();
    const done = t.auth.signIn();
    await t.waitForRequest();
    t.grant({ expires_in: 3600 });
    await done;
    vi.advanceTimersByTime(3600 * 1000 - EXPIRY_MARGIN_MS - 1);
    expect(t.auth.getState().status).toBe('signed-in');
    vi.advanceTimersByTime(1);
    expect(t.auth.getState()).toEqual({ status: 'expired', user: USER });
    expect(t.auth.getAccessToken()).toBeUndefined();
    expect(t.requests).toHaveLength(1);

    const again = t.auth.signIn();
    expect(t.auth.getState()).toEqual({ status: 'signing-in', user: USER });
    await t.waitForRequest(2);
    expect(t.requests[1]).toEqual({ login_hint: 'a@example.test' });
    t.grant({ access_token: 'tok-2' });
    await again;
    expect(t.auth.getAccessToken()).toBe('tok-2');
    expect(t.auth.getState()).toEqual({ status: 'signed-in', user: USER });
  });

  it('does not set a timer for a missing or invalid lifetime', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const t = setup();
    const done = t.auth.signIn();
    await t.waitForRequest();
    t.grant({ expires_in: 'abc' });
    await done;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps the user and records the failure when reconnecting is cancelled', async () => {
    const t = setup();
    let done = t.auth.signIn();
    await t.waitForRequest();
    t.grant();
    await done;
    t.auth.markExpired();
    expect(t.auth.getState()).toEqual({ status: 'expired', user: USER });
    done = t.auth.signIn();
    await t.waitForRequest(2);
    t.clientError({ type: 'popup_closed' });
    await done;
    expect(t.auth.getState()).toEqual({
      status: 'expired',
      user: USER,
      error: { kind: 'popup_closed' },
    });
  });

  it('markExpired after a 401 drops the token but keeps the account; later calls are no-ops', async () => {
    const t = setup();
    t.auth.markExpired();
    expect(t.auth.getState().status).toBe('signed-out');
    const done = t.auth.signIn();
    await t.waitForRequest();
    t.grant();
    await done;
    t.auth.markExpired();
    t.auth.markExpired();
    expect(t.auth.getState()).toEqual({ status: 'expired', user: USER });
    expect(t.auth.getAccessToken()).toBeUndefined();
    await t.auth.signOut();
    expect(t.revoked).toEqual(['tok-1']);
  });

  it('switching account prompts for selection and falls back to the current session on cancel', async () => {
    const t = setup();
    let done = t.auth.signIn();
    await t.waitForRequest();
    t.grant();
    await done;
    done = t.auth.signIn({ selectAccount: true });
    expect(t.auth.getAccessToken()).toBe('tok-1');
    await t.waitForRequest(2);
    expect(t.requests[1]).toEqual({ prompt: 'select_account' });
    t.clientError({ type: 'popup_closed' });
    await done;
    expect(t.auth.getState()).toEqual({ status: 'signed-in', user: USER });
    expect(t.auth.getAccessToken()).toBe('tok-1');
  });

  it('sign-out revokes the token, clears state and cancels a pending sign-in', async () => {
    const t = setup();
    let done = t.auth.signIn();
    await t.waitForRequest();
    t.grant();
    await done;
    await t.auth.signOut();
    expect(t.auth.getState()).toEqual({ status: 'signed-out' });
    expect(t.auth.getAccessToken()).toBeUndefined();
    expect(t.revoked).toEqual(['tok-1']);

    done = t.auth.signIn();
    await t.waitForRequest(2);
    await t.auth.signOut();
    await done;
    expect(t.auth.getState()).toEqual({ status: 'signed-out' });
    expect(t.revoked).toEqual(['tok-1']);
  });

  it('sign-out still succeeds when revocation throws', async () => {
    const auth = new GoogleAuthController({
      clientId: 'id',
      fetchImpl: (() => Promise.resolve(Response.json(USER))) as unknown as typeof fetch,
      loadScript: () => Promise.resolve(),
      getOAuth2: () => ({
        initTokenClient: (config) => ({
          requestAccessToken: () =>
            config.callback({ access_token: 't', expires_in: 3600, scope: GOOGLE_TASKS_SCOPE }),
        }),
        revoke: () => {
          throw new Error('offline');
        },
      }),
    });
    await auth.signIn();
    expect(auth.getState().status).toBe('signed-in');
    await expect(auth.signOut()).resolves.toBeUndefined();
    expect(auth.getState()).toEqual({ status: 'signed-out' });
  });

  it('stops notifying unsubscribed listeners', async () => {
    const t = setup();
    const listener = vi.fn();
    const unsubscribe = t.auth.subscribe(listener);
    unsubscribe();
    await t.auth.signOut();
    expect(listener).not.toHaveBeenCalled();
  });
});

describe('loadGisScript', () => {
  it('injects the Google script once and resolves when it loads', async () => {
    const promise = loadGisScript();
    const script = document.head.querySelector<HTMLScriptElement>(
      `script[src="${GOOGLE_GIS_URL}"]`,
    );
    expect(script?.async).toBe(true);
    script?.onload?.(new Event('load'));
    await expect(promise).resolves.toBeUndefined();
  });

  it('rejects and removes the tag when the script cannot be loaded', async () => {
    const promise = loadGisScript();
    const script = document.head.querySelector<HTMLScriptElement>('script');
    script?.onerror?.(new Event('error'));
    await expect(promise).rejects.toThrow(/failed to load/);
    expect(document.head.querySelector('script')).toBeNull();
  });

  it('resolves immediately when GIS is already present, and the default getter finds it', async () => {
    const revoke = vi.fn();
    (globalThis as { google?: unknown }).google = {
      accounts: {
        oauth2: {
          initTokenClient: (config: { callback: (r: TokenResponse) => void }) => ({
            requestAccessToken: () =>
              config.callback({ access_token: 'g', expires_in: 3600, scope: GOOGLE_TASKS_SCOPE }),
          }),
          revoke,
        },
      },
    };
    await expect(loadGisScript()).resolves.toBeUndefined();
    expect(document.head.querySelector('script')).toBeNull();
    const auth = new GoogleAuthController({
      clientId: 'id',
      fetchImpl: (() => Promise.resolve(Response.json(USER))) as unknown as typeof fetch,
    });
    await auth.signIn();
    expect(auth.getState().status).toBe('signed-in');
    await auth.signOut();
    expect(revoke).toHaveBeenCalledWith('g', expect.any(Function));
  });
});
