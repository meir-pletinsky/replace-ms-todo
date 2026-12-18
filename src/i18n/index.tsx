import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { formatYmd } from '../domain/dates';
import { en, type MessageKey } from './en';
import { he } from './he';
import { createTranslator, type Message, type Params } from './messages';
import { ru } from './ru';

export type { MessageKey } from './en';

export type LanguageCode = 'en' | 'he' | 'ru';
export type Direction = 'ltr' | 'rtl';

export interface LanguageInfo {
  code: LanguageCode;
  /** Shown in the language's own script so it can always be recognised. */
  label: string;
  dir: Direction;
}

export const LANGUAGES: readonly LanguageInfo[] = [
  { code: 'en', label: 'English', dir: 'ltr' },
  { code: 'he', label: 'עברית', dir: 'rtl' },
  { code: 'ru', label: 'Русский', dir: 'ltr' },
];

export const CATALOGS: Readonly<Record<LanguageCode, Readonly<Record<MessageKey, Message>>>> = {
  en,
  he,
  ru,
};

const ALIASES: Readonly<Record<string, LanguageCode>> = { iw: 'he' };

/** Initial language from the browser's preference list; English when none is supported. */
export function pickLanguage(preferred: readonly string[] | undefined): LanguageCode {
  for (const tag of preferred ?? []) {
    const primary = tag.toLowerCase().split('-')[0] ?? '';
    const code = ALIASES[primary] ?? primary;
    if (LANGUAGES.some((language) => language.code === code)) return code as LanguageCode;
  }
  return 'en';
}

export interface I18n {
  lang: LanguageCode;
  setLang: (lang: LanguageCode) => void;
  dir: Direction;
  locale: string;
  t: (key: MessageKey, params?: Params) => string;
  /** Formats a calendar date identically in every time zone. */
  formatDate: (ymd: string, style?: 'long' | 'medium') => string;
  formatTime: (date: Date) => string;
}

const I18nContext = createContext<I18n | null>(null);

export function useI18n(): I18n {
  const value = useContext(I18nContext);
  if (!value) throw new Error('useI18n must be used inside <I18nProvider>.');
  return value;
}

export function I18nProvider({
  initialLanguage,
  children,
}: {
  initialLanguage?: LanguageCode;
  children: ReactNode;
}) {
  // Language is session state only (spec §1): it is never persisted.
  const [lang, setLang] = useState<LanguageCode>(
    () => initialLanguage ?? pickLanguage(globalThis.navigator?.languages),
  );
  const dir = LANGUAGES.find((language) => language.code === lang)?.dir ?? 'ltr';

  const value = useMemo<I18n>(() => {
    const t = createTranslator(CATALOGS[lang], lang);
    const time = new Intl.DateTimeFormat(lang, { timeStyle: 'short' });
    return {
      lang,
      setLang,
      dir,
      locale: lang,
      t,
      formatDate: (ymd, style = 'medium') => formatYmd(ymd, lang, { dateStyle: style }),
      formatTime: (date) => time.format(date),
    };
  }, [lang, dir]);

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = dir;
  }, [lang, dir]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}
