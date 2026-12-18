import type { AuthState, AuthUser } from './types';

/** Shared in-memory state holder for auth adapters. Tokens never leave this object. */
export abstract class AuthStore {
  protected state: AuthState = { status: 'signed-out' };
  protected token: string | undefined;
  private readonly listeners = new Set<() => void>();

  getState(): AuthState {
    return this.state;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getAccessToken(): string | undefined {
    return this.state.status === 'signed-in' ? this.token : undefined;
  }

  markExpired(): void {
    if (this.state.status !== 'signed-in') return;
    this.token = undefined;
    this.setState({ status: 'expired', user: this.state.user });
  }

  protected currentUser(): AuthUser | undefined {
    return 'user' in this.state ? this.state.user : undefined;
  }

  protected setState(next: AuthState): void {
    this.state = next;
    for (const listener of [...this.listeners]) listener();
  }
}
