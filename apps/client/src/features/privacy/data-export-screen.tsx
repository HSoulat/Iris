/** Download my data (FR-059): a readable PDF and a machine-readable JSON file. */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, View } from 'react-native';
import type { DataExportFormat } from '@iris/api-client';

import { Button } from '../../ui/button';
import { Text } from '../../ui/text';
import { StudentPage } from '../account/student-page';
import { usePublicPageLoading } from '../public-catalog/page-loading';
import { downloadDataExport } from './download';
import { privacyProblemMessage } from './problem-messages';

export function DataExportScreen({
  download = downloadDataExport,
}: {
  download?: (format: DataExportFormat) => Promise<void>;
}) {
  const { t } = useTranslation();
  usePublicPageLoading(false);
  const [busy, setBusy] = useState<DataExportFormat | null>(null);
  const [error, setError] = useState<string | null>(null);
  const start = async (format: DataExportFormat) => {
    setBusy(format);
    setError(null);
    try {
      await download(format);
    } catch (caught: unknown) {
      setError(privacyProblemMessage(caught, t));
    } finally {
      setBusy(null);
    }
  };
  return (
    <StudentPage title={t('privacy.data.title')} description={t('privacy.data.intro')}>
      {Platform.OS !== 'web' ? <Text variant="muted">{t('privacy.data.webOnly')}</Text> : null}
      <View className="bg-card border-divider gap-4 rounded-card border p-4 md:p-6">
        <View className="flex-row flex-wrap gap-3">
          <Button disabled={busy !== null} onPress={() => void start('pdf')}>
            <Text>{t('privacy.data.pdf')}</Text>
          </Button>
          <Button variant="outline" disabled={busy !== null} onPress={() => void start('json')}>
            <Text>{t('privacy.data.json')}</Text>
          </Button>
        </View>
        <Text variant="muted" className="max-w-prose">
          {t('privacy.data.limit')}
        </Text>
      </View>
      {error ? (
        <Text role="alert" className="text-danger">
          {error}
        </Text>
      ) : null}
    </StudentPage>
  );
}
