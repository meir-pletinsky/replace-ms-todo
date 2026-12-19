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

/** A minimal bundle that satisfies every rule; tests override one file to break one rule. */
function cleanBundle(): Files {
  return {
    'index.html': `<html><head>${CSP(APP_CSP_DIRECTIVES)}${ICON_LINKS}</head><body><script type="module" src="/assets/index-abc.js"></script></body></html>`,
    'redirect.html': `<html><head>${CSP(REDIRECT_CSP_DIRECTIVES)}</head><body></body></html>`,
    'privacy.html': `<html><head>${CSP(APP_CSP_DIRECTIVES)}${ICON_LINKS}</head><body>Privacy</body></html>`,
    'assets/index-abc.js': 'console.log("AltToDo");',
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
  for (const name of remove) delete files[name];
  return checkBundle(writeBundle(files));
};

afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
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
