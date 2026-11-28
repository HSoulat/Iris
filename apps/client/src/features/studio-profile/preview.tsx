/**
 * Preview of the home page with the draft presentation (FR-029): the real home screen runs
 * under a studio context whose presentation is replaced by the draft, so the preview cannot
 * drift from what visitors see. Nothing is published by looking at it.
 */
import type { Presentation } from '@iris/api-client';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import HomeScreen from '../../../app/(public)/index';
import { PreviewStudioProvider } from '../public-catalog/studio-context';
import { Text } from '../../ui/text';

export function DraftPreview({ presentation }: { presentation: Presentation }) {
  const { t } = useTranslation();
  return (
    <View
      className="border-divider gap-4 rounded-card border p-4"
      accessibilityLabel={t('studioProfile.presentation.previewLabel')}
    >
      <Text variant="muted">{t('studioProfile.presentation.previewNote')}</Text>
      <PreviewStudioProvider presentation={presentation}>
        <HomeScreen />
      </PreviewStudioProvider>
    </View>
  );
}
