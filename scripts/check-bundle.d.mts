export const FAKE_BACKEND_SENTINEL: string;
export interface CheckBundleOptions {
  /** The commit the bundle must carry (CI sets GITHUB_SHA); omitted locally. */
  expectedSha?: string;
}
export function checkBundle(distDir: string, options?: CheckBundleOptions): string[];
