import { ApiError } from '@iris/api-client';
import { mediaUrl, type UnusedMedia } from '@iris/api-client';
import { Image } from 'expo-image';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { apiBaseUrl } from '../../../../src/config/api-base-url';
import { ConfirmDestructive } from '../../../../src/features/admin/confirm-destructive';
import { PAGE_SIZE, usePagedList } from '../../../../src/features/admin/paged-list';
import { AdminAlert, AdminPage } from '../../../../src/features/admin/page';
import { usePublicStudio } from '../../../../src/features/public-catalog/studio-context';
import { presentationClient } from '../../../../src/features/studio-profile/api';
import { formatShortDate, type Language } from '../../../../src/i18n/format';
import { useLanguage } from '../../../../src/preferences/language';
import { RecordList } from '../../../../src/ui/record-list';
import { Text } from '../../../../src/ui/text';

/** "200 KB" / "1.4 MB" in the interface language. */
function sizeLabel(bytes: number, language: Language): string {
  const number = (value: number) =>
    new Intl.NumberFormat(language, { maximumFractionDigits: 1 }).format(value);
  return bytes >= 1024 * 1024 ? `${number(bytes / 1024 / 1024)} MB` : `${number(bytes / 1024)} KB`;
}

/**
 * The owner's unused images (feature 007, FR-027d): uploads nothing references any more, newest
 * first, 50 a page. Deleting asks first; if the server finds the image in use after all, the
 * refusal says by how many items. Deleting needs a recent MFA sign-in, enforced by the server.
 */
export default function UnusedMediaScreen() {
  const { t } = useTranslation();
  const language = useLanguage();
  const { timeZone } = usePublicStudio();
  const baseUrl = apiBaseUrl();
  const paged = usePagedList<UnusedMedia>(
    useCallback(
      (cursor, signal) =>
        presentationClient().listUnusedMedia({ cursor, limit: PAGE_SIZE }, signal),
      [],
    ),
  );
  const [target, setTarget] = useState<UnusedMedia | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { reload } = paged;

  const remove = async () => {
    const image = target;
    setTarget(null);
    if (!image) return;
    setError(null);
    try {
      await presentationClient().deleteMedia(image.id);
      reload();
    } catch (failure: unknown) {
      if (failure instanceof ApiError && failure.code === 'media_in_use') {
        setError(t('admin.media.inUse', { count: failure.usageCount ?? 1 }));
      } else if (failure instanceof ApiError && failure.status === 403) {
        setError(t('admin.media.forbidden'));
      } else {
        setError(t('admin.media.deleteFailed'));
      }
    }
  };

  return (
    <AdminPage title={t('admin.media.title')}>
      <Text variant="muted">{t('admin.media.intro')}</Text>
      <AdminAlert message={error} />
      <RecordList<UnusedMedia>
        paged={paged}
        rowKey={(image) => image.id}
        rowName={(image) => image.alt?.fr ?? t('admin.media.thumbnail')}
        emptyTitle={t('admin.media.empty')}
        errorKey="admin.media.loadError"
        columns={[
          {
            key: 'image',
            header: t('admin.media.columns.image'),
            render: (image) =>
              baseUrl ? (
                <Image
                  source={{ uri: mediaUrl(baseUrl, image.id, 480) }}
                  alt={image.alt?.fr ?? t('admin.media.thumbnail')}
                  accessibilityLabel={image.alt?.fr ?? t('admin.media.thumbnail')}
                  contentFit="cover"
                  style={{ height: 64, width: 64, borderRadius: 8 }}
                />
              ) : (
                <View />
              ),
          },
          {
            key: 'size',
            header: t('admin.media.columns.size'),
            render: (image) => sizeLabel(image.sizeBytes, language),
          },
          {
            key: 'date',
            header: t('admin.media.columns.date'),
            render: (image) => formatShortDate(image.createdAt, language, timeZone),
          },
        ]}
        rowActions={(image) => [
          {
            key: 'delete',
            label: t('admin.media.delete'),
            destructive: true,
            onPress: () => setTarget(image),
          },
        ]}
      />
      <ConfirmDestructive
        open={target !== null}
        onOpenChange={(open) => !open && setTarget(null)}
        title={t('admin.media.confirmTitle')}
        consequences={[t('admin.media.confirmEffect'), t('admin.media.confirmIrreversible')]}
        confirmLabel={t('admin.media.confirm')}
        onConfirm={remove}
      />
    </AdminPage>
  );
}
