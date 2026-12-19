import { describe, expect, it } from 'vitest';
import type { BuildInfo } from '../buildInfo';
import { CATALOGS, type LanguageCode } from '../i18n';
import { createTranslator } from '../i18n/messages';
import {
  buildVersionLine,
  formatBuildTime,
  parseBuildTime,
  type VersionSegment,
} from './versionFormat';

const SHA = '1a65c61d3f4b5a6978c0d1e2f3a4b5c6d7e8f901';
const ISO = '2026-12-12T16:33:00.000Z';
const URL = `https://github.com/meir-pletinsky/replace-ms-todo/commit/${SHA}`;

const real: BuildInfo = { shortSha: '1a65c61', fullSha: SHA, builtAt: ISO, commitUrl: URL };
const dev: BuildInfo = { shortSha: 'dev', fullSha: 'dev', builtAt: ISO, commitUrl: '' };

const translate = (lang: LanguageCode) => createTranslator(CATALOGS[lang], lang);
const plain = (value: string): string => value.replace(/\s/g, ' ');
const line = (info: BuildInfo, lang: LanguageCode, timeZone = 'Asia/Jerusalem') =>
  buildVersionLine(info, translate(lang), lang, timeZone);
const text = (segments: VersionSegment[]): string => plain(segments.map((s) => s.text).join(''));

describe('formatBuildTime', () => {
  it('renders the same instant in the viewer’s time zone, 24h where the locale uses it', () => {
    const date = new Date(ISO);
    expect(plain(formatBuildTime(date, 'ru', 'Asia/Jerusalem'))).toBe('12.12.2026, 18:33');
    expect(plain(formatBuildTime(date, 'he', 'Asia/Jerusalem'))).toBe('12.12.2026, 18:33');
    expect(plain(formatBuildTime(date, 'en', 'Asia/Jerusalem'))).toMatch(
      /^12\/12\/2026, 06:33 PM$/,
    );
    expect(plain(formatBuildTime(date, 'ru', 'UTC'))).toBe('12.12.2026, 16:33');
    expect(plain(formatBuildTime(date, 'ru', 'America/New_York'))).toBe('12.12.2026, 11:33');
  });

  it('falls back to the ISO string when the locale or zone is unusable', () => {
    const date = new Date(ISO);
    expect(formatBuildTime(date, 'not a locale!!')).toBe(ISO);
    expect(formatBuildTime(date, 'en', 'Not/AZone')).toBe(ISO);
  });
});

describe('parseBuildTime', () => {
  it('accepts only a valid ISO-8601 UTC instant', () => {
    expect(parseBuildTime(ISO)?.toISOString()).toBe(ISO);
    expect(parseBuildTime('2026-12-12T16:33:00Z')?.toISOString()).toBe('2026-12-12T16:33:00.000Z');
    for (const bad of [
      undefined,
      '',
      'yesterday',
      '2026-12-12',
      '2026-12-12T16:33:00+02:00',
      '2026-13-45T99:99:99Z',
      '__BUILD_TIME__',
    ]) {
      expect(parseBuildTime(bad), String(bad)).toBeNull();
    }
  });
});

describe('buildVersionLine', () => {
  it('builds the English line with a linked short hash and a tooltip', () => {
    const model = line(real, 'en');
    expect(model.segments.map((segment) => segment.kind)).toEqual(['text', 'hash', 'text', 'time']);
    expect(text(model.segments)).toBe('Version 1a65c61 · built 12/12/2026, 06:33 PM');
    expect(model.commitUrl).toBe(URL);
    expect(model.title).toBe(`Commit ${SHA}, built ${ISO}`);
  });

  it('builds the Hebrew and Russian lines from their own single messages', () => {
    const he = line(real, 'he');
    expect(he.segments.map((segment) => segment.kind)).toEqual(['text', 'hash', 'text', 'time']);
    expect(text(he.segments)).toBe('גרסה 1a65c61 · נבנתה 12.12.2026, 18:33');
    expect(line(real, 'ru').segments.map((segment) => segment.text)).toEqual([
      'Версия ',
      '1a65c61',
      ' · собрана ',
      expect.stringMatching(/^12\.12\.2026,\s18:33$/),
    ]);
  });

  it('lets a translation reorder or omit the parts, so nothing is concatenated here', () => {
    const reordered = buildVersionLine(
      real,
      (key, params) => (key === 'version.line' ? `[${params['time']}] <${params['hash']}>` : key),
      'en',
      'UTC',
    );
    expect(reordered.segments.map((segment) => segment.kind)).toEqual([
      'text',
      'time',
      'text',
      'hash',
      'text',
    ]);
    expect(text(reordered.segments)).toBe('[12/12/2026, 04:33 PM] <1a65c61>');
  });

  it.each([undefined, '', 'not a date', '2026-13-45T99:99:99Z', '__BUILD_TIME__'])(
    'drops the time but keeps the version when the build time is %j',
    (builtAt) => {
      const model = line({ ...real, builtAt: builtAt as string }, 'en');
      expect(text(model.segments)).toBe('Version 1a65c61');
      expect(model.segments.map((segment) => segment.kind)).toEqual(['text', 'hash']);
      expect(model.title).toBe(`Commit ${SHA}`);
    },
  );

  it('shows dev builds as plain text with the build time', () => {
    const model = line(dev, 'en');
    expect(text(model.segments)).toBe('Version dev · built 12/12/2026, 06:33 PM');
    expect(model.commitUrl).toBeNull();
    expect(model.title).toBe(`Commit dev, built ${ISO}`);
  });

  it('only links to a commit page of the real repository host', () => {
    for (const commitUrl of [
      '',
      'https://evil.example/commit/' + SHA,
      'javascript:alert(1)',
      'http://github.com/a/b/commit/' + SHA,
      'https://github.com/a/b/commit/dev',
      'https://github.com/a/b/commit/' + SHA + '/../../x',
    ]) {
      expect(line({ ...real, commitUrl }, 'en').commitUrl, commitUrl).toBeNull();
    }
    expect(line({ ...real, commitUrl: URL }, 'en').commitUrl).toBe(URL);
    // A placeholder hash is never linked even when a URL is present.
    expect(line({ ...real, fullSha: 'dev', shortSha: 'dev' }, 'en').commitUrl).toBeNull();
  });
});
