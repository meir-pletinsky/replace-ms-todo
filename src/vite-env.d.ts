/// <reference types="vite/client" />

/** Replaced at build time by Vite. `true` only for the demo/test build; never for production. */
declare const __FAKE_BACKEND__: boolean;

interface ImportMetaEnv {
  readonly VITE_GOOGLE_CLIENT_ID?: string;
  readonly VITE_MS_CLIENT_ID?: string;
  readonly VITE_FAKE_BACKEND?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
