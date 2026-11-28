/**
 * One pass (FR-016): sessions left, status, expiry, and the refund of an unused pass. The
 * refund is confirmed in a dialog that states its outcome first (FR-020).
 */
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import type { StudentClient } from '@iris/api-client';

import { StudentPage } from '../../../src/features/account/student-page';
import { PASS_STATUS_TONE } from '../../../src/features/bookings/pass-status';
import { useStudentCommand, useStudentResource } from '../../../src/features/bookings/use-bookings';
import { usePublicStudio } from '../../../src/features/public-catalog/studio-context';
import { formatDate } from '../../../src/i18n/format';
import { useLanguage } from '../../../src/preferences/language';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '../../../src/ui/alert-dialog';
import { Button } from '../../../src/ui/button';
import { StatusBadge } from '../../../src/ui/status-badge';
import { EmptyState, ErrorState, LoadingSkeleton } from '../../../src/ui/states';
import { Text } from '../../../src/ui/text';
import { usePublicPageLoading } from '../../../src/features/public-catalog/page-loading';

export default function PassDetailScreen() {
  const { t } = useTranslation();
  const language = useLanguage();
  const { timeZone } = usePublicStudio();
  const { passId } = useLocalSearchParams<{ passId: string }>();
  const load = useCallback(
    async (client: StudentClient, signal: AbortSignal) =>
      (await client.listPasses(signal)).items.find((item) => item.id === passId) ?? null,
    [passId],
  );
  const { state, reload } = useStudentResource(load);
  usePublicPageLoading(state.status === 'loading');
  const refund = useStudentCommand(
    useCallback((client: StudentClient, key: string) => client.refundPass(passId, key), [passId]),
  );
  const [refunded, setRefunded] = useState(false);

  return (
    <StudentPage title={t('passes.detailTitle')}>
      {state.status === 'loading' ? (
        <LoadingSkeleton count={1} shape="card" />
      ) : state.status === 'error' ? (
        <ErrorState error={state.error} onRetry={reload} />
      ) : state.data === null ? (
        <EmptyState
          title={t('passes.notFound')}
          actionLabel={t('passes.backToList')}
          onAction={() => router.replace('/passes')}
        />
      ) : (
        <View
          testID="pass-detail"
          className="bg-card border-divider max-w-prose gap-3 rounded-card border p-4 md:p-6"
        >
          <StatusBadge
            tone={PASS_STATUS_TONE[state.data.status]}
            label={t(`passes.status.${state.data.status}`)}
          />
          <Text numeric variant="h2" className="border-b-0">
            {t('passes.sessionsLeft', { count: state.data.remainingSessions })}
          </Text>
          <Text numeric className="text-muted">
            {t('passes.expires', { date: formatDate(state.data.expiresAt, language, timeZone) })}
          </Text>
          <Text className="text-muted">{t('passes.refundRule')}</Text>
          {refunded ? <Text aria-live="polite">{t('passes.refundRequested')}</Text> : null}
          {refund.error ? (
            <Text role="alert" className="text-danger">
              {t('passes.refundFailed')}
            </Text>
          ) : null}
          {state.data.status === 'active' ? (
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button variant="outline" className="self-start" disabled={refund.pending}>
                  <Text>{t('passes.refund')}</Text>
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>{t('passes.refundConfirmTitle')}</AlertDialogTitle>
                  <AlertDialogDescription>{t('passes.refundConfirmBody')}</AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>
                    <Text>{t('passes.keep')}</Text>
                  </AlertDialogCancel>
                  <AlertDialogAction
                    onPress={async () => {
                      if ((await refund.execute()) !== null) {
                        setRefunded(true);
                        reload();
                      }
                    }}
                  >
                    <Text>{t('passes.refund')}</Text>
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          ) : null}
        </View>
      )}
    </StudentPage>
  );
}
