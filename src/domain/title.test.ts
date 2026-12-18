import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  STAR,
  canStarTitle,
  computeStarredTitle,
  decodeTitle,
  encodeTitle,
  isImportantTitle,
  normalizeUserText,
  setStarOnRawTitle,
  truncateAtCodePoint,
  validateNotes,
  validateRawTitle,
  validateTitleText,
} from '../domain/title';
import { MAX_NOTES_LENGTH, MAX_TITLE_LENGTH } from '../domain/types';

describe('title codec', () => {
  it('uses exactly U+2B50 followed by U+0020', () => {
    expect(STAR).toBe('\u2B50\u0020');
    expect(STAR.length).toBe(2);
  });

  it('decodes important and normal titles (tests 1-3)', () => {
    expect(decodeTitle('Sample Task Title')).toEqual({
      important: false,
      text: 'Sample Task Title',
    });
    expect(decodeTitle('⭐ Sample Task Title')).toEqual({
      important: true,
      text: 'Sample Task Title',
    });
    expect(encodeTitle('Sample Task Title', true)).toBe('⭐ Sample Task Title');
    expect(encodeTitle('Sample Task Title', false)).toBe('Sample Task Title');
    expect(setStarOnRawTitle('Sample Task Title', true)).toBe('⭐ Sample Task Title');
    expect(setStarOnRawTitle('⭐ Sample Task Title', false)).toBe('Sample Task Title');
  });

  it('does not recognise look-alikes (test 8)', () => {
    for (const raw of [
      '⭐',
      '⭐Task',
      '\u2B50\uFE0F Task',
      '🌟 Task',
      ' ⭐ Task',
      '⭐  '.slice(0, 1),
    ]) {
      expect(isImportantTitle(raw), raw).toBe(false);
      expect(decodeTitle(raw)).toEqual({ important: false, text: raw });
    }
  });

  it('matches once at position 0 and removes a single prefix', () => {
    expect(decodeTitle('⭐ ⭐ Twice')).toEqual({ important: true, text: '⭐ Twice' });
    expect(setStarOnRawTitle('⭐ ⭐ Twice', false)).toBe('⭐ Twice');
    expect(setStarOnRawTitle('⭐ ⭐ Twice', true)).toBe('⭐ ⭐ Twice');
    expect(setStarOnRawTitle('  Task 🙂 ', true)).toBe('⭐   Task 🙂 ');
  });

  it('round-trips for any text (property)', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary' }), fc.boolean(), (text, important) => {
        const raw = encodeTitle(text, important);
        const decoded = decodeTitle(raw);
        expect(decoded.important).toBe(important || text.startsWith(STAR));
        // decoding then re-encoding never changes the raw title
        expect(encodeTitle(decoded.text, decoded.important)).toBe(raw);
      }),
    );
  });

  it('toggling is idempotent and only touches one prefix (property)', () => {
    fc.assert(
      fc.property(fc.string(), (raw) => {
        const on = setStarOnRawTitle(raw, true);
        expect(isImportantTitle(on)).toBe(true);
        expect(setStarOnRawTitle(on, true)).toBe(on);
        const off = setStarOnRawTitle(on, false);
        expect(off.length).toBeLessThanOrEqual(on.length);
        expect(on.length - off.length === 2 || on === off).toBe(true);
      }),
    );
  });

  it('never invents metadata-like text in the title (test 10)', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 40 }), (text) => {
        const raw = encodeTitle(text, true);
        expect(raw.slice(STAR.length)).toBe(text);
      }),
    );
  });
});

describe('star rules', () => {
  it('disables starring for empty or whitespace-only text (test 33)', () => {
    expect(canStarTitle('')).toBe(false);
    expect(canStarTitle('   ')).toBe(false);
    expect(canStarTitle('⭐ ')).toBe(false);
    expect(canStarTitle('x')).toBe(true);
    expect(computeStarredTitle('', true)).toEqual({ ok: false, reason: 'empty_text' });
    expect(computeStarredTitle('⭐ ', false)).toEqual({ ok: true, title: '' });
  });

  it('fails safely at the 1,024 boundary including the prefix (test 9)', () => {
    const fits = 'a'.repeat(MAX_TITLE_LENGTH - STAR.length);
    const tooLong = 'a'.repeat(MAX_TITLE_LENGTH - STAR.length + 1);
    expect(computeStarredTitle(fits, true)).toEqual({ ok: true, title: STAR + fits });
    expect(computeStarredTitle(tooLong, true)).toEqual({ ok: false, reason: 'too_long' });
    expect(computeStarredTitle(tooLong, false)).toEqual({ ok: true, title: tooLong });
  });

  it('validates titles and notes limits', () => {
    expect(validateRawTitle('a'.repeat(MAX_TITLE_LENGTH))).toBeNull();
    expect(validateRawTitle('a'.repeat(MAX_TITLE_LENGTH + 1))).toBe('too_long');
    expect(validateTitleText('  ', false)).toBe('empty');
    expect(validateTitleText('a'.repeat(MAX_TITLE_LENGTH - 1), true)).toBe('too_long');
    expect(validateTitleText('a'.repeat(MAX_TITLE_LENGTH - 2), true)).toBeNull();
    expect(validateNotes('a'.repeat(MAX_NOTES_LENGTH))).toBeNull();
    expect(validateNotes('a'.repeat(MAX_NOTES_LENGTH + 1))).toBe('too_long');
  });

  it('normalises typed text by trimming only the surrounding whitespace', () => {
    expect(normalizeUserText('  Sample Task Title \n')).toBe('Sample Task Title');
  });
});

describe('truncateAtCodePoint', () => {
  it('returns short values untouched', () => {
    expect(truncateAtCodePoint('abc', 5)).toEqual({ value: 'abc', truncated: false });
  });

  it('never splits a surrogate pair', () => {
    const value = 'ab😀cd';
    expect(truncateAtCodePoint(value, 3)).toEqual({ value: 'ab', truncated: true });
    expect(truncateAtCodePoint(value, 4)).toEqual({ value: 'ab😀', truncated: true });
  });

  it('result is always within the limit and well-formed (property)', () => {
    fc.assert(
      fc.property(
        fc.string({ unit: 'binary', maxLength: 60 }),
        fc.integer({ min: 1, max: 40 }),
        (s, max) => {
          const result = truncateAtCodePoint(s, max);
          expect(result.value.length).toBeLessThanOrEqual(max);
          expect(s.startsWith(result.value)).toBe(true);
          const last = result.value.charCodeAt(result.value.length - 1);
          if (result.truncated) expect(last >= 0xd800 && last <= 0xdbff).toBe(false);
        },
      ),
    );
  });
});
