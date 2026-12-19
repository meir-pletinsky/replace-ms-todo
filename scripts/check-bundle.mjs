#!/usr/bin/env node
// Static checks on the production bundle (spec §2 and §11): no fake backend, no secrets,
// no forbidden Google scopes/hosts, CSP present, assets and icons served from the site root.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const FAKE_BACKEND_SENTINEL = 'ALTTODO_FAKE_BACKEND_SENTINEL_7f3a';
const BASE_PATH = '/';
const OLD_PROJECT_PATH = '/replace-ms-todo/';
const PAGES = ['index.html', 'redirect.html', 'privacy.html'];
// Pages that show a brand mark must link every icon from the site root (spec §9.1 / icon notes).
const ICON_PAGES = ['index.html', 'privacy.html'];
const ICON_FILES = ['favicon.svg', 'favicon.ico', 'apple-touch-icon.png'];

const FORBIDDEN = [
  { pattern: /drive\.googleapis\.com/i, label: 'Google Drive host' },
  { pattern: /sheets\.googleapis\.com/i, label: 'Google Sheets host' },
  { pattern: /gmail\.googleapis\.com/i, label: 'Gmail host' },
  { pattern: /mail\.google\.com/i, label: 'Gmail scope' },
  { pattern: /googleapis\.com\/auth\/drive/i, label: 'Drive scope' },
  { pattern: /googleapis\.com\/auth\/spreadsheets/i, label: 'Sheets scope' },
  { pattern: /googleapis\.com\/auth\/calendar/i, label: 'Calendar scope' },
  { pattern: /googleapis\.com\/calendar\/v3/i, label: 'Calendar API' },
  { pattern: /appDataFolder/, label: 'appDataFolder' },
];

const SECRETS = [
  { pattern: /GOCSPX-[A-Za-z0-9_-]{10,}/, label: 'Google OAuth client secret' },
  { pattern: /client_secret["'`]?\s*[:=]\s*["'`][^"'`\s]{8,}["'`]/i, label: 'client_secret' },
  { pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/, label: 'private key' },
  { pattern: /AIza[0-9A-Za-z_-]{35}/, label: 'Google API key' },
  { pattern: /ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}/, label: 'GitHub token' },
];

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
// Vite inlines the metadata as an object literal; the minifier may unquote keys and switch quotes.
const BUILD_FIELD = (name) =>
  new RegExp(`["'\`]?${name}["'\`]?\\s*:\\s*["'\`]([^"'\`]*)["'\`]`, 'g');
const BUILD_PLACEHOLDER = /\b__BUILD_INFO__\b/;

/**
 * The footer's build metadata must be baked into the bundle (never left as an undefined
 * placeholder). When the commit this build was made from is known (CI sets GITHUB_SHA), the
 * bundle must carry exactly that commit.
 * @returns {string[]} problems found in the app's JavaScript
 */
function checkBuildInfo(scripts, expectedSha) {
  const problems = [];
  const placeholder = scripts.find(({ content }) => BUILD_PLACEHOLDER.test(content));
  if (placeholder) {
    return [`${placeholder.rel}: build metadata placeholder was not replaced at build time`];
  }
  const values = (name) =>
    scripts.flatMap(({ content }) => [...content.matchAll(BUILD_FIELD(name))].map((m) => m[1]));
  const builtAt = values('builtAt').filter(
    (value) => ISO_UTC.test(value) && !Number.isNaN(Date.parse(value)),
  );
  if (builtAt.length === 0) problems.push('build metadata: no valid ISO-8601 UTC build time found');

  const shortShas = values('shortSha');
  const fullShas = values('fullSha');
  if (expectedSha) {
    const full = expectedSha.trim().toLowerCase();
    if (!/^[0-9a-f]{40,64}$/.test(full)) {
      problems.push('build metadata: GITHUB_SHA is not a full commit SHA');
    } else {
      if (!shortShas.includes(full.slice(0, 7))) {
        problems.push(`build metadata: short commit ${full.slice(0, 7)} not found`);
      }
      if (!fullShas.includes(full)) problems.push('build metadata: full commit SHA not found');
    }
  } else if (shortShas.length === 0 || fullShas.length === 0) {
    problems.push('build metadata: no commit hash found');
  }
  return problems;
}

/**
 * @param {string} distDir
 * @param {{ expectedSha?: string }} [options] `expectedSha`: the commit the bundle must carry
 * @returns {string[]} human-readable problems; empty when the bundle is clean
 */
export function checkBundle(distDir, options = {}) {
  const problems = [];
  if (!existsSync(distDir)) return [`${distDir} does not exist; run the build first`];

  for (const page of PAGES) {
    const path = join(distDir, page);
    if (!existsSync(path)) {
      problems.push(`missing ${page}`);
      continue;
    }
    const html = readFileSync(path, 'utf8');
    if (!/<meta http-equiv="Content-Security-Policy" content="default-src 'none'/.test(html)) {
      problems.push(`${page}: missing or weak Content-Security-Policy meta tag`);
    }
    if (page === 'index.html' && !html.includes(`"${BASE_PATH}assets/`)) {
      problems.push(`index.html: assets are not served from ${BASE_PATH}`);
    }
    if (html.includes(OLD_PROJECT_PATH)) {
      problems.push(`${page}: still references the old project path ${OLD_PROJECT_PATH}`);
    }
    if (ICON_PAGES.includes(page)) {
      for (const icon of ICON_FILES) {
        if (!html.includes(`href="${BASE_PATH}${icon}"`)) {
          problems.push(`${page}: missing icon link ${BASE_PATH}${icon}`);
        }
      }
    }
  }

  for (const icon of ICON_FILES) {
    if (!existsSync(join(distDir, icon))) problems.push(`missing icon file ${icon}`);
  }
  const textFiles = walk(distDir).filter((f) => /\.(html|js|mjs|css|json|svg|map|txt)$/.test(f));
  const scripts = [];
  for (const file of textFiles) {
    const rel = relative(distDir, file).replaceAll('\\', '/');
    const content = readFileSync(file, 'utf8');
    if (/\.m?js$/.test(file)) scripts.push({ rel, content });
    if (content.includes(FAKE_BACKEND_SENTINEL)) problems.push(`${rel}: contains the fake backend`);
    for (const { pattern, label } of FORBIDDEN) {
      if (pattern.test(content)) problems.push(`${rel}: references ${label}`);
    }
    for (const { pattern, label } of SECRETS) {
      if (pattern.test(content)) problems.push(`${rel}: looks like it embeds a ${label}`);
    }
  }
  problems.push(...checkBuildInfo(scripts, options.expectedSha));
  return problems;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const dirArg = process.argv.indexOf('--dir');
  const distDir = resolve(dirArg > -1 ? (process.argv[dirArg + 1] ?? 'dist') : 'dist');
  // CI and the manual deploy build set GITHUB_SHA; locally the commit comes from git (or "dev").
  const expectedSha = process.env.GITHUB_SHA?.trim() || undefined;
  const problems = checkBundle(distDir, expectedSha ? { expectedSha } : {});
  if (problems.length > 0) {
    console.error(`Bundle check failed:\n - ${problems.join('\n - ')}`);
    process.exit(1);
  }
  console.log(`Bundle check passed for ${distDir}`);
}
