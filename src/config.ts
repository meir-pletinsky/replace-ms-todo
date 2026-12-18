export interface AppConfig {
  /** Undefined when no Google OAuth client ID was provided at build time. */
  googleClientId: string | undefined;
  /** Undefined when no Microsoft app registration was provided at build time. */
  microsoftClientId: string | undefined;
  /** True only for the demo/test build (`--mode fake`); never for production. */
  fake: boolean;
}

interface RawEnv {
  VITE_GOOGLE_CLIENT_ID?: string | undefined;
  VITE_MS_CLIENT_ID?: string | undefined;
}

function clean(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/** Client IDs are public identifiers, not secrets (spec §9); an empty value means "not configured". */
export function readConfig(env: RawEnv, fake: boolean): AppConfig {
  return {
    googleClientId: clean(env.VITE_GOOGLE_CLIENT_ID),
    microsoftClientId: clean(env.VITE_MS_CLIENT_ID),
    fake,
  };
}
