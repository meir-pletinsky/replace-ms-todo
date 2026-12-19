import { execFileSync } from 'node:child_process';

/** Build metadata shown in the footer. It is baked into the bundle and persisted nowhere. */
export interface BuildInfo {
  /** First 7 hex characters of the commit, or `dev` when no commit could be determined. */
  shortSha: string;
  /** Full commit SHA, or `dev`. */
  fullSha: string;
  /** ISO-8601 UTC time captured once per build. */
  builtAt: string;
  /** Link to the commit on GitHub; empty unless `fullSha` is a real SHA. */
  commitUrl: string;
}

export const DEV_BUILD = 'dev';
export const DEFAULT_REPOSITORY = 'meir-pletinsky/replace-ms-todo';

const FULL_SHA = /^[0-9a-f]{40,64}$/i;
const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** The commit of the checkout, or undefined when git is unavailable (never fails the build). */
export function readGitHead(): string | undefined {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5000,
    }).trim();
  } catch {
    return undefined;
  }
}

/**
 * `GITHUB_SHA` (CI and the manual deploy run) wins, then the local checkout, then `dev`.
 * The commit URL is built here so the application source never names a host.
 */
export function resolveBuildInfo(
  env: Readonly<Record<string, string | undefined>> = process.env,
  readHead: () => string | undefined = readGitHead,
  now: () => Date = () => new Date(),
): BuildInfo {
  const candidate = [env['GITHUB_SHA']?.trim(), readHead()?.trim()].find(
    (sha): sha is string => sha !== undefined && FULL_SHA.test(sha),
  );
  const builtAt = now().toISOString();
  if (!candidate) return { shortSha: DEV_BUILD, fullSha: DEV_BUILD, builtAt, commitUrl: '' };

  const fullSha = candidate.toLowerCase();
  const configured = env['GITHUB_REPOSITORY']?.trim() ?? '';
  const repository = REPOSITORY.test(configured) ? configured : DEFAULT_REPOSITORY;
  return {
    shortSha: fullSha.slice(0, 7),
    fullSha,
    builtAt,
    commitUrl: `https://github.com/${repository}/commit/${fullSha}`,
  };
}
