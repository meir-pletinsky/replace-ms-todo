import type { Services } from '../services';
import { I18nProvider, type LanguageCode } from '../i18n';
import { AnnouncerProvider } from './announcer';
import { useAuthState } from './hooks';
import { Shell } from './Shell';
import { SignIn } from './SignIn';
import { ThemeShell } from './theme';

function AuthGate({ services }: { services: Services }) {
  const state = useAuthState(services.auth);
  if (state.status === 'signed-out' || state.status === 'signing-in') {
    return (
      <SignIn
        auth={services.auth}
        signingIn={state.status === 'signing-in'}
        failure={state.status === 'signed-out' ? state.error : undefined}
        demo={services.config.fake}
      />
    );
  }
  return <Shell services={services} authState={state} />;
}

export function App({
  services,
  initialLanguage,
}: {
  services: Services;
  initialLanguage?: LanguageCode;
}) {
  return (
    <I18nProvider {...(initialLanguage ? { initialLanguage } : {})}>
      <ThemeShell>
        <AnnouncerProvider>
          <AuthGate services={services} />
        </AnnouncerProvider>
      </ThemeShell>
    </I18nProvider>
  );
}
