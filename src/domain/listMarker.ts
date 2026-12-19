import { normalizeUserText, type TitleProblem } from './title';
import { MAX_TITLE_LENGTH, type ListView, type TaskList } from './types';

/**
 * The one marker the app stores on a list: U+1F504 followed by U+0020 at the very start of the
 * Google TaskList title means "imported from Microsoft To Do". The app never shows it; it is
 * visible in the Google Tasks apps only.
 */
export const IMPORTED_MARKER = '\u{1F504} ';

/** Documented limit of `TaskList.title` (1,024 characters); counted in UTF-16 code units. */
export const MAX_LIST_TITLE_LENGTH = MAX_TITLE_LENGTH;

/** Longest list name that still fits when the marker is added. */
export const MAX_LIST_NAME_LENGTH = MAX_LIST_TITLE_LENGTH - IMPORTED_MARKER.length;

/** Only one leading marker is recognised, so `🔄 🔄 Name` is an imported list called `🔄 Name`. */
export function decodeListTitle(raw: string): { imported: boolean; name: string } {
  const imported = raw.startsWith(IMPORTED_MARKER);
  return { imported, name: imported ? raw.slice(IMPORTED_MARKER.length) : raw };
}

export function encodeListTitle(name: string, imported: boolean): string {
  return imported ? IMPORTED_MARKER + name : name;
}

/** Adds or removes the marker on a raw title; both directions are idempotent. */
export function setImportedOnRawListTitle(raw: string, imported: boolean): string {
  return encodeListTitle(decodeListTitle(raw).name, imported);
}

export function isImportedListTitle(raw: string): boolean {
  return raw.startsWith(IMPORTED_MARKER);
}

/**
 * Cleans a typed list name: trims it and drops leading markers, so a name can never turn a list
 * into an imported one by accident. Display names therefore never start with the marker.
 */
export function sanitizeListName(raw: string): string {
  let name = normalizeUserText(raw);
  while (name.startsWith(IMPORTED_MARKER)) name = name.slice(IMPORTED_MARKER.length).trimStart();
  return name;
}

/** The length limit applies to the stored title, so the marker counts against the name. */
export function validateListName(name: string, imported: boolean): TitleProblem | null {
  if (name.trim().length === 0) return 'empty';
  return encodeListTitle(name, imported).length > MAX_LIST_TITLE_LENGTH ? 'too_long' : null;
}

/** What the UI works with: the display name, without the marker, plus the flag. */
export function toListView(list: TaskList): ListView {
  const { imported, name } = decodeListTitle(list.title);
  return { ...list, title: name, imported };
}
