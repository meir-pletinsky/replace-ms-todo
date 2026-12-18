import {
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  Button,
  makeStyles,
} from '@fluentui/react-components';
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { useI18n } from '../i18n';
import { describeError, type ErrorContext } from './errors';
import { AppIcon } from './icons';

export interface RunOptions {
  /** Announced politely to assistive technology when the action succeeds. */
  success?: string;
  context?: ErrorContext;
}

export interface Announcer {
  announce: (message: string) => void;
  /** Shows an error in the banner; silent errors (discarded work) are ignored. */
  fail: (error: unknown, context?: ErrorContext) => void;
  /** Runs an async action, announcing success or reporting its failure. Returns whether it worked. */
  run: (action: () => Promise<unknown>, options?: RunOptions) => Promise<boolean>;
  error: string | null;
  dismissError: () => void;
  liveText: string;
}

const AnnouncerContext = createContext<Announcer | null>(null);

export function useAnnouncer(): Announcer {
  const value = useContext(AnnouncerContext);
  if (!value) throw new Error('useAnnouncer must be used inside <AnnouncerProvider>.');
  return value;
}

export function AnnouncerProvider({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const [live, setLive] = useState({ text: '', count: 0 });
  const [error, setError] = useState<string | null>(null);

  const announce = useCallback((text: string) => {
    setLive((previous) => ({ text, count: previous.count + 1 }));
  }, []);
  const fail = useCallback(
    (cause: unknown, context?: ErrorContext) => {
      const text = describeError(cause, t, context);
      if (text) setError(text);
    },
    [t],
  );
  const run = useCallback(
    async (action: () => Promise<unknown>, options: RunOptions = {}) => {
      try {
        await action();
        setError(null);
        if (options.success) announce(options.success);
        return true;
      } catch (cause) {
        fail(cause, options.context);
        return false;
      }
    },
    [announce, fail],
  );
  const dismissError = useCallback(() => setError(null), []);

  const value = useMemo<Announcer>(
    () => ({ announce, fail, run, error, dismissError, liveText: live.text }),
    [announce, fail, run, error, dismissError, live.text],
  );

  return (
    <AnnouncerContext.Provider value={value}>
      {children}
      <LiveRegion text={live.count % 2 === 0 ? live.text : `${live.text}\u200B`} />
    </AnnouncerContext.Provider>
  );
}

const useStyles = makeStyles({
  visuallyHidden: {
    position: 'absolute',
    width: '1px',
    height: '1px',
    margin: '-1px',
    padding: 0,
    overflow: 'hidden',
    clipPath: 'inset(50%)',
    whiteSpace: 'nowrap',
    border: 0,
  },
});

export function VisuallyHidden({ children }: { children: ReactNode }) {
  const styles = useStyles();
  return <span className={styles.visuallyHidden}>{children}</span>;
}

function LiveRegion({ text }: { text: string }) {
  const styles = useStyles();
  return (
    <div role="status" aria-live="polite" aria-atomic="true" className={styles.visuallyHidden}>
      {text}
    </div>
  );
}

/** Dismissible error banner; assertive so screen readers announce failures immediately. */
export function ErrorBanner() {
  const { t } = useI18n();
  const { error, dismissError } = useAnnouncer();
  if (!error) return null;
  return (
    <MessageBar intent="error" politeness="assertive">
      <MessageBarBody>{error}</MessageBarBody>
      <MessageBarActions
        containerAction={
          <Button
            appearance="transparent"
            aria-label={t('common.dismiss')}
            icon={<AppIcon name="close" />}
            onClick={dismissError}
          />
        }
      />
    </MessageBar>
  );
}
