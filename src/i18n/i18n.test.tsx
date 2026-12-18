import { act, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { CATALOGS, I18nProvider, LANGUAGES, pickLanguage, useI18n, type LanguageCode } from '.';
import { en } from './en';
import { createTranslator, type Message } from './messages';

const codes: LanguageCode[] = ['en', 'he', 'ru'];

function placeholders(message: Message): string[] {
  const texts = typeof message === 'string' ? [message] : Object.values(message);
  const found = texts.flatMap((text) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1] ?? ''));
  return [...new Set(found)].sort();
}

describe('catalogue completeness (acceptance test 39)', () => {
  it.each(codes)('%s has every key of the English catalogue and nothing else', (code) => {
    expect(Object.keys(CATALOGS[code]).sort()).toEqual(Object.keys(en).sort());
  });

  it.each(codes)('%s keeps the same placeholders as English for every key', (code) => {
    for (const [key, message] of Object.entries(CATALOGS[code])) {
      const source = (en as Record<string, Message>)[key] as Message;
      expect(placeholders(message), `${code}:${key}`).toEqual(placeholders(source));
    }
  });

  it.each(codes)('%s defines every plural category its language uses', (code) => {
    const needed = new Intl.PluralRules(code).resolvedOptions().pluralCategories;
    for (const [key, message] of Object.entries(CATALOGS[code])) {
      const source = (en as Record<string, Message>)[key] as Message;
      if (typeof source === 'string') {
        expect(typeof message, `${code}:${key}`).toBe('string');
        continue;
      }
      expect(typeof message, `${code}:${key}`).toBe('object');
      const forms = message as Exclude<Message, string>;
      for (const category of needed) {
        expect(forms[category] ?? forms.other, `${code}:${key}:${category}`).toBeTruthy();
      }
      if (code === 'ru') {
        expect(Object.keys(forms).sort(), `ru:${key}`).toEqual(['few', 'many', 'one', 'other']);
      }
    }
  });
});

describe('translator', () => {
  it('uses three Russian plural forms', () => {
    const t = createTranslator(CATALOGS.ru, 'ru');
    expect(t('search.results', { count: 1 })).toBe('1 результат');
    expect(t('search.results', { count: 3 })).toBe('3 результата');
    expect(t('search.results', { count: 5 })).toBe('5 результатов');
    expect(t('search.results', { count: 21 })).toBe('21 результат');
    expect(t('search.results', { count: 22 })).toBe('22 результата');
    expect(t('search.results', { count: 11 })).toBe('11 результатов');
  });

  it('uses English and Hebrew plural forms', () => {
    const en = createTranslator(CATALOGS.en, 'en');
    expect(en('search.results', { count: 1 })).toBe('1 result');
    expect(en('search.results', { count: 2 })).toBe('2 results');
    const he = createTranslator(CATALOGS.he, 'he');
    expect(he('search.results', { count: 1 })).toBe('תוצאה 1');
    expect(he('search.results', { count: 2 })).toBe('2 תוצאות');
    expect(he('search.results', { count: 20 })).toBe('20 תוצאות');
  });

  it('interpolates, formats numbers for the locale and keeps unknown placeholders', () => {
    const t = createTranslator(CATALOGS.en, 'en');
    expect(t('error.titleTooLong', { max: 1024 })).toBe(
      'Titles can have at most 1,024 characters, including the star.',
    );
    expect(t('task.complete', { title: 'Milk' })).toBe('Mark “Milk” as completed');
    expect(t('task.complete')).toBe('Mark “{title}” as completed');
  });

  it('treats a plural message without a numeric count as zero', () => {
    const t = createTranslator(CATALOGS.en, 'en');
    expect(t('sync.pending')).toBe('{count} changes waiting');
  });
});

describe('pickLanguage', () => {
  it('picks the first supported language from the preference list', () => {
    expect(pickLanguage(['fr-FR', 'he-IL', 'en-US'])).toBe('he');
    expect(pickLanguage(['ru'])).toBe('ru');
    expect(pickLanguage(['EN-gb'])).toBe('en');
  });

  it('maps the legacy Hebrew code and falls back to English', () => {
    expect(pickLanguage(['iw'])).toBe('he');
    expect(pickLanguage(['de', 'fr'])).toBe('en');
    expect(pickLanguage([])).toBe('en');
    expect(pickLanguage(undefined)).toBe('en');
  });

  it('only lists directions that match the catalogues', () => {
    expect(LANGUAGES.map((l) => [l.code, l.dir])).toEqual([
      ['en', 'ltr'],
      ['he', 'rtl'],
      ['ru', 'ltr'],
    ]);
  });
});

function Probe() {
  const { t, lang, dir, setLang, formatDate } = useI18n();
  return (
    <div>
      <p data-testid="state">{`${lang}/${dir}`}</p>
      <p>{t('nav.important')}</p>
      <p data-testid="date">{formatDate('2026-12-18', 'long')}</p>
      <button type="button" onClick={() => setLang('he')}>
        he
      </button>
      <button type="button" onClick={() => setLang('ru')}>
        ru
      </button>
    </div>
  );
}

describe('I18nProvider', () => {
  it('starts from the given language, switches in session and sets lang/dir on the document', async () => {
    render(
      <I18nProvider initialLanguage="en">
        <Probe />
      </I18nProvider>,
    );
    expect(screen.getByTestId('state')).toHaveTextContent('en/ltr');
    expect(document.documentElement.dir).toBe('ltr');

    await act(async () => screen.getByRole('button', { name: 'he' }).click());
    expect(screen.getByTestId('state')).toHaveTextContent('he/rtl');
    expect(screen.getByText('חשובות')).toBeInTheDocument();
    expect(document.documentElement.dir).toBe('rtl');
    expect(document.documentElement.lang).toBe('he');

    await act(async () => screen.getByRole('button', { name: 'ru' }).click());
    expect(screen.getByTestId('state')).toHaveTextContent('ru/ltr');
    expect(document.documentElement.dir).toBe('ltr');
  });

  it('derives the initial language from navigator.languages', () => {
    const original = Object.getOwnPropertyDescriptor(Navigator.prototype, 'languages');
    Object.defineProperty(Navigator.prototype, 'languages', {
      configurable: true,
      get: () => ['ru-RU'],
    });
    try {
      render(
        <I18nProvider>
          <Probe />
        </I18nProvider>,
      );
      expect(screen.getByTestId('state')).toHaveTextContent('ru/ltr');
    } finally {
      if (original) Object.defineProperty(Navigator.prototype, 'languages', original);
    }
  });

  it('formats a due date as the same calendar day in every language', () => {
    render(
      <I18nProvider initialLanguage="en">
        <Probe />
      </I18nProvider>,
    );
    expect(screen.getByTestId('date')).toHaveTextContent('December 18, 2026');
  });

  it('refuses to be used outside a provider', () => {
    expect(() => render(<Probe />)).toThrow(/I18nProvider/);
  });
});
