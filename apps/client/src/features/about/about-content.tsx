/**
 * The About view (feature 006, FR-003 to FR-005): app name and version, the source revision when
 * known, a short description of Iris, the source-code offer, the license, and a pointer to the
 * studio's privacy policy and terms. Shared by `/about` and `/admin/about`. It reads only
 * build-time values from `SOURCE_INFO`, makes no API call, and renders no other configuration
 * (FR-011).
 */
import { Link } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { ExternalLink } from '../../ui/external-link';
import { LinkPressable } from '../../ui/link-pressable';
import { LINK_FOCUS } from '../../ui/link-focus';
import { Text } from '../../ui/text';
import { cn } from '../../ui/utils';
import { LICENSE, revisionLabel, SOURCE_INFO, sourceLink } from './source-info';

export function AboutContent() {
  const { t } = useTranslation();
  const revision = revisionLabel(SOURCE_INFO);
  return (
    <View className="w-full gap-4">
      <View className="gap-1">
        <Text className="font-display text-2xl">{SOURCE_INFO.appName}</Text>
        <Text testID="about-version">
          {t('about.version', { version: SOURCE_INFO.appVersion })}
        </Text>
        {revision ? (
          <Text testID="about-revision" className="text-muted">
            {t('about.revision', { revision })}
          </Text>
        ) : null}
      </View>
      <Text testID="about-intro">{t('about.intro')}</Text>
      <View className="gap-1">
        <Text>{t('about.sourceNote')}</Text>
        <ExternalLink
          testID="about-source-link"
          href={sourceLink(SOURCE_INFO)}
          label={t('about.sourceLink')}
        />
      </View>
      <View className="gap-1">
        <Text variant="h2">{t('about.license')}</Text>
        <Text>{LICENSE.name}</Text>
        <Text className="text-muted">{LICENSE.spdx}</Text>
        <ExternalLink
          testID="about-license-link"
          href={LICENSE.url}
          label={t('about.licenseLink')}
        />
      </View>
      <View className="gap-1">
        <Text testID="about-privacy">{t('about.privacy')}</Text>
        <InternalLink
          testID="about-privacy-link"
          href="/legal/privacy"
          label={t('legal.privacyTitle')}
        />
        <InternalLink testID="about-terms-link" href="/legal/terms" label={t('legal.termsTitle')} />
      </View>
    </View>
  );
}

function InternalLink({
  href,
  label,
  testID,
}: {
  href: '/legal/privacy' | '/legal/terms';
  label: string;
  testID: string;
}) {
  return (
    <Link href={href} asChild>
      <LinkPressable accessibilityRole="link" testID={testID} className={cn('py-1', LINK_FOCUS)}>
        <Text className="text-primary">{label}</Text>
      </LinkPressable>
    </Link>
  );
}
