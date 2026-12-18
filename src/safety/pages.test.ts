import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Plugin } from 'vite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  APP_CSP_DIRECTIVES,
  REDIRECT_CSP_DIRECTIVES,
  STATIC_PAGE_CSP_DIRECTIVES,
  serializeCsp,
} from '../../tools/csp';
import config from '../../vite.config';
import { TASKS_API_BASE } from '../api/tasksClient';
import { GOOGLE_GIS_URL, GOOGLE_USERINFO_URL } from '../auth/google';
import { GRAPH_ORIGIN } from '../import/graphClient';
import { MICROSOFT_AUTHORITY } from '../import/microsoftAuth';

const read = (name: string): string => readFileSync(join(process.cwd(), name), 'utf8');
const origin = (url: string): string => new URL(url).origin;

type ConfigEnv = Parameters<typeof config>[0];
const resolveConfig = (command: 'build' | 'serve', mode: string, isPreview = false) =>
  config({ command, mode, isSsrBuild: false, isPreview } as ConfigEnv) as {
    base: string;
    plugins: Plugin[];
    define: Record<string, string>;
  };

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('Content-Security-Policy (acceptance 41)', () => {
  const all = {
    app: APP_CSP_DIRECTIVES,
    redirect: REDIRECT_CSP_DIRECTIVES,
    static: STATIC_PAGE_CSP_DIRECTIVES,
  };

  it.each(Object.entries(all))('%s CSP denies everything it does not name', (_name, csp) => {
    expect(csp['default-src']).toEqual(["'none'"]);
    expect(csp['object-src']).toEqual(["'none'"]);
    expect(csp['form-action']).toEqual(["'none'"]);
    const text = serializeCsp(csp);
    expect(text).not.toContain("'unsafe-eval'");
    expect(text).not.toMatch(/(^|\s)(\*|https?:)(\s|;|$)/);
    expect(csp['script-src'] ?? []).not.toContain("'unsafe-inline'");
  });

  it('lets the app talk only to Google (Tasks, identity) and Microsoft (import) hosts', () => {
    const connect = APP_CSP_DIRECTIVES['connect-src'] ?? [];
    expect([...connect].sort()).toEqual(
      [
        "'self'",
        origin(TASKS_API_BASE),
        origin(GOOGLE_USERINFO_URL),
        origin(GOOGLE_GIS_URL),
        origin(GRAPH_ORIGIN),
        origin(MICROSOFT_AUTHORITY),
      ].sort(),
    );
    expect(APP_CSP_DIRECTIVES['script-src']).toEqual(["'self'", GOOGLE_GIS_URL]);
  });

  it('gives the sign-in landing page and the privacy page no network access at all', () => {
    expect(REDIRECT_CSP_DIRECTIVES['connect-src']).toBeUndefined();
    expect(REDIRECT_CSP_DIRECTIVES['script-src']).toEqual(["'self'"]);
    expect(STATIC_PAGE_CSP_DIRECTIVES['connect-src']).toBeUndefined();
    expect(STATIC_PAGE_CSP_DIRECTIVES['script-src']).toBeUndefined();
  });

  it('serialises directives in the meta-tag syntax', () => {
    expect(serializeCsp({ 'default-src': ["'none'"], 'img-src': ["'self'", 'data:'] })).toBe(
      "default-src 'none'; img-src 'self' data:",
    );
  });
});

describe('HTML pages', () => {
  it.each(['index.html', 'redirect.html', 'privacy.html'])(
    '%s has no inline script or event handler that the CSP would block',
    (page) => {
      const html = read(page);
      expect(html).toMatch(/<html lang="en"/);
      const scripts = [...html.matchAll(/<script\b[^>]*>/g)].map((match) => match[0]);
      for (const script of scripts) expect(script).toMatch(/\bsrc="/);
      expect(html).not.toMatch(/\son[a-z]+\s*=/i);
      expect(html).not.toMatch(/javascript:/i);
      expect(html).not.toMatch(/<form\b/i);
    },
  );

  it('loads the app and the sign-in landing page from their own modules', () => {
    expect(read('index.html')).toContain('src="/src/main.tsx"');
    expect(read('redirect.html')).toContain('src="/src/redirect-main.ts"');
  });

  it('links the privacy notice relative to the base path', () => {
    const privacy = read('privacy.html');
    expect(privacy).toMatch(/AltToDo/);
    expect(privacy).not.toMatch(/<script\b/);
  });
});

describe('Vite build configuration (acceptance 41)', () => {
  it('builds for the GitHub Pages base path and serves locally from the root', () => {
    expect(resolveConfig('build', 'production').base).toBe('/replace-ms-todo/');
    expect(resolveConfig('serve', 'development').base).toBe('/');
  });

  it('previews a build under the same base path it was built for', () => {
    expect(resolveConfig('serve', 'fake', true).base).toBe('/replace-ms-todo/');
  });

  it('never defines the fake backend in a production build', () => {
    expect(resolveConfig('build', 'production').define['__FAKE_BACKEND__']).toBe('false');
    expect(resolveConfig('serve', 'development').define['__FAKE_BACKEND__']).toBe('false');
  });

  it('enables the fake backend only for the explicit fake mode', () => {
    expect(resolveConfig('build', 'fake').define['__FAKE_BACKEND__']).toBe('true');
    vi.stubEnv('VITE_FAKE_BACKEND', '1');
    expect(resolveConfig('serve', 'development').define['__FAKE_BACKEND__']).toBe('true');
  });

  it('refuses to build production with the fake backend requested', () => {
    vi.stubEnv('VITE_FAKE_BACKEND', '1');
    expect(() => resolveConfig('build', 'production')).toThrow(/never be enabled/);
  });

  describe('CSP meta injection', () => {
    const transform = (filename: string): string => {
      const plugin = resolveConfig('build', 'production').plugins.find(
        (entry): entry is Plugin => !Array.isArray(entry) && entry.name === 'alttodo-csp-meta',
      );
      const hook = plugin?.transformIndexHtml as {
        handler: (html: string, ctx: { filename: string }) => string;
      };
      return hook.handler('<html><head>\n</head></html>', { filename });
    };
    const policyOf = (html: string): string => /content="([^"]+)"/.exec(html)?.[1] ?? 'no policy';

    it.each([
      ['/repo/index.html', APP_CSP_DIRECTIVES],
      ['C:\\repo\\redirect.html', REDIRECT_CSP_DIRECTIVES],
      ['/repo/privacy.html', STATIC_PAGE_CSP_DIRECTIVES],
    ])('puts the matching policy into %s', (filename, directives) => {
      const html = transform(filename);
      expect(html).toMatch(/<head>\s*<meta http-equiv="Content-Security-Policy"/);
      expect(policyOf(html)).toBe(serializeCsp(directives));
    });
  });
});
