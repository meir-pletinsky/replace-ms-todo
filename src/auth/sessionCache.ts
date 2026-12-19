/**
 * The ONLY place in the app that touches Web Storage (spec §1 principle 6, §9, Implementation notes
 * 2026-12-20). Exactly two keys, both about Google sign-in and nothing else:
 *
 * - `sessionStorage[TOKEN_KEY]`: the Google access token record `{accessToken, expiresAt, scope, email}`.
 *   It dies with the tab and is removed on sign-out, on expiry and when it fails validation.
 * - `localStorage[HINT_KEY]`: the signed-in email address, used only as a `login_hint`.
 *
 * Task data, Microsoft tokens, refresh tokens, language, theme and view state are never stored.
 * Every access is wrapped so blocked, full or missing storage degrades to "nothing cached".
 */

export const TOKEN_KEY = 'alttodo.google.token';
export const HINT_KEY = 'alttodo.google.hint';

/** A restored token must stay valid at least this long, otherwise it is not worth using. */
export const MIN_VALID_MS = 5 * 60_000;

const MAX_RAW_TOKEN_LENGTH = 4096;
const MAX_ACCESS_TOKEN_LENGTH = 2048;
const MAX_SCOPE_LENGTH = 1024;
const MAX_EMAIL_LENGTH = 320;
const TOKEN_FIELDS = ['accessToken', 'email', 'expiresAt', 'scope'];
const ACCESS_TOKEN = /^[\x21-\x7e]+$/;
const SCOPE = /^[\x20-\x7e]+$/;
const EMAIL = /^[\x21-\x7e]{1,64}@[\x21-\x7e]{1,255}$/;
const EMAIL_FORBIDDEN = /[<>"'`\\]/;

export interface StoredToken {
  accessToken: string;
  /** Epoch milliseconds. */
  expiresAt: number;
  scope: string;
  email: string;
}

export interface SessionCacheOptions {
  /** Return `undefined` when the storage is unavailable. Defaults to the window's storages. */
  session?: () => Storage | undefined;
  local?: () => Storage | undefined;
  now?: () => number;
}

function windowSession(): Storage | undefined {
  try {
    return window.sessionStorage;
  } catch {
    return undefined;
  }
}

function windowLocal(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

export function isValidEmail(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_EMAIL_LENGTH &&
    EMAIL.test(value) &&
    !EMAIL_FORBIDDEN.test(value) &&
    value.split('@').length === 2
  );
}

/** Strict shape check; returns the record only when every field has the expected type and size. */
export function parseStoredToken(raw: string): StoredToken | undefined {
  if (raw.length > MAX_RAW_TOKEN_LENGTH) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  if (keys.length !== TOKEN_FIELDS.length || keys.some((key, i) => key !== TOKEN_FIELDS[i])) {
    return undefined;
  }
  const { accessToken, expiresAt, scope, email } = record;
  if (
    typeof accessToken !== 'string' ||
    accessToken.length > MAX_ACCESS_TOKEN_LENGTH ||
    !ACCESS_TOKEN.test(accessToken) ||
    typeof expiresAt !== 'number' ||
    !Number.isSafeInteger(expiresAt) ||
    expiresAt <= 0 ||
    typeof scope !== 'string' ||
    scope.length > MAX_SCOPE_LENGTH ||
    !SCOPE.test(scope) ||
    !isValidEmail(email)
  ) {
    return undefined;
  }
  return { accessToken, expiresAt, scope, email };
}

export class SessionCache {
  private readonly session: () => Storage | undefined;
  private readonly local: () => Storage | undefined;
  private readonly now: () => number;

  constructor(options: SessionCacheOptions = {}) {
    this.session = options.session ?? windowSession;
    this.local = options.local ?? windowLocal;
    this.now = options.now ?? Date.now;
  }

  /**
   * The stored token when it is well formed, grants `requiredScope` and stays valid for at least
   * `minValidMs`. Anything else is removed so it is not examined again.
   */
  readToken(requiredScope: string, minValidMs: number = MIN_VALID_MS): StoredToken | undefined {
    const raw = this.get(this.session, TOKEN_KEY);
    if (raw === undefined) return undefined;
    const token = parseStoredToken(raw);
    const usable =
      token !== undefined &&
      token.scope.split(/\s+/).includes(requiredScope) &&
      token.expiresAt - this.now() >= minValidMs;
    if (!usable) {
      this.clearToken();
      return undefined;
    }
    return token;
  }

  writeToken(token: StoredToken): void {
    const raw = JSON.stringify({
      accessToken: token.accessToken,
      expiresAt: token.expiresAt,
      scope: token.scope,
      email: token.email,
    });
    if (parseStoredToken(raw) === undefined) {
      this.clearToken();
      return;
    }
    this.set(this.session, TOKEN_KEY, raw);
  }

  clearToken(): void {
    this.remove(this.session, TOKEN_KEY);
  }

  readHint(): string | undefined {
    const raw = this.get(this.local, HINT_KEY);
    if (raw === undefined) return undefined;
    if (isValidEmail(raw)) return raw;
    this.clearHint();
    return undefined;
  }

  writeHint(email: string): void {
    if (!isValidEmail(email)) {
      this.clearHint();
      return;
    }
    this.set(this.local, HINT_KEY, email);
  }

  clearHint(): void {
    this.remove(this.local, HINT_KEY);
  }

  /** Sign-out: both keys go. */
  clear(): void {
    this.clearToken();
    this.clearHint();
  }

  private get(storage: () => Storage | undefined, key: string): string | undefined {
    try {
      return storage()?.getItem(key) ?? undefined;
    } catch {
      return undefined;
    }
  }

  private set(storage: () => Storage | undefined, key: string, value: string): void {
    try {
      storage()?.setItem(key, value);
    } catch {
      // Blocked or full storage: carry on with in-memory state only.
    }
  }

  private remove(storage: () => Storage | undefined, key: string): void {
    try {
      storage()?.removeItem(key);
    } catch {
      // Nothing to clean up when storage is unavailable.
    }
  }
}
