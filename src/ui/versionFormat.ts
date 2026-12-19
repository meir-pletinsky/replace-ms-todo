import type { BuildInfo } from '../buildInfo';

export type VersionSegment =
  { kind: 'text'; text: string } | { kind: 'hash'; text: string } | { kind: 'time'; text: string };

export interface VersionLineModel {
  segments: VersionSegment[];
  /** Tooltip: the full SHA and the ISO build time. */
  title: string;
  /** Only set for a real commit SHA; `dev` builds are plain text. */
  commitUrl: string | null;
}

type Translate = (
  key: 'version.line' | 'version.lineNoTime' | 'version.title' | 'version.titleNoTime',
  params: Readonly<Record<string, string>>,
) => string;

// Private-use characters stand in for the hash and the time while the translated message is
// assembled, so a translation can reorder or omit them without any string concatenation here.
const HASH_MARK = '\uE000';
const TIME_MARK = '\uE001';

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const REAL_SHA = /^[0-9a-f]{40,64}$/i;
// Defence in depth: the link must point at a commit page, whatever was baked into the bundle.
const COMMIT_URL =
  /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/commit\/[0-9a-f]{40,64}$/i;

/** The ISO string as a valid date, or null when it is missing or malformed. */
export function parseBuildTime(iso: string | undefined): Date | null {
  if (typeof iso !== 'string' || !ISO_UTC.test(iso)) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Short date and time in the viewer's time zone and the locale's own hour cycle. */
export function formatBuildTime(date: Date, locale: string, timeZone?: string): string {
  try {
    return new Intl.DateTimeFormat(locale, {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      ...(timeZone ? { timeZone } : {}),
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

export function buildVersionLine(
  info: BuildInfo,
  t: Translate,
  locale: string,
  timeZone?: string,
): VersionLineModel {
  const date = parseBuildTime(info.builtAt);
  const time = date ? formatBuildTime(date, locale, timeZone) : null;
  const sha = info.fullSha || info.shortSha;

  const template = time
    ? t('version.line', { hash: HASH_MARK, time: TIME_MARK })
    : t('version.lineNoTime', { hash: HASH_MARK });
  const segments: VersionSegment[] = template
    .split(new RegExp(`(${HASH_MARK}|${TIME_MARK})`))
    .filter((part) => part !== '')
    .map((part): VersionSegment => {
      if (part === HASH_MARK) return { kind: 'hash', text: info.shortSha };
      if (part === TIME_MARK) return { kind: 'time', text: time ?? '' };
      return { kind: 'text', text: part };
    });

  const title = date
    ? t('version.title', { sha, iso: info.builtAt })
    : t('version.titleNoTime', { sha });
  const linkable = REAL_SHA.test(info.fullSha) && COMMIT_URL.test(info.commitUrl);
  return { segments, title, commitUrl: linkable ? info.commitUrl : null };
}
