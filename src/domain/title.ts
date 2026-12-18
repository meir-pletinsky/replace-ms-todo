import { MAX_NOTES_LENGTH, MAX_TITLE_LENGTH } from './types';

/** The one application-defined persistent marker: U+2B50 followed by U+0020 (spec §3). */
export const STAR = '\u2B50 ';

export function decodeTitle(raw: string): { important: boolean; text: string } {
  const important = raw.startsWith(STAR);
  return { important, text: important ? raw.slice(STAR.length) : raw };
}

export function encodeTitle(text: string, important: boolean): string {
  return important ? STAR + text : text;
}

export function setStarOnRawTitle(raw: string, important: boolean): string {
  const current = decodeTitle(raw);
  return encodeTitle(current.text, important);
}

export function isImportantTitle(raw: string): boolean {
  return raw.startsWith(STAR);
}

/** A star needs visible text after it, otherwise a native client may trim it away. */
export function canStarTitle(raw: string): boolean {
  return decodeTitle(raw).text.trim().length > 0;
}

export type TitleProblem = 'empty' | 'too_long';

/** Length is counted in UTF-16 code units (`string.length`) and includes the star prefix. */
export function validateRawTitle(raw: string): TitleProblem | null {
  if (raw.length > MAX_TITLE_LENGTH) return 'too_long';
  return null;
}

export function validateTitleText(text: string, important: boolean): TitleProblem | null {
  if (text.trim().length === 0) return 'empty';
  return validateRawTitle(encodeTitle(text, important));
}

export function validateNotes(notes: string): 'too_long' | null {
  return notes.length > MAX_NOTES_LENGTH ? 'too_long' : null;
}

export type StarResult =
  { ok: true; title: string } | { ok: false; reason: 'empty_text' | 'too_long' };

/** Computes the raw title after the user's explicit star action, without touching other text. */
export function computeStarredTitle(raw: string, important: boolean): StarResult {
  if (important && !canStarTitle(raw)) return { ok: false, reason: 'empty_text' };
  const title = setStarOnRawTitle(raw, important);
  if (title.length > MAX_TITLE_LENGTH) return { ok: false, reason: 'too_long' };
  return { ok: true, title };
}

/** Truncates to at most `max` UTF-16 code units without splitting a surrogate pair. */
export function truncateAtCodePoint(
  value: string,
  max: number,
): { value: string; truncated: boolean } {
  if (value.length <= max) return { value, truncated: false };
  let end = max;
  const last = value.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return { value: value.slice(0, end), truncated: true };
}

/** Normalises text typed by the user: surrounding whitespace is not stored. */
export function normalizeUserText(input: string): string {
  return input.trim();
}
