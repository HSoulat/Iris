/**
 * Logo and icon tab (feature 005, US4; ui-contract § Logo and icon tab).
 *
 * Choosing an image is web-only: Iris ships no file-picker dependency for Android (plan,
 * Technical Context), so Android shows a note pointing to the web version and still offers
 * Remove. Refused uploads show a translated message and the previous image stays (FR-024).
 */
import { adminAssetUrl, type BrandImage, type BrandImageKind } from '@iris/api-client';
import { Image } from 'expo-image';
import { createElement, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, View } from 'react-native';

import { apiBaseUrl } from '../../config/api-base-url';
import { Button } from '../../ui/button';
import { Text } from '../../ui/text';
import { problemKey } from './problem-messages';

const ACCEPT = 'image/png,image/jpeg,image/webp';

function ImageCard({
  kind,
  image,
  onUpload,
  onRemove,
  busy,
}: {
  kind: BrandImageKind;
  image: BrandImage | null;
  onUpload: (file: Blob) => Promise<string | null>;
  onRemove: () => Promise<string | null>;
  busy: boolean;
}) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const baseUrl = apiBaseUrl();
  const errorId = `${kind}-upload-error`;

  const run = async (action: () => Promise<string | null>) => {
    setError(null);
    const code = await action();
    if (code && code !== 'appearance.version_conflict') setError(t(problemKey(code)));
  };

  return (
    <View className="bg-card border-divider gap-3 rounded-card border p-4">
      <Text variant="h3">{t(`branding.brand.${kind}.title`)}</Text>
      <Text className="text-muted">{t(`branding.brand.${kind}.help`)}</Text>
      {image && baseUrl ? (
        <Image
          source={{ uri: adminAssetUrl(baseUrl, image.id) }}
          alt={t(`branding.brand.${kind}.current`)}
          accessibilityLabel={t(`branding.brand.${kind}.current`)}
          contentFit="contain"
          style={{ height: kind === 'logo' ? 64 : 48, width: kind === 'logo' ? 192 : 48 }}
        />
      ) : (
        <Text className="text-muted">{t(`branding.brand.${kind}.none`)}</Text>
      )}
      <View className="flex-row flex-wrap gap-2">
        {Platform.OS === 'web' ? (
          <>
            {createElement('input', {
              ref: input,
              type: 'file',
              accept: ACCEPT,
              'aria-hidden': true,
              tabIndex: -1,
              style: { display: 'none' },
              onChange: (event: { target: HTMLInputElement }) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (file) void run(() => onUpload(file));
              },
            })}
            <Button
              variant="outline"
              disabled={busy}
              aria-describedby={error ? errorId : undefined}
              onPress={() => input.current?.click()}
            >
              <Text>{t('branding.brand.choose')}</Text>
            </Button>
          </>
        ) : (
          <Text className="text-muted">{t('branding.brand.webOnly')}</Text>
        )}
        {image ? (
          <Button variant="ghost" disabled={busy} onPress={() => void run(onRemove)}>
            <Text>{t('branding.brand.remove')}</Text>
          </Button>
        ) : null}
      </View>
      {error ? (
        <Text nativeID={errorId} role="alert" className="text-danger">
          {error}
        </Text>
      ) : null}
    </View>
  );
}

export function BrandTab({
  logo,
  icon,
  busy,
  upload,
  remove,
}: {
  logo: BrandImage | null;
  icon: BrandImage | null;
  busy: boolean;
  upload: (kind: BrandImageKind, file: Blob) => Promise<string | null>;
  remove: (kind: BrandImageKind) => Promise<string | null>;
}) {
  return (
    <View className="gap-4">
      <ImageCard kind="logo" image={logo} busy={busy} onUpload={(file) => upload('logo', file)} onRemove={() => remove('logo')} />
      <ImageCard kind="icon" image={icon} busy={busy} onUpload={(file) => upload('icon', file)} onRemove={() => remove('icon')} />
    </View>
  );
}
