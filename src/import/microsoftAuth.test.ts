import { afterEach, describe, expect, it, vi } from 'vitest';
import { getStorageWrites } from '../test/guards';
import {
  classifyMsalError,
  MicrosoftAuthError,
  MsalMicrosoftAuth,
  type MicrosoftAuthSession,
} from './microsoftAuth';

const msal = vi.hoisted(() => {
  const state = {
    configs: [] as unknown[],
    requests: [] as unknown[],
    initialized: 0,
    cleared: 0,
    nextError: undefined as unknown,
    expiresOn: new Date(Date.now() + 3_600_000) as Date | null,
  };
  class PublicClientApplication {
    constructor(config: unknown) {
      state.configs.push(config);
    }
    initialize(): Promise<void> {
      state.initialized += 1;
      return Promise.resolve();
    }
    acquireTokenPopup(request: unknown): Promise<{ accessToken: string; expiresOn: Date | null }> {
      state.requests.push(request);
      if (state.nextError) return Promise.reject(state.nextError as Error);
      return Promise.resolve({ accessToken: 'ms-token', expiresOn: state.expiresOn });
    }
    clearCache(): Promise<void> {
      state.cleared += 1;
      return Promise.resolve();
    }
  }
  return { state, PublicClientApplication };
});

vi.mock('@azure/msal-browser', () => ({ PublicClientApplication: msal.PublicClientApplication }));

afterEach(() => {
  msal.state.configs.length = 0;
  msal.state.requests.length = 0;
  msal.state.initialized = 0;
  msal.state.cleared = 0;
  msal.state.nextError = undefined;
  msal.state.expiresOn = new Date(Date.now() + 3_600_000);
});

const session = (): MicrosoftAuthSession => new MsalMicrosoftAuth('client-1').createSession();

describe('MsalMicrosoftAuth', () => {
  it('is not configured without a client ID and refuses to create sessions', () => {
    const auth = new MsalMicrosoftAuth('');
    expect(auth.configured).toBe(false);
    expect(() => auth.createSession()).toThrow(MicrosoftAuthError);
    expect(new MsalMicrosoftAuth(undefined).configured).toBe(false);
    expect(() => new MsalMicrosoftAuth(undefined).createSession()).toThrow(MicrosoftAuthError);
    expect(new MsalMicrosoftAuth('x').configured).toBe(true);
  });

  it('uses the consumers authority, an in-memory cache, Tasks.Read only and the redirect page', async () => {
    const s = session();
    s.prepare();
    await expect(s.signIn()).resolves.toBe('ms-token');
    expect(msal.state.configs[0]).toEqual({
      auth: {
        clientId: 'client-1',
        authority: 'https://login.microsoftonline.com/consumers',
        redirectUri: `${window.location.origin}/redirect.html`,
      },
      cache: { cacheLocation: 'memoryStorage' },
    });
    expect(msal.state.requests[0]).toMatchObject({
      scopes: ['Tasks.Read'],
      prompt: 'select_account',
      redirectUri: `${window.location.origin}/redirect.html`,
    });
    expect(s.getAccessToken()).toBe('ms-token');
    expect(getStorageWrites()).toEqual([]);
  });

  it('derives the redirect URI from the page origin and the Vite base, never from a hard-coded host', async () => {
    vi.stubEnv('BASE_URL', '/sub/');
    try {
      await session().signIn();
    } finally {
      vi.unstubAllEnvs();
    }
    expect(msal.state.requests[0]).toMatchObject({
      redirectUri: `${window.location.origin}/sub/redirect.html`,
    });
  });

  it('reuses one application instance for a second sign-in', async () => {
    const s = session();
    await s.signIn();
    await s.signIn();
    expect(msal.state.configs).toHaveLength(1);
  });

  it('forgets the token on dispose, clears the cache and rejects later sign-ins', async () => {
    const s = session();
    await s.signIn();
    s.dispose();
    s.dispose();
    expect(s.getAccessToken()).toBeUndefined();
    expect(msal.state.cleared).toBe(1);
    await expect(s.signIn()).rejects.toMatchObject({ kind: 'unknown' });
  });

  it('forgets the token when the page is hidden', async () => {
    const s = session();
    await s.signIn();
    window.dispatchEvent(new Event('pagehide'));
    expect(s.getAccessToken()).toBeUndefined();
  });

  it('treats an expired token as absent and tolerates a missing expiry', async () => {
    msal.state.expiresOn = new Date(Date.now() - 1000);
    const expired = session();
    await expired.signIn();
    expect(expired.getAccessToken()).toBeUndefined();
    msal.state.expiresOn = null;
    const open = session();
    await open.signIn();
    expect(open.getAccessToken()).toBe('ms-token');
  });

  it('does not keep a token if the session was disposed during the popup', async () => {
    const s = session();
    const pending = s.signIn();
    s.dispose();
    await expect(pending).rejects.toMatchObject({ kind: 'popup_closed' });
    expect(s.getAccessToken()).toBeUndefined();
  });

  it('maps popup failures to typed errors', async () => {
    const cases: [string, string][] = [
      ['user_cancelled', 'popup_closed'],
      ['popup_window_error', 'popup_blocked'],
      ['empty_window_error', 'popup_blocked'],
      ['timed_out', 'timeout'],
      ['access_denied', 'denied'],
      ['something_else', 'unknown'],
    ];
    for (const [errorCode, kind] of cases) {
      msal.state.nextError = Object.assign(new Error('x'), { errorCode });
      await expect(session().signIn()).rejects.toMatchObject({ kind });
    }
    msal.state.nextError = new Error('plain');
    await expect(session().signIn()).rejects.toMatchObject({ kind: 'unknown' });
    expect(classifyMsalError(new MicrosoftAuthError('denied'))).toMatchObject({ kind: 'denied' });
  });
});
