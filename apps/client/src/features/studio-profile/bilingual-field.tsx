/** French and English inputs side by side; French is required (FR-052). */
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { useContentLanguages } from '../../i18n/content-languages';
import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import { Text } from '../../ui/text';
import { Textarea } from '../../ui/textarea';

export function BilingualField({
  id,
  label,
  fr,
  en,
  onChange,
  multiline = false,
  frRequired = true,
  maxLength,
  placeholder,
  error,
}: {
  id: string;
  label: string;
  fr: string;
  en: string;
  onChange: (value: { fr: string; en: string }) => void;
  multiline?: boolean;
  frRequired?: boolean;
  maxLength?: number;
  /** Shown in both empty inputs, e.g. the value a blank field falls back to. */
  placeholder?: string;
  error?: string | null;
}) {
  const { t } = useTranslation();
  const showEnglish = useContentLanguages().includes('en');
  const Field = multiline ? Textarea : Input;
  return (
    <View className="gap-2">
      <Text className="font-sans-semibold">{label}</Text>
      <View className="gap-3 md:flex-row">
        <View className="gap-2 md:flex-1">
          <Label nativeID={`${id}-fr`}>
            {t('studioProfile.french')}
            {frRequired ? <Text className="text-danger"> *</Text> : null}
          </Label>
          <Field
            aria-labelledby={`${id}-fr`}
            aria-required={frRequired}
            aria-invalid={Boolean(error)}
            maxLength={maxLength}
            placeholder={placeholder}
            value={fr}
            onChangeText={(value) => onChange({ fr: value, en })}
          />
        </View>
        {showEnglish ? (
          <View className="gap-2 md:flex-1">
            <Label nativeID={`${id}-en`}>{t('studioProfile.english')}</Label>
            <Field
              aria-labelledby={`${id}-en`}
              maxLength={maxLength}
              placeholder={placeholder}
              value={en}
              onChangeText={(value) => onChange({ fr, en: value })}
            />
          </View>
        ) : null}
      </View>
      {error ? (
        <Text role="alert" className="text-danger">
          {error}
        </Text>
      ) : null}
    </View>
  );
}
