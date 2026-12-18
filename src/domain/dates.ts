const YMD_PREFIX = /^(\d{4})-(\d{2})-(\d{2})/;
const YMD_EXACT = /^(\d{4})-(\d{2})-(\d{2})$/;

function daysInMonth(year: number, month: number): number {
  const lastDay = new Date(Date.UTC(2000, month, 0));
  lastDay.setUTCFullYear(year, month, 0);
  return lastDay.getUTCDate();
}

function validParts(y: number, m: number, d: number): boolean {
  return m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m);
}

export function isValidYmd(value: string): boolean {
  const match = YMD_EXACT.exec(value);
  return match !== null && validParts(Number(match[1]), Number(match[2]), Number(match[3]));
}

/**
 * Extracts the calendar date of a `due` timestamp. The time portion is ignored on purpose:
 * no `Date` is created from the timestamp, so there is no time-zone conversion (spec §7).
 */
export function ymdFromDue(due: string | null | undefined): string | null {
  if (!due) return null;
  const match = YMD_PREFIX.exec(due);
  if (!match) return null;
  const ymd = `${match[1]}-${match[2]}-${match[3]}`;
  return isValidYmd(ymd) ? ymd : null;
}

/** Serialises a calendar date as the UTC-midnight timestamp the Tasks API expects. */
export function dueFromYmd(ymd: string): string {
  if (!isValidYmd(ymd)) throw new RangeError(`Invalid calendar date: ${ymd}`);
  return `${ymd}T00:00:00.000Z`;
}

function pad(n: number, width: number): string {
  return String(n).padStart(width, '0');
}

/** "Today" is the viewer's local calendar date. */
export function todayYmd(now: Date = new Date()): string {
  return `${pad(now.getFullYear(), 4)}-${pad(now.getMonth() + 1, 2)}-${pad(now.getDate(), 2)}`;
}

export function compareYmd(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export type DueBucket = 'overdue' | 'today' | 'upcoming';

export function bucketForDue(ymd: string, today: string): DueBucket {
  const order = compareYmd(ymd, today);
  return order < 0 ? 'overdue' : order === 0 ? 'today' : 'upcoming';
}

/** Formats a calendar date identically in every time zone by formatting a UTC-midnight date in UTC. */
export function formatYmd(
  ymd: string,
  locale: string | string[] | undefined,
  options: Intl.DateTimeFormatOptions = { dateStyle: 'long' },
): string {
  const match = YMD_EXACT.exec(ymd);
  if (!match || !isValidYmd(ymd)) return ymd;
  const date = new Date(Date.UTC(2000, Number(match[2]) - 1, Number(match[3])));
  date.setUTCFullYear(Number(match[1]));
  return new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' }).format(date);
}

/** Reads the native read-only `deadline` field as a calendar date, tolerating unknown shapes. */
export function deadlineToYmd(deadline: unknown): string | null {
  if (typeof deadline === 'string') return ymdFromDue(deadline);
  if (deadline && typeof deadline === 'object') {
    const date = (deadline as { date?: { year?: unknown; month?: unknown; day?: unknown } }).date;
    if (
      date &&
      typeof date.year === 'number' &&
      typeof date.month === 'number' &&
      typeof date.day === 'number'
    ) {
      const ymd = `${pad(date.year, 4)}-${pad(date.month, 2)}-${pad(date.day, 2)}`;
      return isValidYmd(ymd) ? ymd : null;
    }
  }
  return null;
}
