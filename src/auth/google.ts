import { AuthStore } from './store';
import type { AuthController, AuthFailure, AuthState, AuthUser, SignInOptions } from './types';

export const GOOGLE_GIS_URL = 'https://accounts.google.com/gsi/client';
export const GOOGLE_TASKS_SCOPE = 'https://www.googleapis.com/auth/tasks';
export const GOOGLE_SCOPES = `${GOOGLE_TASKS_SCOPE} openid email profile`;
export const GOOGLE_USERINFO_URL = 'https://www.googleapis.com/oauth2/v3/userinfo';

/** Renew-by-reconnect banner appears slightly before the token really dies. */
export const EXPIRY_MARGIN_MS = 30_000;

interface TokenResponse {
  access_token?: string;
  expires_in?: number | string;
  scope?: string;
  error?: string;
  error_description?: string;
}

interface TokenClientError {
  type?: string;
  message?: string;
}

interface TokenClient {
  requestAccessToken(overrides?: { prompt?: string; login_hint?: string }): void;
}

export interface GoogleOAuth2 {
  initTokenClient(config: {
    client_id: string;
    scope: string;
    callback: (response: TokenResponse) => void;
    error_callback?: (error: TokenClientError) => void;
  }): TokenClient;
  revoke(token: string, done?: () => void): void;
}

interface GoogleGlobal {
  accounts?: { oauth2?: GoogleOAuth2 };
}

export interface GoogleAuthOptions {
  /** Undefined or empty means "not configured". */
  clientId: string | undefined;
  fetchImpl?: typeof fetch;
  loadScript?: () => Promise<void>;
  getOAuth2?: () => GoogleOAuth2 | undefined;
}

function globalOAuth2(): GoogleOAuth2 | undefined {
  return (globalThis as { google?: GoogleGlobal }).google?.accounts?.oauth2;
}

/** Injects the GIS script tag. Allowed by the CSP (`script-src https://accounts.google.com/gsi/client`). */
export function loadGisScript(): Promise<void> {
  return new Promise((resolve, reject) => {
    if (globalOAuth2()) {
      resolve();
      return;
    }
    const script = document.createElement('script');
    script.src = GOOGLE_GIS_URL;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      script.remove();
      reject(new Error('Google sign-in script failed to load'));
    };
    document.head.appendChild(script);
  });
}

function mapError(response: TokenResponse): AuthFailure {
  const kind = response.error === 'access_denied' ? 'denied' : 'unknown';
  return {
    kind,
    ...(response.error_description === undefined ? {} : { message: response.error_description }),
  };
}

function mapClientError(error: TokenClientError): AuthFailure {
  const kind =
    error.type === 'popup_closed'
      ? 'popup_closed'
      : error.type === 'popup_failed_to_open'
        ? 'popup_blocked'
        : 'unknown';
  return { kind, ...(error.message === undefined ? {} : { message: error.message }) };
}

/** Google Identity Services token-model adapter. Tokens live only in memory (spec §2). */
export class GoogleAuthController extends AuthStore implements AuthController {
  readonly configured: boolean;
  private readonly clientId: string;
  private readonly fetchImpl: typeof fetch | undefined;
  private readonly loadScript: () => Promise<void>;
  private readonly getOAuth2: () => GoogleOAuth2 | undefined;
  private loading: Promise<GoogleOAuth2> | undefined;
  private client: TokenClient | undefined;
  private pending: { resolve: () => void; previous: AuthState } | undefined;
  private expiryTimer: ReturnType<typeof setTimeout> | undefined;
  private staleToken: string | undefined;

  constructor(options: GoogleAuthOptions) {
    super();
    this.clientId = options.clientId?.trim() ?? '';
    this.configured = this.clientId !== '';
    this.fetchImpl = options.fetchImpl;
    this.loadScript = options.loadScript ?? loadGisScript;
    this.getOAuth2 = options.getOAuth2 ?? globalOAuth2;
  }

  prepare(): void {
    if (!this.configured) return;
    this.ensureLoaded().catch(() => {
      this.loading = undefined;
    });
  }

  private ensureLoaded(): Promise<GoogleOAuth2> {
    this.loading ??= this.loadScript().then(() => {
      const oauth2 = this.getOAuth2();
      if (!oauth2) throw new Error('Google sign-in is unavailable');
      return oauth2;
    });
    return this.loading;
  }

  signIn(options: SignInOptions = {}): Promise<void> {
    if (!this.configured) {
      this.setState({ status: 'signed-out', error: { kind: 'not_configured' } });
      return Promise.resolve();
    }
    if (this.pending) return new Promise((resolve) => void this.waitForPending(resolve));
    const previous = this.state;
    const user = this.currentUser();
    this.setState(user ? { status: 'signing-in', user } : { status: 'signing-in' });
    return new Promise<void>((resolve) => {
      this.pending = { resolve, previous };
      this.ensureLoaded().then(
        (oauth2) => {
          try {
            this.requestToken(oauth2, options, user);
          } catch (error) {
            this.fail({ kind: 'unknown', message: errorMessage(error) });
          }
        },
        () => {
          this.loading = undefined;
          this.fail({ kind: 'load_failed' });
        },
      );
    });
  }

  private waitForPending(resolve: () => void): void {
    const pending = this.pending;
    if (!pending) {
      resolve();
      return;
    }
    const original = pending.resolve;
    pending.resolve = () => {
      original();
      resolve();
    };
  }

  private requestToken(oauth2: GoogleOAuth2, options: SignInOptions, user: AuthUser | undefined) {
    this.client ??= oauth2.initTokenClient({
      client_id: this.clientId,
      scope: GOOGLE_SCOPES,
      callback: (response) => void this.onToken(response),
      error_callback: (error) => this.fail(mapClientError(error)),
    });
    const overrides: { prompt?: string; login_hint?: string } = {};
    if (options.selectAccount) overrides.prompt = 'select_account';
    else if (user?.email) overrides.login_hint = user.email;
    this.client.requestAccessToken(overrides);
  }

  private async onToken(response: TokenResponse): Promise<void> {
    if (!this.pending) return;
    if (response.error || !response.access_token) {
      this.fail(mapError(response));
      return;
    }
    const token = response.access_token;
    const granted = (response.scope ?? '').split(/\s+/);
    if (!granted.includes(GOOGLE_TASKS_SCOPE)) {
      this.revokeQuietly(token);
      this.fail({ kind: 'scope_missing' });
      return;
    }
    let user: AuthUser;
    try {
      user = await this.fetchUser(token);
    } catch {
      this.revokeQuietly(token);
      this.fail({ kind: 'userinfo_failed' });
      return;
    }
    if (!this.pending) return;
    this.clearTimer();
    this.staleToken = undefined;
    this.token = token;
    const lifetime = Number(response.expires_in);
    if (Number.isFinite(lifetime) && lifetime > 0) {
      const delay = Math.max(0, lifetime * 1000 - EXPIRY_MARGIN_MS);
      this.expiryTimer = setTimeout(() => this.expire(), delay);
    }
    this.finish({ status: 'signed-in', user });
  }

  private async fetchUser(token: string): Promise<AuthUser> {
    const doFetch = this.fetchImpl ?? globalThis.fetch.bind(globalThis);
    const response = await doFetch(GOOGLE_USERINFO_URL, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok) throw new Error(`userinfo ${response.status}`);
    const info = (await response.json()) as Partial<AuthUser>;
    if (typeof info.sub !== 'string' || info.sub === '') throw new Error('userinfo without sub');
    return {
      sub: info.sub,
      ...(typeof info.email === 'string' ? { email: info.email } : {}),
      ...(typeof info.name === 'string' ? { name: info.name } : {}),
      ...(typeof info.picture === 'string' ? { picture: info.picture } : {}),
    };
  }

  private fail(failure: AuthFailure): void {
    const pending = this.pending;
    if (!pending) return;
    const { previous } = pending;
    if (previous.status === 'signed-in') this.finish(previous);
    else if (previous.status === 'expired' || previous.status === 'signing-in') {
      const user = 'user' in previous ? previous.user : undefined;
      this.finish(
        user
          ? { status: 'expired', user, error: failure }
          : { status: 'signed-out', error: failure },
      );
    } else this.finish({ status: 'signed-out', error: failure });
  }

  private finish(next: AuthState): void {
    const pending = this.pending;
    this.pending = undefined;
    this.setState(next);
    pending?.resolve();
  }

  private expire(): void {
    this.expiryTimer = undefined;
    if (this.state.status !== 'signed-in') return;
    this.staleToken = this.token;
    this.token = undefined;
    this.setState({ status: 'expired', user: this.state.user });
  }

  override markExpired(): void {
    if (this.state.status !== 'signed-in') return;
    this.clearTimer();
    this.staleToken = this.token;
    super.markExpired();
  }

  async signOut(): Promise<void> {
    this.clearTimer();
    const token = this.token ?? this.staleToken;
    this.token = undefined;
    this.staleToken = undefined;
    const pending = this.pending;
    this.pending = undefined;
    this.setState({ status: 'signed-out' });
    pending?.resolve();
    if (token) this.revokeQuietly(token);
  }

  private revokeQuietly(token: string): void {
    try {
      this.getOAuth2()?.revoke(token, () => undefined);
    } catch {
      // Revocation is best effort; the token is already dropped from memory.
    }
  }

  private clearTimer(): void {
    if (this.expiryTimer !== undefined) clearTimeout(this.expiryTimer);
    this.expiryTimer = undefined;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
