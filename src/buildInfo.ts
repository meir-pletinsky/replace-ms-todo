/** Build metadata injected by Vite (`define` in vite.config.ts); see tools/buildInfo.ts. */
export interface BuildInfo {
  shortSha: string;
  fullSha: string;
  builtAt: string;
  commitUrl: string;
}

export const BUILD_INFO: BuildInfo = __BUILD_INFO__;
