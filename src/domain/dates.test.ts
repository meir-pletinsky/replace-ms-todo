import { afterAll, describe, expect, it } from 'vitest';
import {
  bucketForDue,
  compareYmd,
  deadlineToYmd,
  dueFromYmd,
  formatYmd,
  isValidYmd,
  todayYmd,
  ymdFromDue,
} from '../domain/dates';

const TIME_ZONES = [
  { tz: 'America/Los_Angeles', winterOffsetMinutes: 480 },
  { tz: 'Asia/Jerusalem', winterOffsetMinutes: -120 },
  { tz: 'Pacific/Kiritimati', winterOffsetMinutes: -840 },
] as const;

const originalTz = process.env['TZ'];

afterAll(() => {
  if (originalTz === undefined) delete process.env['TZ'];
  else process.env['TZ'] = originalTz;
});

describe('due date parsing and serialisation', () => {
  it('takes the YYYY-MM-DD prefix without creating a Date', () => {
    expect(ymdFromDue('2026-12-18T00:00:00.000Z')).toBe('2026-12-18');
    expect(ymdFromDue('2026-12-18')).toBe('2026-12-18');
    expect(ymdFromDue('2026-12-18T23:59:59+14:00')).toBe('2026-12-18');
  });

  it('rejects missing and malformed values', () => {
    expect(ymdFromDue(undefined)).toBeNull();
    expect(ymdFromDue(null)).toBeNull();
    expect(ymdFromDue('')).toBeNull();
    expect(ymdFromDue('18/12/2026')).toBeNull();
    expect(ymdFromDue('2026-13-01T00:00:00.000Z')).toBeNull();
    expect(ymdFromDue('2026-02-30T00:00:00.000Z')).toBeNull();
  });

  it('validates calendar dates including leap years', () => {
    expect(isValidYmd('2028-02-29')).toBe(true);
    expect(isValidYmd('2026-02-29')).toBe(false);
    expect(isValidYmd('2100-02-29')).toBe(false);
    expect(isValidYmd('2000-02-29')).toBe(true);
    expect(isValidYmd('2026-00-10')).toBe(false);
    expect(isValidYmd('2026-04-31')).toBe(false);
    expect(isValidYmd('2026-1-1')).toBe(false);
  });

  it('serialises as UTC midnight and rejects invalid dates (test 30)', () => {
    expect(dueFromYmd('2026-12-18')).toBe('2026-12-18T00:00:00.000Z');
    expect(() => dueFromYmd('2026-02-30')).toThrow(RangeError);
  });

  it('compares and buckets lexically', () => {
    expect(compareYmd('2026-12-17', '2026-12-18')).toBe(-1);
    expect(compareYmd('2026-12-18', '2026-12-18')).toBe(0);
    expect(compareYmd('2027-01-01', '2026-12-31')).toBe(1);
    expect(bucketForDue('2026-12-17', '2026-12-18')).toBe('overdue');
    expect(bucketForDue('2026-12-18', '2026-12-18')).toBe('today');
    expect(bucketForDue('2026-12-19', '2026-12-18')).toBe('upcoming');
  });

  it('reads the native deadline in several shapes', () => {
    expect(deadlineToYmd({ date: { year: 2026, month: 12, day: 24 } })).toBe('2026-12-24');
    expect(deadlineToYmd('2026-12-24T00:00:00Z')).toBe('2026-12-24');
    expect(deadlineToYmd({ date: { year: 2026, month: 2, day: 31 } })).toBeNull();
    expect(deadlineToYmd({ date: {} })).toBeNull();
    expect(deadlineToYmd(undefined)).toBeNull();
    expect(deadlineToYmd(42)).toBeNull();
  });

  it('formats unusual years and invalid input safely', () => {
    expect(
      formatYmd('0099-03-04', 'en', { year: 'numeric', month: 'numeric', day: 'numeric' }),
    ).toContain('99');
    expect(formatYmd('not-a-date', 'en')).toBe('not-a-date');
    expect(formatYmd('2026-02-30', 'en')).toBe('2026-02-30');
  });
});

describe.each(TIME_ZONES)('time zone $tz (test 29)', ({ tz, winterOffsetMinutes }) => {
  const setZone = () => {
    process.env['TZ'] = tz;
    expect(new Date(2026, 11, 18, 12).getTimezoneOffset()).toBe(winterOffsetMinutes);
  };

  it('shows 18 December for due 2026-12-18T00:00:00.000Z in every zone', () => {
    setZone();
    expect(formatYmd(ymdFromDue('2026-12-18T00:00:00.000Z') ?? '', 'en-US')).toBe(
      'December 18, 2026',
    );
    expect(formatYmd('2026-12-18', 'en-US', { day: 'numeric', month: 'long' })).toBe('December 18');
    expect(formatYmd('2026-12-18', 'he', { day: 'numeric', month: 'long' })).toContain('18');
    expect(formatYmd('2026-12-18', 'ru', { day: 'numeric', month: 'long' })).toContain('18');
  });

  it('computes "today" from the local calendar date', () => {
    setZone();
    expect(todayYmd(new Date(2026, 11, 18, 0, 30))).toBe('2026-12-18');
    expect(todayYmd(new Date(2026, 11, 18, 23, 30))).toBe('2026-12-18');
    expect(todayYmd(new Date(2026, 0, 5, 9))).toBe('2026-01-05');
  });

  it('round-trips due values without a day shift', () => {
    setZone();
    for (const ymd of ['2026-01-01', '2026-12-31', '2028-02-29', '2026-03-29', '2026-10-25']) {
      expect(ymdFromDue(dueFromYmd(ymd))).toBe(ymd);
    }
  });
});
