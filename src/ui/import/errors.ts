import { isGraphError } from '../../import/graphClient';
import { ImportFileError } from '../../import/exportFile';
import { MicrosoftAuthError } from '../../import/microsoftAuth';
import type { MessageKey } from '../../i18n';

type Translate = (key: MessageKey) => string;

export function describeMicrosoftError(error: unknown, t: Translate): string {
  if (error instanceof MicrosoftAuthError) {
    switch (error.kind) {
      case 'not_configured':
        return t('import.ms.notConfigured');
      case 'denied':
        return t('import.error.denied');
      case 'popup_closed':
        return t('import.error.popup_closed');
      case 'popup_blocked':
        return t('import.error.popup_blocked');
      case 'timeout':
        return t('import.error.timeout');
      case 'load_failed':
        return t('import.error.load_failed');
      case 'unknown':
        return t('import.error.unknown');
    }
  }
  return t('import.error.unknown');
}

/** Failures while reading from Microsoft Graph (after a successful sign-in). */
export function describeGraphError(error: unknown, t: Translate): string {
  if (error instanceof MicrosoftAuthError) return describeMicrosoftError(error, t);
  if (isGraphError(error)) {
    switch (error.kind) {
      case 'auth':
        return t('import.error.graph.auth');
      case 'forbidden':
        return t('import.error.graph.forbidden');
      case 'rate_limited':
        return t('import.error.graph.rate_limited');
      case 'server':
        return t('import.error.graph.server');
      case 'network':
        return t('import.error.graph.network');
      case 'timeout':
        return t('import.error.graph.timeout');
      case 'not_found':
      case 'bad_request':
      case 'aborted':
      case 'invalid_response':
        return t('import.error.graph.generic');
    }
  }
  return t('import.error.graph.generic');
}

export function describeFileError(error: unknown, t: Translate): string {
  if (error instanceof ImportFileError) {
    switch (error.problem) {
      case 'too_large':
        return t('import.error.file.too_large');
      case 'not_json':
        return t('import.error.file.not_json');
      case 'wrong_format':
        return t('import.error.file.wrong_format');
      case 'unsupported_version':
        return t('import.error.file.unsupported_version');
      case 'invalid':
        return t('import.error.file.invalid');
      case 'too_many':
        return t('import.error.file.too_many');
    }
  }
  return t('import.error.file.read');
}
