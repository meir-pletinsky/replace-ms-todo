/// <reference types="vite/client" />

/** Replaced at build time by Vite. `true` only for the demo/test build; never for production. */
declare const __FAKE_BACKEND__: boolean;

/** Replaced at build time by Vite with the commit and build time (tools/buildInfo.ts). */
declare const __BUILD_INFO__: {
  readonly shortSha: string;
  readonly fullSha: string;
  readonly builtAt: string;
  readonly commitUrl: string;
};

interface ImportMetaEnv {
  readonly VITE_GOOGLE_CLIENT_ID?: string;
  readonly VITE_MS_CLIENT_ID?: string;
  readonly VITE_FAKE_BACKEND?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
