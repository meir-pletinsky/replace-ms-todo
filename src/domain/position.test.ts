import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { compareByPosition, comparePositions } from '../domain/position';

describe('position comparison (test 31)', () => {
  it('compares 20-digit values as strings', () => {
    const a = '00000000000000000010';
    const b = '00000000000000000009';
    expect(comparePositions(a, b)).toBe(1);
    expect(comparePositions(b, a)).toBe(-1);
    expect(comparePositions(a, a)).toBe(0);
  });

  it('differs from numeric comparison beyond the safe-integer range', () => {
    const x = '12345678901234567891';
    const y = '12345678901234567890';
    expect(Number(x) === Number(y)).toBe(true);
    expect(comparePositions(x, y)).toBe(1);
  });

  it('is a consistent total order for equal-length digit strings (property)', () => {
    const digits = fc.stringMatching(/^[0-9]{20}$/);
    fc.assert(
      fc.property(digits, digits, (a, b) => {
        expect(comparePositions(a, b)).toBe(-comparePositions(b, a));
        expect(comparePositions(a, b) < 0).toBe(BigInt(a) < BigInt(b));
      }),
    );
  });

  it('breaks ties by id for deterministic ordering', () => {
    const list = [
      { id: 'b', position: '1' },
      { id: 'a', position: '1' },
      { id: 'c', position: '0' },
    ].sort(compareByPosition);
    expect(list.map((t) => t.id)).toEqual(['c', 'a', 'b']);
  });
});
