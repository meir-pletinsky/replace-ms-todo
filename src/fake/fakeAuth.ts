import { AuthStore } from '../auth/store';
import type { AuthController, AuthFailure, AuthUser } from '../auth/types';
import { DEFAULT_FAKE_USER, type FakeTasksServer } from './fakeTasksServer';

/** In-memory auth for fake mode and tests: no popup, no network, no OAuth configuration. */
export class FakeAuthController extends AuthStore implements AuthController {
  readonly configured = true;
  signInCalls = 0;
  signOutCalls = 0;
  private nextUser: AuthUser = DEFAULT_FAKE_USER;
  private nextFailure: AuthFailure | undefined;

  constructor(private readonly server: FakeTasksServer) {
    super();
  }

  prepare(): void {}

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

  signIn(): Promise<void> {
    this.signInCalls += 1;
    const user = this.currentUser();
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
    this.setState({ status: 'signed-in', user: this.nextUser });
    return Promise.resolve();
  }

  signOut(): Promise<void> {
    this.signOutCalls += 1;
    if (this.token) this.server.revokeToken(this.token);
    this.token = undefined;
    this.setState({ status: 'signed-out' });
    return Promise.resolve();
  }
}
