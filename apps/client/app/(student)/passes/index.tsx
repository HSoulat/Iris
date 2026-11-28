/**
 * Buy a pass (FR-016, T111; menu entry "Acheter une carte"): the student's passes with sessions left, and the published pass offers
 * to buy online (with an optional voucher). Errors use the shared states, never raw messages
 * (FR-004, SC-008).
 */
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import type { StudentClient } from '@iris/api-client';

import { StudentGrid, StudentPage, STUDENT_CARD } from '../../../src/features/account/student-page';
import { PASS_STATUS_TONE } from '../../../src/features/bookings/pass-status';
import { useStudentResource } from '../../../src/features/bookings/use-bookings';
import { usePassPurchase } from '../../../src/features/commerce/use-pass-purchase';
import { usePublicStudio } from '../../../src/features/public-catalog/studio-context';
import { formatDate, formatMoney } from '../../../src/i18n/format';
import { useLanguage } from '../../../src/preferences/language';
import { Button } from '../../../src/ui/button';
import { StatusBadge } from '../../../src/ui/status-badge';
import { EmptyState, ErrorState, LoadingSkeleton } from '../../../src/ui/states';
import { Text } from '../../../src/ui/text';
import { usePublicPageLoading } from '../../../src/features/public-catalog/page-loading';

export default function PassesScreen() {
  const { t } = useTranslation();
  const language = useLanguage();
  const { timeZone } = usePublicStudio();
  const load = useCallback(async (client: StudentClient, signal: AbortSignal) => {
    const [passes, offers] = await Promise.all([
      client.listPasses(signal),
      client.listPassOffers(signal),
    ]);
    return { passes: passes.items, offers: offers.items };
  }, []);
  const { state, reload } = useStudentResource(load);
  usePublicPageLoading(state.status === 'loading');
  const { buy, failed } = usePassPurchase();
  const { paid } = useLocalSearchParams<{ paid?: string }>();

  return (
    <StudentPage title={t('passes.title')}>
      {state.status === 'loading' ? (
        <LoadingSkeleton count={2} shape="row" />
      ) : state.status === 'error' ? (
        <ErrorState error={state.error} onRetry={reload} />
      ) : (
        <>
          {paid ? (
            <Text role="status" aria-live="polite" testID="passes-free-confirmed">
              {t('passes.freeConfirmed')}
            </Text>
          ) : null}
          <Text variant="h2">{t('passes.myTitle')}</Text>
          {state.data.passes.length === 0 ? (
            <EmptyState title={t('passes.empty')} />
          ) : (
            <StudentGrid>
              {state.data.passes.map((pass) => (
                <View
                  key={pass.id}
                  className={`bg-card border-divider gap-2 rounded-card border p-4 md:p-6 ${STUDENT_CARD}`}
                >
                  <StatusBadge
                    tone={PASS_STATUS_TONE[pass.status]}
                    label={t(`passes.status.${pass.status}`)}
                  />
                  <Text numeric variant="h4">
                    {t('passes.sessionsLeft', { count: pass.remainingSessions })}
                  </Text>
                  <Text numeric className="text-muted">
                    {t('passes.expires', { date: formatDate(pass.expiresAt, language, timeZone) })}
                  </Text>
                  <Button
                    variant="outline"
                    size="sm"
                    className="self-start"
                    onPress={() =>
                      router.push({ pathname: '/passes/[passId]', params: { passId: pass.id } })
                    }
                  >
                    <Text>{t('passes.details')}</Text>
                  </Button>
                </View>
              ))}
            </StudentGrid>
          )}

          <Text variant="h2">{t('passes.buyTitle')}</Text>
          {failed ? (
            <Text role="alert" className="text-danger">
              {t('passes.checkoutFailed')}
            </Text>
          ) : null}
          {state.data.offers.length === 0 ? (
            <EmptyState title={t('passes.noOffers')} />
          ) : (
            <StudentGrid>
              {state.data.offers.map((offer) => (
                <View
                  key={offer.id}
                  className={`bg-card border-divider gap-2 rounded-card border p-4 md:p-6 ${STUDENT_CARD}`}
                >
                  <Text variant="h4">{offer.name}</Text>
                  <Text numeric className="text-muted">
                    {t('passes.offer', {
                      count: offer.sessionCount,
                      days: offer.validityDays,
                      price: formatMoney(offer.priceMinor, offer.currency, language),
                    })}
                  </Text>
                  <View className="flex-row flex-wrap gap-2">
                    <Button onPress={() => buy(offer.id)}>
                      <Text>{t('passes.buy')}</Text>
                    </Button>
                    <Button
                      variant="ghost"
                      onPress={() =>
                        router.push({
                          pathname: '/vouchers/apply',
                          params: { purchaseType: 'session_pass', purchaseReference: offer.id },
                        })
                      }
                    >
                      <Text>{t('passes.haveVoucher')}</Text>
                    </Button>
                  </View>
                </View>
              ))}
            </StudentGrid>
          )}
        </>
      )}
    </StudentPage>
  );
}
