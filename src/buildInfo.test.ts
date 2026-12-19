import { describe, expect, it } from 'vitest';
import { DEFAULT_REPOSITORY, resolveBuildInfo } from '../tools/buildInfo';

const SHA = 'ABCDEF0123456789abcdef0123456789ABCDEF01';
const OTHER = '0123456789abcdef0123456789abcdef01234567';
const NOW = () => new Date('2026-12-12T16:33:05.123Z');

describe('resolveBuildInfo', () => {
  it('prefers GITHUB_SHA over the local checkout and lower-cases it', () => {
    const info = resolveBuildInfo({ GITHUB_SHA: SHA }, () => OTHER, NOW);
    expect(info).toEqual({
      shortSha: 'abcdef0',
      fullSha: SHA.toLowerCase(),
      builtAt: '2026-12-12T16:33:05.123Z',
      commitUrl: `https://github.com/${DEFAULT_REPOSITORY}/commit/${SHA.toLowerCase()}`,
    });
  });

  it('uses the local checkout when GITHUB_SHA is not set', () => {
    const info = resolveBuildInfo({}, () => `${OTHER}\n`, NOW);
    expect(info.shortSha).toBe('0123456');
    expect(info.fullSha).toBe(OTHER);
  });

  it('falls back to dev, and never throws, when git is unavailable or answers nonsense', () => {
    const dev = {
      shortSha: 'dev',
      fullSha: 'dev',
      builtAt: '2026-12-12T16:33:05.123Z',
      commitUrl: '',
    };
    expect(resolveBuildInfo({}, () => undefined, NOW)).toEqual(dev);
    expect(resolveBuildInfo({}, () => 'fatal: not a git repository', NOW)).toEqual(dev);
    expect(resolveBuildInfo({ GITHUB_SHA: '' }, () => undefined, NOW)).toEqual(dev);
  });

  it('ignores a malformed GITHUB_SHA and uses the checkout instead', () => {
    expect(resolveBuildInfo({ GITHUB_SHA: 'not-a-sha' }, () => OTHER, NOW).fullSha).toBe(OTHER);
  });

  it('takes the repository from GITHUB_REPOSITORY only when it looks like owner/name', () => {
    const url = (repo: string | undefined) =>
      resolveBuildInfo({ GITHUB_SHA: SHA, GITHUB_REPOSITORY: repo }, () => undefined, NOW)
        .commitUrl;
    expect(url('someone/else')).toBe(`https://github.com/someone/else/commit/${SHA.toLowerCase()}`);
    for (const bad of [undefined, '', 'no-slash', 'a/b/c', 'evil.example/x?y=https://z', 'a b/c']) {
      expect(url(bad), String(bad)).toBe(
        `https://github.com/${DEFAULT_REPOSITORY}/commit/${SHA.toLowerCase()}`,
      );
    }
  });

  it('reads the real checkout without throwing when called with defaults', () => {
    const info = resolveBuildInfo();
    expect(info.shortSha === 'dev' || /^[0-9a-f]{7}$/.test(info.shortSha)).toBe(true);
    expect(new Date(info.builtAt).toISOString()).toBe(info.builtAt);
  });
});
