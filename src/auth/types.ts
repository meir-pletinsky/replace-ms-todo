export interface AuthUser {
  /** Stable account identifier (OpenID `sub`); compared after every (re)connect. */
  sub: string;
  email?: string;
  name?: string;
  picture?: string;
}

export type AuthFailureKind =
  | 'denied'
  | 'popup_closed'
  | 'popup_blocked'
  | 'scope_missing'
  | 'userinfo_failed'
  | 'load_failed'
  | 'not_configured'
  | 'unknown';

export interface AuthFailure {
  kind: AuthFailureKind;
  message?: string;
}

export type AuthState =
  | { status: 'signed-out'; error?: AuthFailure }
  | { status: 'signing-in'; user?: AuthUser }
  | { status: 'signed-in'; user: AuthUser }
  | { status: 'expired'; user: AuthUser; error?: AuthFailure };

export interface SignInOptions {
  /** Ask Google to show the account chooser (used for "Use a different account"). */
  selectAccount?: boolean;
}

/** Provider-neutral authentication surface; the data layer depends only on this (spec §2). */
export interface AuthController {
  /** False when no client ID is configured: sign-in then shows a clear "not configured" state. */
  readonly configured: boolean;
  getState(): AuthState;
  subscribe(listener: () => void): () => void;
  getAccessToken(): string | undefined;
  /** Loads provider scripts without any user interaction or popup. */
  prepare(): void;
  /** Must be called from a user gesture. Never rejects; failures are reported in the state. */
  signIn(options?: SignInOptions): Promise<void>;
  signOut(): Promise<void>;
  /** The API answered 401: keep the user, drop the token, ask the user to reconnect. */
  markExpired(): void;
}
