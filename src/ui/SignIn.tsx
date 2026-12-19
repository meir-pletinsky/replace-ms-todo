import {
  Button,
  Link,
  MessageBar,
  MessageBarBody,
  Spinner,
  Title1,
  makeStyles,
  tokens,
} from '@fluentui/react-components';
import { useState } from 'react';
import type { AuthController, AuthFailure } from '../auth/types';
import { useI18n } from '../i18n';
import { DemoBadge, LanguageSelect } from './controls';
import { AboutDialog, privacyUrl } from './dialogs';
import { LogoMark } from './LogoMark';
import { VersionLine } from './VersionLine';

const useStyles = makeStyles({
  page: {
    minHeight: '100%',
    display: 'grid',
    placeItems: 'center',
    padding: tokens.spacingHorizontalXL,
  },
  card: {
    width: 'min(480px, 100%)',
    display: 'grid',
    gap: tokens.spacingVerticalL,
    padding: tokens.spacingHorizontalXXL,
    borderRadius: tokens.borderRadiusXLarge,
    backgroundColor: tokens.colorNeutralBackground2,
    boxShadow: tokens.shadow8,
  },
  footer: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: tokens.spacingHorizontalM,
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  links: { display: 'flex', gap: tokens.spacingHorizontalM, alignItems: 'center' },
  brand: { display: 'flex', alignItems: 'center', gap: tokens.spacingHorizontalM },
  choices: { display: 'grid', gap: tokens.spacingVerticalS },
});

export function SignIn({
  auth,
  signingIn,
  failure,
  demo,
}: {
  auth: AuthController;
  signingIn: boolean;
  failure?: AuthFailure | undefined;
  demo: boolean;
}) {
  const { t } = useI18n();
  const styles = useStyles();
  const [aboutOpen, setAboutOpen] = useState(false);
  const hint = auth.getHint();

  return (
    <main className={styles.page}>
      <div className={styles.card}>
        <div>
          <div className={styles.brand}>
            <LogoMark size={44} />
            <Title1 as="h1">{t('app.name')}</Title1>
          </div>
          <p>{t('app.tagline')}</p>
        </div>
        {demo ? <DemoBadge /> : null}
        <p>{t('signin.description')}</p>
        {!auth.configured ? (
          <MessageBar intent="warning">
            <MessageBarBody>{t('signin.notConfigured')}</MessageBarBody>
          </MessageBar>
        ) : null}
        {failure && auth.configured ? (
          <MessageBar intent="error" politeness="assertive">
            <MessageBarBody>{t(`signin.error.${failure.kind}`)}</MessageBarBody>
          </MessageBar>
        ) : null}
        {hint && auth.configured ? (
          <div className={styles.choices}>
            <Button
              appearance="primary"
              size="large"
              disabled={signingIn}
              icon={signingIn ? <Spinner size="tiny" /> : undefined}
              onClick={() => void auth.signIn()}
            >
              {signingIn
                ? t('signin.working')
                : t('signin.continueAs', { email: `\u2066${hint}\u2069` })}
            </Button>
            <Button
              appearance="secondary"
              disabled={signingIn}
              onClick={() => void auth.signIn({ selectAccount: true })}
            >
              {t('account.switch')}
            </Button>
          </div>
        ) : (
          <Button
            appearance="primary"
            size="large"
            disabled={!auth.configured || signingIn}
            icon={signingIn ? <Spinner size="tiny" /> : undefined}
            onClick={() => void auth.signIn()}
          >
            {signingIn ? t('signin.working') : t('signin.button')}
          </Button>
        )}
        <div className={styles.footer}>
          <LanguageSelect />
          <div className={styles.links}>
            <Button appearance="transparent" onClick={() => setAboutOpen(true)}>
              {t('about.open')}
            </Button>
            <Link href={privacyUrl()} target="_blank" rel="noopener noreferrer">
              {t('signin.privacy')}
            </Link>
          </div>
        </div>
        <VersionLine />
      </div>
      <AboutDialog open={aboutOpen} onClose={() => setAboutOpen(false)} />
    </main>
  );
}
