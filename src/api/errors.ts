export type ApiErrorKind =
  | 'auth'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'rate_limited'
  | 'server'
  | 'bad_request'
  | 'network'
  | 'timeout'
  | 'aborted'
  | 'not_configured';

export interface ApiErrorInit {
  kind: ApiErrorKind;
  message?: string;
  status?: number;
  reason?: string;
  /** True when a non-idempotent request may or may not have been processed (spec §6). */
  ambiguous?: boolean;
  retryAfterMs?: number;
  cause?: unknown;
}

export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly status: number | undefined;
  readonly reason: string | undefined;
  readonly ambiguous: boolean;
  readonly retryAfterMs: number | undefined;

  constructor(init: ApiErrorInit) {
    super(init.message ?? init.kind, init.cause === undefined ? undefined : { cause: init.cause });
    this.name = 'ApiError';
    this.kind = init.kind;
    this.status = init.status;
    this.reason = init.reason;
    this.ambiguous = init.ambiguous ?? false;
    this.retryAfterMs = init.retryAfterMs;
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

export function isAuthError(error: unknown): error is ApiError {
  return isApiError(error) && error.kind === 'auth';
}

export function isNotFound(error: unknown): boolean {
  return isApiError(error) && error.kind === 'not_found';
}

/** Thrown to callers whose queued work was discarded (sign-out or account switch). */
export class DiscardedError extends Error {
  constructor(message = 'The pending change was discarded.') {
    super(message);
    this.name = 'DiscardedError';
  }
}

/** A task creation whose outcome could not be determined even after refreshing the list. */
export class UnconfirmedCreateError extends Error {
  override readonly cause: unknown;
  constructor(cause: unknown, message = 'It is not known whether the item was created.') {
    super(message);
    this.name = 'UnconfirmedCreateError';
    this.cause = cause;
  }
}

/** A creation that was verified to have not happened after an ambiguous failure. */
export class CreateNotAppliedError extends Error {
  override readonly cause: unknown;
  constructor(cause: unknown) {
    super('The item was not created.');
    this.name = 'CreateNotAppliedError';
    this.cause = cause;
  }
}
