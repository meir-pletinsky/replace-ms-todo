import { Badge, Select } from '@fluentui/react-components';
import { LANGUAGES, useI18n, type LanguageCode } from '../i18n';

export function LanguageSelect() {
  const { lang, setLang, t } = useI18n();
  return (
    <Select
      aria-label={t('lang.label')}
      value={lang}
      onChange={(_, data) => setLang(data.value as LanguageCode)}
    >
      {LANGUAGES.map((language) => (
        <option key={language.code} value={language.code} lang={language.code}>
          {language.label}
        </option>
      ))}
    </Select>
  );
}

export function DemoBadge() {
  const { t } = useI18n();
  return (
    <Badge appearance="filled" color="warning" role="status">
      {t('demo.badge')}
    </Badge>
  );
}
