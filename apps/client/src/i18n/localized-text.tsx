/**
 * Owner- and teacher-written content with a required French version and an optional English
 * one (FR-051, FR-052). In English, missing English shows the French text wrapped in
 * `lang="fr"` (so screen readers switch voice) with an "Available in French only" tag.
 */
import type { ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { Text } from '../ui/text';
import { useContentLanguages } from './content-languages';
import type { Language } from './format';

export type LocalizedValue = { fr: string; en: string | null };

export type Localized = { text: string; lang: Language; isFallback: boolean };

export function useLocalized(value: LocalizedValue): Localized {
  const { i18n } = useTranslation();
  if (i18n.language !== 'en') return { text: value.fr, lang: 'fr', isFallback: false };
  if (value.en && value.en.trim()) return { text: value.en, lang: 'en', isFallback: false };
  return { text: value.fr, lang: 'fr', isFallback: true };
}

type LocalizedTextProps = Omit<ComponentProps<typeof Text>, 'children'> & {
  value: LocalizedValue;
};

export function LocalizedText({ value, ...props }: LocalizedTextProps) {
  const { t } = useTranslation();
  const localized = useLocalized(value);
  const showEnglish = useContentLanguages().includes('en');
  // react-native-web forwards `lang` to the DOM; React Native's types do not declare it.
  const text = <Text {...props} {...({ lang: localized.lang } as object)}>{localized.text}</Text>;
  if (!localized.isFallback || !showEnglish) return text;
  return (
    <View className="gap-1">
      {text}
      <Text variant="muted" className="font-sans-semibold">
        {t('common.frenchOnly')}
      </Text>
    </View>
  );
}
