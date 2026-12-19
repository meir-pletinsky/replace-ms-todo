import { AuthStore } from './store';
import type { SessionCache, StoredToken } from './sessionCache';
import type { AuthController, AuthFailure, AuthState, AuthUser, SignInOptions } from './types';

export const GOOGLE_GIS_URL = 'https://accounts.google.com/gsi/client';
export const GOOGLE_TASKS_SCOPE = 'https://www.googleapis.com/auth/tasks';
export const GOOGLE_SCOPES = `${GOOGLE_TASKS_SCOPE} openid email profile`;
export const GOOGLE_USERINFO_URL = 'https://www.googleapis.com/oauth2/v3/userinfo';

/** Renew-by-reconnect banner appears slightly before the token really dies. */
export const EXPIRY_MARGIN_MS = 30_000;

/**
 * GIS `prompt` values tried, in order, when signing in with a remembered account. `'none'` asks
 * for a token without any UI; `''` is Google's default (consent only if it is still needed).
 * If Phase 5 shows `'none'` misbehaves in the token model, change this to `['']`.
 */
export const HINT_PROMPTS: readonly string[] = ['none', ''];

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

interface TokenRequest {
  prompt?: string;
  login_hint?: string;
}

interface TokenClient {
  requestAccessToken(overrides?: TokenRequest): void;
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
  /**
   * The documented sign-in cache (see `sessionCache.ts`: one access-token record and one email
   * hint). Without it the controller keeps everything in memory and never attempts a silent
   * sign-in.
   */
  cache?: SessionCache;
  now?: () => number;
}

interface Pending {
  resolve: () => void;
  previous: AuthState;
  /** Silent attempts never show an error; they just leave the previous state in place. */
  silent: boolean;
  attempts: TokenRequest[];
  index: number;
}

class UserInfoError extends Error {
  constructor(readonly status: number) {
    super(`userinfo ${status}`);
  }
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

/**
 * Google Identity Services token-model adapter. Tokens live in memory; the only things ever
 * persisted are the two documented sign-in cache entries (see `sessionCache.ts`).
 */
export class GoogleAuthController extends AuthStore implements AuthController {
  readonly configured: boolean;
  private readonly clientId: string;
  private readonly fetchImpl: typeof fetch | undefined;
  private readonly loadScript: () => Promise<void>;
  private readonly getOAuth2: () => GoogleOAuth2 | undefined;
  private readonly cache: SessionCache | undefined;
  private readonly now: () => number;
  private loading: Promise<GoogleOAuth2> | undefined;
  private client: TokenClient | undefined;
  private pending: Pending | undefined;
  private expiryTimer: ReturnType<typeof setTimeout> | undefined;
  private staleToken: string | undefined;
  private hint: string | undefined;
  private stored: StoredToken | undefined;
  /** Token being checked by a restore that has not finished yet (so sign-out can revoke it). */
  private restoring: string | undefined;
  /** A restored token that no Tasks call has confirmed yet. */
  private unverified = false;
  /** A hinted `prompt: 'none'` attempt already failed, so clicks skip straight to the default prompt. */
  private needsInteraction = false;
  private silentTried = false;
  /** Bumped by sign-out and sign-in so a slow restore cannot resurrect a cancelled session. */
  private epoch = 0;

  constructor(options: GoogleAuthOptions) {
    super();
    this.clientId = options.clientId?.trim() ?? '';
    this.configured = this.clientId !== '';
    this.fetchImpl = options.fetchImpl;
    this.loadScript = options.loadScript ?? loadGisScript;
    this.getOAuth2 = options.getOAuth2 ?? globalOAuth2;
    this.cache = options.cache;
    this.now = options.now ?? Date.now;
    if (this.cache && this.configured) {
      this.stored = this.cache.readToken(GOOGLE_TASKS_SCOPE);
      this.hint = this.cache.readHint() ?? this.stored?.email;
    }
  }

  getHint(): string | undefined {
    return this.hint;
  }

  markVerified(): void {
    this.unverified = false;
  }

  prepare(): void {
    if (!this.configured) return;
    const stored = this.stored;
    this.stored = undefined;
    if (stored) {
      void this.restore(stored);
      return;
    }
    if (this.hint && !this.silentTried) {
      this.silentTried = true;
      void this.silentSignIn();
      return;
    }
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

  /** Reuses the token cached for this tab, after Google confirms it still works. */
  private async restore(stored: StoredToken): Promise<void> {
    const epoch = this.epoch;
    this.restoring = stored.accessToken;
    this.setState({ status: 'signing-in' });
    let user: AuthUser;
    try {
      user = await this.fetchUser(stored.accessToken);
    } catch (error) {
      if (epoch !== this.epoch) return;
      this.restoring = undefined;
      if (error instanceof UserInfoError && (error.status === 401 || error.status === 403)) {
        this.cache?.clearToken();
      }
      this.setState({ status: 'signed-out' });
      void this.silentSignIn();
      return;
    }
    if (epoch !== this.epoch) return;
    this.restoring = undefined;
    this.unverified = true;
    this.adopt(stored.accessToken, stored.expiresAt - this.now());
    this.remember(user, {
      token: stored.accessToken,
      expiresAt: stored.expiresAt,
      scope: stored.scope,
    });
    this.setState({ status: 'signed-in', user });
  }

  /** One quiet attempt with the remembered account; any failure just leaves the sign-in card. */
  private silentSignIn(): Promise<void> {
    const hint = this.hint;
    if (!this.cache || !hint || this.pending || this.state.status !== 'signed-out') {
      return Promise.resolve();
    }
    const previous = this.state;
    this.setState({ status: 'signing-in' });
    return this.begin(this.attemptsFor(hint, false, true), previous, true);
  }

  signIn(options: SignInOptions = {}): Promise<void> {
    if (!this.configured) {
      this.setState({ status: 'signed-out', error: { kind: 'not_configured' } });
      return Promise.resolve();
    }
    if (this.pending) return new Promise((resolve) => void this.waitForPending(resolve));
    this.epoch += 1;
    const previous = this.state;
    const user = this.currentUser();
    if (options.selectAccount && !user) this.forget();
    this.setState(user ? { status: 'signing-in', user } : { status: 'signing-in' });
    const hint = user?.email ?? this.hint;
    return this.begin(
      this.attemptsFor(hint, options.selectAccount === true, false),
      previous,
      false,
    );
  }

  private attemptsFor(
    hint: string | undefined,
    selectAccount: boolean,
    silent: boolean,
  ): TokenRequest[] {
    if (selectAccount) return [{ prompt: 'select_account' }];
    if (!hint) return [{}];
    if (silent) return [{ prompt: 'none', login_hint: hint }];
    if (!this.cache || this.needsInteraction) return [{ login_hint: hint }];
    return HINT_PROMPTS.map((prompt) =>
      prompt === '' ? { login_hint: hint } : { prompt, login_hint: hint },
    );
  }

  private begin(attempts: TokenRequest[], previous: AuthState, silent: boolean): Promise<void> {
    return new Promise<void>((resolve) => {
      this.pending = { resolve, previous, silent, attempts, index: 0 };
      this.ensureLoaded().then(
        (oauth2) => {
          try {
            this.client ??= oauth2.initTokenClient({
              client_id: this.clientId,
              scope: GOOGLE_SCOPES,
              callback: (response) => void this.onToken(response),
              error_callback: (error) => this.onAttemptFailed(mapClientError(error)),
            });
            this.client.requestAccessToken(attempts[0]);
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

  private async onToken(response: TokenResponse): Promise<void> {
    if (!this.pending) return;
    if (response.error || !response.access_token) {
      this.onAttemptFailed(mapError(response));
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
    const lifetime = Number(response.expires_in);
    this.unverified = false;
    this.adopt(token, lifetime * 1000);
    this.remember(
      user,
      Number.isFinite(lifetime) && lifetime > 0
        ? {
            token,
            expiresAt: Math.round(this.now() + lifetime * 1000),
            scope: response.scope ?? '',
          }
        : undefined,
    );
    this.finish({ status: 'signed-in', user });
  }

  /** Installs the token in memory and schedules the moment it must be renewed. */
  private adopt(token: string, lifetimeMs: number): void {
    this.clearTimer();
    this.staleToken = undefined;
    this.token = token;
    if (Number.isFinite(lifetimeMs) && lifetimeMs > 0) {
      const delay = Math.max(0, lifetimeMs - EXPIRY_MARGIN_MS);
      this.expiryTimer = setTimeout(() => this.expire(), delay);
    }
  }

  /** Writes the documented cache entries; an account without an email cannot be remembered. */
  private remember(
    user: AuthUser,
    record: { token: string; expiresAt: number; scope: string } | undefined,
  ): void {
    const cache = this.cache;
    if (!cache) return;
    if (!user.email) {
      this.forget();
      return;
    }
    this.hint = user.email;
    cache.writeHint(user.email);
    if (record) {
      cache.writeToken({
        accessToken: record.token,
        expiresAt: record.expiresAt,
        scope: record.scope,
        email: user.email,
      });
    } else cache.clearToken();
  }

  private forget(): void {
    this.hint = undefined;
    this.stored = undefined;
    this.cache?.clear();
  }

  private async fetchUser(token: string): Promise<AuthUser> {
    const doFetch = this.fetchImpl ?? globalThis.fetch.bind(globalThis);
    const response = await doFetch(GOOGLE_USERINFO_URL, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok) throw new UserInfoError(response.status);
    const info = (await response.json()) as Partial<AuthUser>;
    if (typeof info.sub !== 'string' || info.sub === '') throw new Error('userinfo without sub');
    return {
      sub: info.sub,
      ...(typeof info.email === 'string' ? { email: info.email } : {}),
      ...(typeof info.name === 'string' ? { name: info.name } : {}),
      ...(typeof info.picture === 'string' ? { picture: info.picture } : {}),
    };
  }

  /** GIS reported that the current attempt did not produce a token. */
  private onAttemptFailed(failure: AuthFailure): void {
    const pending = this.pending;
    if (!pending) return;
    const current = pending.attempts[pending.index];
    if (current?.prompt === 'none' && failure.kind !== 'popup_blocked') {
      this.needsInteraction = true;
      const next = pending.attempts[pending.index + 1];
      if (next) {
        pending.index += 1;
        try {
          this.client?.requestAccessToken(next);
        } catch (error) {
          this.fail({ kind: 'unknown', message: errorMessage(error) });
        }
        return;
      }
    }
    this.fail(failure);
  }

  private fail(failure: AuthFailure): void {
    const pending = this.pending;
    if (!pending) return;
    const { previous, silent } = pending;
    const error = silent ? {} : { error: failure };
    const user = 'user' in previous ? previous.user : undefined;
    if (previous.status === 'signed-in') this.finish(previous);
    else
      this.finish(
        user ? { status: 'expired', user, ...error } : { status: 'signed-out', ...error },
      );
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
    this.unverified = false;
    this.cache?.clearToken();
    this.lapse(this.state.user);
  }

  override markExpired(): void {
    if (this.state.status !== 'signed-in') return;
    const user = this.state.user;
    this.clearTimer();
    this.cache?.clearToken();
    if (this.unverified) {
      // The restored token was rejected on first use: forget it and offer "Continue as" instead.
      this.unverified = false;
      this.token = undefined;
      this.setState({ status: 'signed-out' });
      void this.silentSignIn();
      return;
    }
    this.staleToken = this.token;
    this.token = undefined;
    this.lapse(user);
  }

  /** The token is gone: renew it quietly with the remembered account, else ask to reconnect. */
  private lapse(user: AuthUser): void {
    const hint = user.email ?? this.hint;
    if (this.cache && hint && !this.pending) {
      this.setState({ status: 'expired', user, reconnecting: true });
      void this.begin(this.attemptsFor(hint, false, true), { status: 'expired', user }, true);
    } else this.setState({ status: 'expired', user });
  }

  async signOut(): Promise<void> {
    this.epoch += 1;
    this.clearTimer();
    const token = this.token ?? this.staleToken ?? this.restoring;
    this.token = undefined;
    this.staleToken = undefined;
    this.restoring = undefined;
    this.unverified = false;
    this.needsInteraction = false;
    this.forget();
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
