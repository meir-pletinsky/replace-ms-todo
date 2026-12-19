import { FluentProvider, webDarkTheme, webLightTheme } from '@fluentui/react-components';
import type { ReactNode } from 'react';
import { useI18n } from '../i18n';
import { DARK_QUERY, useMediaQuery } from './hooks';

/** Follows the system colour scheme and the language's text direction; nothing is persisted. */
export function ThemeShell({ children }: { children: ReactNode }) {
  const { dir } = useI18n();
  const dark = useMediaQuery(DARK_QUERY);
  return (
    <FluentProvider
      theme={dark ? webDarkTheme : webLightTheme}
      dir={dir}
      style={{ height: '100%', overflow: 'auto' }}
    >
      {children}
    </FluentProvider>
  );
}
