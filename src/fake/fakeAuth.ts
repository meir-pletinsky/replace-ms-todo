import { GOOGLE_SCOPES, GOOGLE_TASKS_SCOPE } from '../auth/google';
import type { SessionCache } from '../auth/sessionCache';
import { AuthStore } from '../auth/store';
import type { AuthController, AuthFailure, AuthUser, SignInOptions } from '../auth/types';
import { DEFAULT_FAKE_USER, type FakeTasksServer } from './fakeTasksServer';

const FAKE_TOKEN_LIFETIME_MS = 3_600_000;

/**
 * In-memory auth for fake mode and tests: no popup, no network, no OAuth configuration. With a
 * `SessionCache` it also mimics the real sign-in cache (restore on load, "Continue as" hint,
 * cleared on sign-out) so the e2e suite can exercise those flows without Google.
 */
export class FakeAuthController extends AuthStore implements AuthController {
  readonly configured = true;
  signInCalls = 0;
  signOutCalls = 0;
  private nextUser: AuthUser = DEFAULT_FAKE_USER;
  private nextFailure: AuthFailure | undefined;
  private hint: string | undefined;
  private stored: { email: string } | undefined;

  constructor(
    private readonly server: FakeTasksServer,
    private readonly cache?: SessionCache,
  ) {
    super();
    if (cache) {
      this.stored = cache.readToken(GOOGLE_TASKS_SCOPE);
      this.hint = cache.readHint() ?? this.stored?.email;
    }
  }

  getHint(): string | undefined {
    return this.hint;
  }

  markVerified(): void {}

  /** Restores a still-valid cached session; the in-memory fake server issues a fresh token. */
  prepare(): void {
    const stored = this.stored;
    this.stored = undefined;
    if (!stored) return;
    const user = this.userFor(stored.email);
    this.token = this.server.issueToken(user);
    this.setState({ status: 'signed-in', user });
  }

  /** The account the next successful sign-in will return (to simulate account switching). */
  setNextUser(user: AuthUser): void {
    this.nextUser = user;
  }

  failNextSignIn(failure: AuthFailure): void {
    this.nextFailure = failure;
  }

  /** Simulates token expiry: the next API call is answered with 401. */
  expireToken(): void {
    if (this.token) this.server.revokeToken(this.token);
  }

  override markExpired(): void {
    this.cache?.clearToken();
    super.markExpired();
  }

  signIn(options: SignInOptions = {}): Promise<void> {
    this.signInCalls += 1;
    const user = this.currentUser();
    if (options.selectAccount && !user) {
      this.hint = undefined;
      this.cache?.clear();
    }
    this.setState(user ? { status: 'signing-in', user } : { status: 'signing-in' });
    const failure = this.nextFailure;
    this.nextFailure = undefined;
    if (failure) {
      this.setState(
        user
          ? { status: 'expired', user, error: failure }
          : { status: 'signed-out', error: failure },
      );
      return Promise.resolve();
    }
    this.token = this.server.issueToken(this.nextUser);
    this.remember(this.nextUser, this.token);
    this.setState({ status: 'signed-in', user: this.nextUser });
    return Promise.resolve();
  }

  signOut(): Promise<void> {
    this.signOutCalls += 1;
    if (this.token) this.server.revokeToken(this.token);
    this.token = undefined;
    this.hint = undefined;
    this.stored = undefined;
    this.cache?.clear();
    this.setState({ status: 'signed-out' });
    return Promise.resolve();
  }

  private userFor(email: string): AuthUser {
    if (this.nextUser.email === email) return this.nextUser;
    if (DEFAULT_FAKE_USER.email === email) return DEFAULT_FAKE_USER;
    return { sub: `fake-${email}`, email };
  }

  private remember(user: AuthUser, token: string): void {
    const cache = this.cache;
    if (!cache) return;
    if (!user.email) {
      this.hint = undefined;
      cache.clear();
      return;
    }
    this.hint = user.email;
    cache.writeHint(user.email);
    cache.writeToken({
      accessToken: token,
      expiresAt: Date.now() + FAKE_TOKEN_LIFETIME_MS,
      scope: GOOGLE_SCOPES,
      email: user.email,
    });
  }
}
