import type * as MsalBrowser from '@azure/msal-browser';

/**
 * Microsoft sign-in for the one-off Microsoft To Do import. The token lives only in memory, is
 * requested with the read-only `Tasks.Read` scope and is discarded when the session is disposed.
 */
export const MICROSOFT_AUTHORITY = 'https://login.microsoftonline.com/consumers';
export const MICROSOFT_SCOPES = ['Tasks.Read'];

export type MicrosoftAuthFailureKind =
  | 'denied'
  | 'popup_closed'
  | 'popup_blocked'
  | 'timeout'
  | 'not_configured'
  | 'load_failed'
  | 'unknown';

export class MicrosoftAuthError extends Error {
  constructor(
    readonly kind: MicrosoftAuthFailureKind,
    message?: string,
  ) {
    super(message ?? kind);
    this.name = 'MicrosoftAuthError';
  }
}

export interface MicrosoftAuthSession {
  /** Loads the sign-in code from this site only; contacts no Microsoft host. */
  prepare(): void;
  /** Must be called from a user gesture. Resolves with an in-memory access token. */
  signIn(): Promise<string>;
  getAccessToken(): string | undefined;
  /** Forgets the token and the sign-in state. Safe to call repeatedly. */
  dispose(): void;
}

export interface MicrosoftAuth {
  /** False when no Microsoft client ID is configured. */
  readonly configured: boolean;
  createSession(): MicrosoftAuthSession;
}

export function classifyMsalError(error: unknown): MicrosoftAuthError {
  if (error instanceof MicrosoftAuthError) return error;
  const code =
    typeof error === 'object' && error !== null && 'errorCode' in error
      ? String((error as { errorCode: unknown }).errorCode)
      : '';
  switch (code) {
    case 'user_cancelled':
      return new MicrosoftAuthError('popup_closed', code);
    case 'popup_window_error':
    case 'empty_window_error':
      return new MicrosoftAuthError('popup_blocked', code);
    case 'timed_out':
    case 'monitor_window_timeout':
      return new MicrosoftAuthError('timeout', code);
    case 'access_denied':
    case 'consent_required':
    case 'interaction_required':
      return new MicrosoftAuthError('denied', code);
    default:
      return new MicrosoftAuthError('unknown', code || undefined);
  }
}

type MsalModule = typeof MsalBrowser;

class MsalSession implements MicrosoftAuthSession {
  private token: { value: string; expiresAt: number } | undefined;
  private module: Promise<MsalModule> | undefined;
  private disposed = false;
  private app: InstanceType<MsalModule['PublicClientApplication']> | undefined;
  private readonly onPageHide = () => this.dispose();

  constructor(private readonly clientId: string) {
    window.addEventListener('pagehide', this.onPageHide);
  }

  prepare(): void {
    this.loadModule().catch(() => undefined);
  }

  private loadModule(): Promise<MsalModule> {
    this.module ??= import('@azure/msal-browser');
    return this.module;
  }

  async signIn(): Promise<string> {
    if (this.disposed) throw new MicrosoftAuthError('unknown', 'disposed');
    let msal: MsalModule;
    try {
      msal = await this.loadModule();
    } catch {
      this.module = undefined;
      throw new MicrosoftAuthError('load_failed');
    }
    try {
      const redirectUri = new URL(
        `${import.meta.env.BASE_URL}redirect.html`,
        window.location.origin,
      ).href;
      this.app ??= new msal.PublicClientApplication({
        auth: { clientId: this.clientId, authority: MICROSOFT_AUTHORITY, redirectUri },
        cache: { cacheLocation: 'memoryStorage' },
      });
      await this.app.initialize();
      const result = await this.app.acquireTokenPopup({
        scopes: MICROSOFT_SCOPES,
        prompt: 'select_account',
        redirectUri,
      });
      if (this.disposed) throw new MicrosoftAuthError('popup_closed', 'disposed');
      this.token = {
        value: result.accessToken,
        expiresAt: result.expiresOn ? result.expiresOn.getTime() : Date.now() + 30 * 60_000,
      };
      return result.accessToken;
    } catch (error) {
      throw classifyMsalError(error);
    }
  }

  getAccessToken(): string | undefined {
    if (!this.token || this.token.expiresAt <= Date.now()) return undefined;
    return this.token.value;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    window.removeEventListener('pagehide', this.onPageHide);
    this.token = undefined;
    const app = this.app;
    this.app = undefined;
    // `clearCache` only empties the in-memory cache; it never contacts Microsoft.
    app?.clearCache().catch(() => undefined);
  }
}

export class MsalMicrosoftAuth implements MicrosoftAuth {
  constructor(private readonly clientId: string | undefined) {}

  get configured(): boolean {
    return this.clientId !== undefined && this.clientId !== '';
  }

  createSession(): MicrosoftAuthSession {
    if (this.clientId === undefined || this.clientId === '') {
      throw new MicrosoftAuthError('not_configured');
    }
    return new MsalSession(this.clientId);
  }
}
