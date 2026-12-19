import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  IMPORTED_MARKER,
  MAX_LIST_NAME_LENGTH,
  MAX_LIST_TITLE_LENGTH,
  decodeListTitle,
  encodeListTitle,
  isImportedListTitle,
  sanitizeListName,
  setImportedOnRawListTitle,
  toListView,
  validateListName,
} from './listMarker';

describe('list marker codec', () => {
  it('uses exactly U+1F504 followed by U+0020', () => {
    expect(IMPORTED_MARKER).toBe('\u{1F504}\u0020');
    expect(IMPORTED_MARKER.length).toBe(3);
    expect(MAX_LIST_NAME_LENGTH).toBe(MAX_LIST_TITLE_LENGTH - 3);
  });

  it('decodes and encodes imported and plain list titles', () => {
    expect(decodeListTitle('Groceries')).toEqual({ imported: false, name: 'Groceries' });
    expect(decodeListTitle('🔄 Groceries')).toEqual({ imported: true, name: 'Groceries' });
    expect(encodeListTitle('Groceries', true)).toBe('🔄 Groceries');
    expect(encodeListTitle('Groceries', false)).toBe('Groceries');
  });

  it('does not recognise look-alikes', () => {
    for (const raw of [
      '🔄',
      '🔄Groceries',
      '\u{1F504}\uFE0F Groceries',
      '🔁 Groceries',
      ' 🔄 Groceries',
    ]) {
      expect(isImportedListTitle(raw), raw).toBe(false);
      expect(decodeListTitle(raw)).toEqual({ imported: false, name: raw });
    }
  });

  it('does not mistake the task star for the list marker', () => {
    expect(decodeListTitle('⭐ Groceries')).toEqual({ imported: false, name: '⭐ Groceries' });
  });

  it('recognises one leading marker only', () => {
    expect(decodeListTitle('🔄 🔄 Twice')).toEqual({ imported: true, name: '🔄 Twice' });
    expect(setImportedOnRawListTitle('🔄 🔄 Twice', false)).toBe('🔄 Twice');
    expect(setImportedOnRawListTitle('🔄 🔄 Twice', true)).toBe('🔄 🔄 Twice');
  });

  it('adds and removes the marker idempotently', () => {
    expect(setImportedOnRawListTitle('Groceries', true)).toBe('🔄 Groceries');
    expect(setImportedOnRawListTitle('🔄 Groceries', true)).toBe('🔄 Groceries');
    expect(setImportedOnRawListTitle('🔄 Groceries', false)).toBe('Groceries');
    expect(setImportedOnRawListTitle('Groceries', false)).toBe('Groceries');
  });

  it('round-trips any name (property)', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary' }), fc.boolean(), (name, imported) => {
        const raw = encodeListTitle(name, imported);
        const decoded = decodeListTitle(raw);
        expect(decoded.imported).toBe(imported || name.startsWith(IMPORTED_MARKER));
        // decoding then re-encoding never changes the raw title
        expect(encodeListTitle(decoded.name, decoded.imported)).toBe(raw);
      }),
    );
  });

  it('toggling is idempotent and touches at most one prefix (property)', () => {
    fc.assert(
      fc.property(fc.string(), (raw) => {
        const on = setImportedOnRawListTitle(raw, true);
        expect(isImportedListTitle(on)).toBe(true);
        expect(setImportedOnRawListTitle(on, true)).toBe(on);
        const off = setImportedOnRawListTitle(on, false);
        expect(setImportedOnRawListTitle(off, false)).toBe(off);
        expect(on.length - off.length === IMPORTED_MARKER.length || on === off).toBe(true);
      }),
    );
  });

  it('never changes the visible name when toggling (property)', () => {
    fc.assert(
      fc.property(fc.string(), fc.boolean(), (raw, imported) => {
        expect(decodeListTitle(setImportedOnRawListTitle(raw, imported)).name).toBe(
          decodeListTitle(raw).name,
        );
      }),
    );
  });

  it('turns a native list into a view with the marker removed', () => {
    const list = { id: 'l1', title: '🔄 Groceries', etag: 'e' };
    expect(toListView(list)).toEqual({ id: 'l1', title: 'Groceries', etag: 'e', imported: true });
    expect(toListView({ id: 'l2', title: 'Work' })).toEqual({
      id: 'l2',
      title: 'Work',
      imported: false,
    });
  });
});

describe('typed list names', () => {
  it('trims and drops leading markers so a name can never mark a list by accident', () => {
    expect(sanitizeListName('  Groceries ')).toBe('Groceries');
    expect(sanitizeListName('🔄 Groceries')).toBe('Groceries');
    expect(sanitizeListName('  🔄 🔄   Groceries  ')).toBe('Groceries');
    expect(sanitizeListName('Groceries 🔄 more')).toBe('Groceries 🔄 more');
    expect(sanitizeListName('🔄Groceries')).toBe('🔄Groceries');
    expect(sanitizeListName('🔄 ')).toBe('🔄');
    expect(sanitizeListName('🔄 🔄 ')).toBe('🔄');
  });

  it('never yields a name that starts with the marker (property)', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary' }), (raw) => {
        const name = sanitizeListName(raw);
        expect(name.startsWith(IMPORTED_MARKER)).toBe(false);
        expect(sanitizeListName(name)).toBe(name);
        expect(decodeListTitle(encodeListTitle(name, false)).imported).toBe(false);
        expect(decodeListTitle(encodeListTitle(name, true))).toEqual({ imported: true, name });
      }),
    );
  });
});

describe('list name limit', () => {
  it('rejects empty names', () => {
    expect(validateListName('', false)).toBe('empty');
    expect(validateListName('   ', true)).toBe('empty');
  });

  it('counts the marker against the 1,024 limit', () => {
    const fits = 'a'.repeat(MAX_LIST_NAME_LENGTH);
    expect(validateListName(fits, true)).toBeNull();
    expect(validateListName(`${fits}a`, true)).toBe('too_long');
    expect(validateListName(`${fits}a`, false)).toBeNull();
    expect(validateListName('a'.repeat(MAX_LIST_TITLE_LENGTH + 1), false)).toBe('too_long');
  });
});
