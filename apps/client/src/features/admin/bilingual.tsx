/**
 * French and English editing side by side (FR-051, FR-052) for the admin forms: a French field
 * that is required and an English one that is optional, each labelled with its language so
 * screen readers can tell them apart, plus the "No English" badge for lists.
 */
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { useContentLanguages } from '../../i18n/content-languages';
import { Badge } from '../../ui/badge';
import { Text } from '../../ui/text';
import { TextField } from './page';

export { resolveOwnerText, useContentLanguages } from '../../i18n/content-languages';

export function BilingualTextField({
  id,
  label,
  fr,
  en,
  onChangeFr,
  onChangeEn,
  onBlurFr,
  errorFr,
  multiline,
  autoCapitalize,
}: {
  id: string;
  /** The field name; "(French)" and "(English)" are added. */
  label: string;
  fr: string;
  en: string;
  onChangeFr: (value: string) => void;
  onChangeEn: (value: string) => void;
  onBlurFr?: () => void;
  errorFr?: string;
  multiline?: boolean;
  autoCapitalize?: 'none' | 'sentences';
}) {
  const { t } = useTranslation();
  const showEnglish = useContentLanguages().includes('en');
  return (
    <View className="gap-3 md:flex-row">
      <TextField
        className="md:flex-1"
        id={`${id}-fr`}
        label={t('admin.content.inFrench', { field: label })}
        multiline={multiline}
        autoCapitalize={autoCapitalize}
        value={fr}
        onChangeText={onChangeFr}
        onBlur={onBlurFr}
        error={errorFr}
        aria-required
      />
      {showEnglish ? (
        <TextField
          className="md:flex-1"
          id={`${id}-en`}
          label={t('admin.content.inEnglish', { field: label })}
          multiline={multiline}
          autoCapitalize={autoCapitalize}
          value={en}
          onChangeText={onChangeEn}
        />
      ) : null}
    </View>
  );
}

/** Shown in lists when the English version of a title or text is missing. */
export function NoEnglishBadge({ missing }: { missing: boolean }) {
  const { t } = useTranslation();
  const showEnglish = useContentLanguages().includes('en');
  if (!missing || !showEnglish) return null;
  return (
    <Badge variant="outline" className="self-start">
      <Text>{t('admin.content.noEnglish')}</Text>
    </Badge>
  );
}
