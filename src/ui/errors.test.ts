import { describe, expect, it } from 'vitest';
import {
  ApiError,
  CreateNotAppliedError,
  DiscardedError,
  UnconfirmedCreateError,
  type ApiErrorKind,
} from '../api/errors';
import { ValidationError, type ValidationReason } from '../data/errors';
import { MAX_NOTES_LENGTH, MAX_TITLE_LENGTH } from '../domain/types';
import { describeError, type ErrorContext } from './errors';

const t = (key: string, params?: Record<string, unknown>): string =>
  params ? `${key}:${JSON.stringify(params)}` : key;
const describe_ = (error: unknown, context?: ErrorContext): string | null =>
  describeError(error, t as never, context);

describe('describeError', () => {
  it('stays silent for work that was cancelled on purpose', () => {
    expect(describe_(new DiscardedError())).toBeNull();
    expect(describe_(new ApiError({ kind: 'aborted' }))).toBeNull();
  });

  it('never claims an ambiguous create succeeded or failed', () => {
    expect(describe_(new CreateNotAppliedError(new Error('x')))).toBe('error.createNotApplied');
    expect(describe_(new UnconfirmedCreateError(new Error('x')))).toBe('error.createUnconfirmed');
  });

  it.each<[ApiErrorKind, string]>([
    ['auth', 'error.auth'],
    ['forbidden', 'error.forbidden'],
    ['not_found', 'error.not_found'],
    ['rate_limited', 'error.rate_limited'],
    ['server', 'error.server'],
    ['network', 'error.network'],
    ['timeout', 'error.timeout'],
    ['bad_request', 'error.bad_request'],
    ['conflict', 'error.generic'],
    ['not_configured', 'error.generic'],
  ])('maps %s API errors to a specific message', (kind, key) => {
    expect(describe_(new ApiError({ kind }))).toBe(key);
  });

  it('falls back to the generic message for unknown errors', () => {
    expect(describe_(new Error('boom'))).toBe('error.generic');
    expect(describe_('weird')).toBe('error.generic');
  });

  it.each<[ValidationReason, ErrorContext | undefined, string]>([
    ['empty', 'title', 'error.validation.empty'],
    ['empty', 'star', 'error.starEmpty'],
    ['too_long', 'star', 'error.starTooLong'],
    ['too_long', 'notes', `error.notesTooLong:{"max":${MAX_NOTES_LENGTH}}`],
    ['too_long', undefined, `error.titleTooLong:{"max":${MAX_TITLE_LENGTH}}`],
    ['too_long', 'list', 'error.validation.too_long'],
    ['invalid_date', 'title', 'error.validation.invalid_date'],
    ['missing', 'title', 'error.validation.missing'],
    ['invalid_parent', 'title', 'error.validation.invalid_parent'],
  ])('explains %s validation errors in the %s context', (reason, context, expected) => {
    expect(describe_(new ValidationError(reason), context)).toBe(expected);
  });
});
