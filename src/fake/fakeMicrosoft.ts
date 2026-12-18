import {
  MicrosoftAuthError,
  type MicrosoftAuth,
  type MicrosoftAuthFailureKind,
  type MicrosoftAuthSession,
} from '../import/microsoftAuth';
import type { FakeGraphServer } from './fakeGraph';

export class FakeMicrosoftSession implements MicrosoftAuthSession {
  prepareCalls = 0;
  signInCalls = 0;
  disposed = false;
  private token: string | undefined;

  constructor(
    private readonly server: FakeGraphServer,
    private readonly takeFailure: () => MicrosoftAuthFailureKind | undefined,
  ) {}

  prepare(): void {
    this.prepareCalls += 1;
  }

  signIn(): Promise<string> {
    this.signInCalls += 1;
    const failure = this.takeFailure();
    if (failure) return Promise.reject(new MicrosoftAuthError(failure));
    if (this.disposed) return Promise.reject(new MicrosoftAuthError('popup_closed'));
    this.token = this.server.issueToken();
    return Promise.resolve(this.token);
  }

  getAccessToken(): string | undefined {
    return this.token;
  }

  dispose(): void {
    this.disposed = true;
    if (this.token) this.server.revokeToken(this.token);
    this.token = undefined;
  }
}

/** In-memory Microsoft sign-in for fake mode and tests: no popup and no Microsoft host. */
export class FakeMicrosoftAuth implements MicrosoftAuth {
  readonly sessions: FakeMicrosoftSession[] = [];
  private nextFailure: MicrosoftAuthFailureKind | undefined;

  constructor(
    private readonly server: FakeGraphServer,
    readonly configured = true,
  ) {}

  failNextSignIn(kind: MicrosoftAuthFailureKind): void {
    this.nextFailure = kind;
  }

  createSession(): FakeMicrosoftSession {
    const session = new FakeMicrosoftSession(this.server, () => {
      const failure = this.nextFailure;
      this.nextFailure = undefined;
      return failure;
    });
    this.sessions.push(session);
    return session;
  }
}
