import {
  CreateNotAppliedError,
  DiscardedError,
  UnconfirmedCreateError,
  isApiError,
} from '../api/errors';
import { isValidationError } from '../data/errors';
import type { MessageKey } from '../i18n';
import type { Params } from '../i18n/messages';
import { MAX_NOTES_LENGTH, MAX_TITLE_LENGTH } from '../domain/types';

export type ErrorContext = 'title' | 'notes' | 'star' | 'list';

type Translate = (key: MessageKey, params?: Params) => string;

/**
 * Turns an error from the data layer into a user-facing message. Returns `null` for errors that
 * must stay silent (work discarded by sign-out, requests cancelled on purpose).
 */
export function describeError(
  error: unknown,
  t: Translate,
  context: ErrorContext = 'title',
): string | null {
  if (error instanceof DiscardedError) return null;
  if (error instanceof CreateNotAppliedError) return t('error.createNotApplied');
  if (error instanceof UnconfirmedCreateError) return t('error.createUnconfirmed');
  if (isValidationError(error)) {
    switch (error.reason) {
      case 'empty':
        return context === 'star' ? t('error.starEmpty') : t('error.validation.empty');
      case 'too_long':
        if (context === 'star') return t('error.starTooLong');
        if (context === 'notes') return t('error.notesTooLong', { max: MAX_NOTES_LENGTH });
        if (context === 'title') return t('error.titleTooLong', { max: MAX_TITLE_LENGTH });
        return t('error.validation.too_long');
      case 'invalid_date':
        return t('error.validation.invalid_date');
      case 'missing':
        return t('error.validation.missing');
      case 'invalid_parent':
        return t('error.validation.invalid_parent');
    }
  }
  if (isApiError(error)) {
    switch (error.kind) {
      case 'aborted':
        return null;
      case 'auth':
        return t('error.auth');
      case 'forbidden':
        return t('error.forbidden');
      case 'not_found':
        return t('error.not_found');
      case 'rate_limited':
        return t('error.rate_limited');
      case 'server':
        return t('error.server');
      case 'network':
        return t('error.network');
      case 'timeout':
        return t('error.timeout');
      case 'bad_request':
        return t('error.bad_request');
      case 'conflict':
      case 'not_configured':
        return t('error.generic');
    }
  }
  return t('error.generic');
}
