/**
 * A text field in French and, when English is on, in English (feature 007, FR-089a), with the
 * refusal for the field shown right under it. Shared by the Header and Footer tabs: menu
 * labels, new links, the announcement, and footer column titles.
 *
 * The English value is `null` when empty; the caller decides what an all-empty text means.
 */
import type { LocalizedText } from '@iris/api-client';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { useContentLanguages } from '../../i18n/content-languages';
import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import { Text } from '../../ui/text';

/** A field's error line: translated, under the field, announced when it appears. */
export function FieldError({ message }: { message: string | null }) {
  return message ? (
    <Text role="alert" className="text-danger text-sm">
      {message}
    </Text>
  ) : null;
}

/** A single-line field with a visible label and its error. */
export function TextField({
  label,
  value,
  onChange,
  error,
  hint,
  keyboardType,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  error?: string | null;
  hint?: string;
  keyboardType?: 'url' | 'default';
}) {
  const id = useId();
  return (
    <View className="gap-1">
      <Label nativeID={id}>{label}</Label>
      <Input
        aria-labelledby={id}
        accessibilityLabel={label}
        aria-invalid={error ? true : undefined}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType={keyboardType}
        value={value}
        onChangeText={onChange}
      />
      {hint ? <Text className="text-muted text-sm">{hint}</Text> : null}
      <FieldError message={error ?? null} />
    </View>
  );
}

export function LocalizedFields({
  label,
  value,
  onChange,
  error,
  hint,
}: {
  /** The field's name; each input is named "<label> (French)" or "<label> (English)". */
  label: string;
  value: LocalizedText;
  onChange: (next: LocalizedText) => void;
  error?: string | null;
  hint?: string;
}) {
  const { t } = useTranslation();
  const showEnglish = useContentLanguages().includes('en');
  return (
    <View className="gap-2">
      <TextField
        label={showEnglish ? t('branding.header.lang.fr', { label }) : label}
        value={value.fr}
        onChange={(fr) => onChange({ fr, en: value.en })}
        hint={hint}
      />
      {showEnglish ? (
        <TextField
          label={t('branding.header.lang.en', { label })}
          value={value.en ?? ''}
          onChange={(en) => onChange({ fr: value.fr, en: en || null })}
        />
      ) : null}
      <FieldError message={error ?? null} />
    </View>
  );
}

/** A localized text with nothing in either language. */
export function isBlank(value: LocalizedText | null | undefined): boolean {
  return !value || (!value.fr.trim() && !(value.en ?? '').trim());
}
