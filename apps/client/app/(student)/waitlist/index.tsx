/** My waitlist (FR-016): places waited for, offers with their deadline, and withdrawal. */
import { router } from 'expo-router';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import { newIdempotencyKey, type StudentClient } from '@iris/api-client';

import { StudentGrid, StudentPage, STUDENT_CARD } from '../../../src/features/account/student-page';
import { studentClient } from '../../../src/features/bookings/api';
import { useStudentResource } from '../../../src/features/bookings/use-bookings';
import { usePublicStudio } from '../../../src/features/public-catalog/studio-context';
import { formatDateTime } from '../../../src/i18n/format';
import { useLanguage } from '../../../src/preferences/language';
import { Button } from '../../../src/ui/button';
import { StatusBadge } from '../../../src/ui/status-badge';
import { EmptyState, ErrorState, LoadingSkeleton } from '../../../src/ui/states';
import { Text } from '../../../src/ui/text';
import { usePublicPageLoading } from '../../../src/features/public-catalog/page-loading';

export default function WaitlistScreen() {
  const { t } = useTranslation();
  const language = useLanguage();
  const { timeZone } = usePublicStudio();
  const load = useCallback(
    (client: StudentClient, signal: AbortSignal) => client.listWaitlist(signal),
    [],
  );
  const { state, reload } = useStudentResource(load);
  usePublicPageLoading(state.status === 'loading');
  const active =
    state.status === 'success'
      ? state.data.items.filter((e) => e.status === 'waiting' || e.status === 'offered')
      : [];
  return (
    <StudentPage title={t('waitlist.title')}>
      {state.status === 'loading' ? (
        <LoadingSkeleton count={2} shape="row" />
      ) : state.status === 'error' ? (
        <ErrorState error={state.error} onRetry={reload} />
      ) : active.length === 0 ? (
        <EmptyState
          title={t('waitlist.empty')}
          actionLabel={t('home.findClass')}
          onAction={() => router.push('/schedule')}
        />
      ) : (
        <StudentGrid>
          {active.map((entry) => (
            <View
              key={entry.id}
              className={`bg-card border-divider gap-2 rounded-card border p-4 md:p-6 ${STUDENT_CARD}`}
            >
              {entry.status === 'offered' ? (
                <>
                  <StatusBadge tone="accent" label={t('waitlist.offered')} />
                  {entry.offerExpiresAt ? (
                    <Text numeric>
                      {t('waitlist.offerUntil', {
                        time: formatDateTime(entry.offerExpiresAt, language, timeZone),
                      })}
                    </Text>
                  ) : null}
                  <Button
                    onPress={() =>
                      router.push({
                        pathname: '/classes/[classId]',
                        params: { classId: entry.classId },
                      })
                    }
                  >
                    <Text>{t('class.action.book')}</Text>
                  </Button>
                </>
              ) : (
                <>
                  <StatusBadge
                    tone="info"
                    label={t('waitlist.waiting', { position: entry.queuePosition ?? '–' })}
                  />
                  <View className="flex-row gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onPress={() =>
                        router.push({
                          pathname: '/classes/[classId]',
                          params: { classId: entry.classId },
                        })
                      }
                    >
                      <Text>{t('waitlist.seeClass')}</Text>
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onPress={async () => {
                        try {
                          await studentClient().withdrawFromWaitlist(entry.id, newIdempotencyKey());
                        } finally {
                          reload();
                        }
                      }}
                    >
                      <Text>{t('waitlist.withdraw')}</Text>
                    </Button>
                  </View>
                </>
              )}
            </View>
          ))}
        </StudentGrid>
      )}
    </StudentPage>
  );
}
