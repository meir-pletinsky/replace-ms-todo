import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkBundle, FAKE_BACKEND_SENTINEL } from '../../scripts/check-bundle.mjs';
import { FAKE_BACKEND_SENTINEL as FAKE_SERVER_SENTINEL } from '../fake/fakeTasksServer';
import { APP_CSP_DIRECTIVES, REDIRECT_CSP_DIRECTIVES, serializeCsp } from '../../tools/csp';

const CSP = (directives: Record<string, string[]>) =>
  `<meta http-equiv="Content-Security-Policy" content="${serializeCsp(directives)}" />`;

const directories: string[] = [];

type Files = Record<string, string>;

const ICON_LINKS = [
  '<link rel="icon" type="image/svg+xml" href="/favicon.svg" />',
  '<link rel="icon" type="image/x-icon" href="/favicon.ico" />',
  '<link rel="apple-touch-icon" href="/apple-touch-icon.png" />',
].join('');

const FULL = '1a65c61d3f4b5a6978c0d1e2f3a4b5c6d7e8f901';
const SHORT = FULL.slice(0, 7);
const BUILT = '2026-12-12T16:33:00.000Z';

const META = `var B={shortSha:\`${SHORT}\`,fullSha:\`${FULL}\`,builtAt:\`${BUILT}\`,commitUrl:\`\`};`;

/** A minimal bundle that satisfies every rule; tests override one file to break one rule. */
function cleanBundle(): Files {
  return {
    'index.html': `<html><head>${CSP(APP_CSP_DIRECTIVES)}${ICON_LINKS}</head><body><script type="module" src="/assets/index-abc.js"></script></body></html>`,
    'redirect.html': `<html><head>${CSP(REDIRECT_CSP_DIRECTIVES)}</head><body></body></html>`,
    'privacy.html': `<html><head>${CSP(APP_CSP_DIRECTIVES)}${ICON_LINKS}</head><body>Privacy</body></html>`,
    'assets/index-abc.js': `console.log("AltToDo");${META}`,
    'favicon.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
    'favicon.ico': 'ico',
    'apple-touch-icon.png': 'png',
  };
}

function writeBundle(files: Files): string {
  const root = mkdtempSync(join(tmpdir(), 'alttodo-bundle-'));
  directories.push(root);
  for (const [name, content] of Object.entries(files)) {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
  return root;
}

const problemsWith = (overrides: Files, remove: string[] = []): string[] => {
  const files = { ...cleanBundle(), ...overrides };
  // A test that rewrites the script to break one rule keeps valid build metadata.
  if (overrides['assets/index-abc.js'] !== undefined) files['assets/index-abc.js'] += `;${META}`;
  for (const name of remove) delete files[name];
  return checkBundle(writeBundle(files));
};

const buildInfoProblems = (script: string, expectedSha?: string): string[] =>
  checkBundle(
    writeBundle({ ...cleanBundle(), 'assets/index-abc.js': script }),
    expectedSha ? { expectedSha } : {},
  );

afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('check-bundle build metadata (version footer)', () => {
  it('accepts the commit and time the build baked in, in any minifier quoting style', () => {
    expect(buildInfoProblems(META, FULL)).toEqual([]);
    const quoted = `var B={"shortSha":"${SHORT}","fullSha":"${FULL}","builtAt":"${BUILT}","commitUrl":""};`;
    expect(buildInfoProblems(quoted, FULL.toUpperCase())).toEqual([]);
  });

  it('accepts a dev build locally, where no commit is expected', () => {
    const dev = `var B={shortSha:\`dev\`,fullSha:\`dev\`,builtAt:\`${BUILT}\`,commitUrl:\`\`};`;
    expect(buildInfoProblems(dev)).toEqual([]);
  });

  it('fails when the placeholder was left in the bundle', () => {
    expect(buildInfoProblems('var B=__BUILD_INFO__;', FULL)).toEqual([
      'assets/index-abc.js: build metadata placeholder was not replaced at build time',
    ]);
    expect(buildInfoProblems('var B=__BUILD_INFO__;')).toHaveLength(1);
  });

  it('fails when the build time is missing or not an ISO-8601 UTC instant', () => {
    const withTime = (time: string) =>
      `var B={shortSha:\`${SHORT}\`,fullSha:\`${FULL}\`,builtAt:\`${time}\`};`;
    const missing = ['build metadata: no valid ISO-8601 UTC build time found'];
    expect(buildInfoProblems('console.log(1)', FULL)).toEqual(expect.arrayContaining(missing));
    for (const bad of [
      '',
      'yesterday',
      '2026-12-12',
      '2026-13-45T99:99:99Z',
      '2026-12-12T16:33:00+02:00',
    ]) {
      expect(buildInfoProblems(withTime(bad), FULL), bad).toEqual(missing);
    }
  });

  it('fails in CI when the bundle carries a different commit than the one being built', () => {
    const other = 'abcdef0123456789abcdef0123456789abcdef01';
    expect(buildInfoProblems(META, other)).toEqual([
      'build metadata: short commit abcdef0 not found',
      'build metadata: full commit SHA not found',
    ]);
    const dev = `var B={shortSha:\`dev\`,fullSha:\`dev\`,builtAt:\`${BUILT}\`};`;
    expect(buildInfoProblems(dev, FULL)).toEqual([
      `build metadata: short commit ${SHORT} not found`,
      'build metadata: full commit SHA not found',
    ]);
    expect(buildInfoProblems(META, 'not-a-sha')).toEqual([
      'build metadata: GITHUB_SHA is not a full commit SHA',
    ]);
  });

  it('fails locally when no commit hash is present at all', () => {
    expect(buildInfoProblems(`var B={builtAt:\`${BUILT}\`};`)).toEqual([
      'build metadata: no commit hash found',
    ]);
  });
});

describe('check-bundle (acceptance 41, spec §2)', () => {
  it('accepts a clean bundle', () => {
    expect(checkBundle(writeBundle(cleanBundle()))).toEqual([]);
  });

  it('looks for the same sentinel the fake backend ships', () => {
    expect(FAKE_BACKEND_SENTINEL).toBe(FAKE_SERVER_SENTINEL);
  });

  it('reports a missing build directory', () => {
    expect(checkBundle(join(tmpdir(), 'alttodo-no-such-dir'))).toEqual([
      expect.stringContaining('does not exist'),
    ]);
  });

  it('rejects a bundle that contains the fake backend', () => {
    expect(problemsWith({ 'assets/index-abc.js': `"${FAKE_BACKEND_SENTINEL}"` })).toEqual([
      'assets/index-abc.js: contains the fake backend',
    ]);
  });

  it.each([
    ['a Drive scope', 'https://www.googleapis.com/auth/drive.file', 'Drive scope'],
    ['the Drive host', 'https://drive.googleapis.com/drive/v3/files', 'Google Drive host'],
    ['a Sheets scope', 'https://www.googleapis.com/auth/spreadsheets', 'Sheets scope'],
    ['the Sheets host', 'https://sheets.googleapis.com/v4/spreadsheets', 'Google Sheets host'],
    ['a Calendar scope', 'https://www.googleapis.com/auth/calendar', 'Calendar scope'],
    ['the Calendar API', 'https://www.googleapis.com/calendar/v3/calendars', 'Calendar API'],
    ['Gmail', 'https://mail.google.com/', 'Gmail scope'],
    ['the Gmail host', 'https://gmail.googleapis.com/gmail/v1', 'Gmail host'],
    ['appDataFolder', "spaces:'appDataFolder'", 'appDataFolder'],
  ])('rejects %s', (_name, content, label) => {
    expect(problemsWith({ 'assets/index-abc.js': content })).toEqual([
      `assets/index-abc.js: references ${label}`,
    ]);
  });

  it.each([
    ['a Google client secret', 'GOCSPX-abcdefghijklmnop12345', 'Google OAuth client secret'],
    ['a client_secret field', '{"client_secret":"abcdefgh1234"}', 'client_secret'],
    ['a client_secret assignment', "client_secret = 'abcdefgh1234'", 'client_secret'],
    ['a private key', '-----BEGIN RSA PRIVATE KEY-----', 'private key'],
    ['a Google API key', `AIza${'a'.repeat(35)}`, 'Google API key'],
    ['a GitHub token', `ghp_${'a'.repeat(36)}`, 'GitHub token'],
  ])('rejects %s', (_name, content, label) => {
    expect(problemsWith({ 'assets/index-abc.js': content })).toEqual([
      `assets/index-abc.js: looks like it embeds a ${label}`,
    ]);
  });

  it('does not mistake OAuth parameter names in vendor code for secrets', () => {
    const msalStyle = 'de=`client_secret`,fe=`client_assertion`,pe=`client_assertion_type`';
    expect(problemsWith({ 'assets/index-abc.js': msalStyle })).toEqual([]);
  });

  it('rejects pages without a strong Content-Security-Policy meta tag', () => {
    expect(problemsWith({ 'index.html': '<html><head></head><body></body></html>' })).toEqual(
      expect.arrayContaining([
        'index.html: missing or weak Content-Security-Policy meta tag',
        expect.stringContaining('assets are not served'),
      ]),
    );
    expect(
      problemsWith({
        'privacy.html': `<meta http-equiv="Content-Security-Policy" content="default-src *" />${ICON_LINKS}`,
      }),
    ).toEqual(['privacy.html: missing or weak Content-Security-Policy meta tag']);
  });

  it('requires every page, including redirect.html', () => {
    expect(problemsWith({}, ['redirect.html'])).toEqual(['missing redirect.html']);
    expect(problemsWith({}, ['privacy.html'])).toEqual(['missing privacy.html']);
  });

  it('requires assets to be served from the site root', () => {
    expect(
      problemsWith({
        'index.html': `<html><head>${CSP(APP_CSP_DIRECTIVES)}${ICON_LINKS}</head><body><script src="./assets/index.js"></script></body></html>`,
      }),
    ).toEqual(['index.html: assets are not served from /']);
  });

  it('rejects pages that still point at the old github.io project path', () => {
    expect(
      problemsWith({
        'index.html': `<html><head>${CSP(APP_CSP_DIRECTIVES)}${ICON_LINKS}</head><body><script src="/assets/a.js"></script><script src="/replace-ms-todo/assets/index.js"></script></body></html>`,
      }),
    ).toEqual(['index.html: still references the old project path /replace-ms-todo/']);
  });

  it('requires the icon files and root-relative icon links on the pages that show the logo', () => {
    expect(problemsWith({}, ['favicon.ico', 'apple-touch-icon.png'])).toEqual([
      'missing icon file favicon.ico',
      'missing icon file apple-touch-icon.png',
    ]);
    expect(
      problemsWith({
        'privacy.html': `<html><head>${CSP(APP_CSP_DIRECTIVES)}<link rel="icon" href="favicon.svg" /></head></html>`,
      }),
    ).toEqual([
      'privacy.html: missing icon link /favicon.svg',
      'privacy.html: missing icon link /favicon.ico',
      'privacy.html: missing icon link /apple-touch-icon.png',
    ]);
  });
});
