export type ValidationReason = 'empty' | 'too_long' | 'invalid_date' | 'missing' | 'invalid_parent';

/** A user input or state problem detected before (or instead of) calling the API. */
export class ValidationError extends Error {
  readonly reason: ValidationReason;

  constructor(reason: ValidationReason) {
    super(`Invalid input: ${reason}`);
    this.name = 'ValidationError';
    this.reason = reason;
  }
}

export function isValidationError(error: unknown): error is ValidationError {
  return error instanceof ValidationError;
}
