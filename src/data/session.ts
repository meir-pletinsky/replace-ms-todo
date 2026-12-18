import type { AuthController, AuthState } from '../auth/types';
import type { MutationQueue } from './mutationQueue';
import type { TaskRepository } from './repository';

/**
 * Connects authentication to the data layer (spec §2):
 * - sign-out and account switches (different `sub`) discard all in-memory data and queued writes;
 * - reconnecting as the same account replays the parked writes once, then performs a full refresh.
 * Nothing here ever opens a sign-in popup; that always needs a user gesture.
 */
export class DataSession {
  private knownSub: string | undefined;
  private status: AuthState['status'] = 'signed-out';
  private epoch = 0;
  private unsubscribe: (() => void) | undefined;

  constructor(
    private readonly auth: AuthController,
    private readonly repo: TaskRepository,
    private readonly queue: MutationQueue,
  ) {}

  start(): () => void {
    this.stop();
    this.handle(this.auth.getState());
    this.unsubscribe = this.auth.subscribe(() => this.handle(this.auth.getState()));
    return () => this.stop();
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }

  private handle(state: AuthState): void {
    const previous = this.status;
    this.status = state.status;
    switch (state.status) {
      case 'signed-out':
        if (previous !== 'signed-out' || this.knownSub !== undefined) this.discard();
        break;
      case 'expired':
        this.knownSub = state.user.sub;
        break;
      case 'signed-in':
        this.connected(state.user.sub, previous);
        break;
      case 'signing-in':
        break;
    }
  }

  private discard(): void {
    this.epoch += 1;
    this.knownSub = undefined;
    this.repo.purge();
  }

  private connected(sub: string, previous: AuthState['status']): void {
    const switched = this.knownSub !== undefined && this.knownSub !== sub;
    if (previous === 'signed-in' && !switched) return;
    this.epoch += 1;
    const epoch = this.epoch;
    if (switched) this.repo.purge();
    this.knownSub = sub;
    void this.afterConnect(epoch);
  }

  private async afterConnect(epoch: number): Promise<void> {
    this.queue.resume();
    await this.queue.idle();
    if (epoch !== this.epoch) return;
    await this.repo.refreshAll();
  }
}
