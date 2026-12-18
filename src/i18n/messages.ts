export interface PluralForms {
  zero?: string;
  one?: string;
  two?: string;
  few?: string;
  many?: string;
  other: string;
}

export type Message = string | PluralForms;
export type Catalog = Record<string, Message>;
export type Params = Readonly<Record<string, string | number>>;

export type Translate<K extends string> = (key: K, params?: Params) => string;

function pickForm(forms: PluralForms, locale: string, count: number): string {
  const category = new Intl.PluralRules(locale).select(count);
  return forms[category] ?? forms.other;
}

/**
 * Builds a translator for one catalogue. Plural messages are chosen with `Intl.PluralRules`
 * (Russian has three forms) from the numeric `count` parameter; `{name}` placeholders are
 * replaced and numbers are formatted for the locale.
 */
export function createTranslator<K extends string>(
  catalog: Readonly<Record<K, Message>>,
  locale: string,
): Translate<K> {
  const numbers = new Intl.NumberFormat(locale);
  return (key, params = {}) => {
    const message = catalog[key];
    const template =
      typeof message === 'string'
        ? message
        : pickForm(message, locale, typeof params['count'] === 'number' ? params['count'] : 0);
    return template.replace(/\{(\w+)\}/g, (placeholder, name: string) => {
      const value = params[name];
      if (value === undefined) return placeholder;
      return typeof value === 'number' ? numbers.format(value) : value;
    });
  };
}
