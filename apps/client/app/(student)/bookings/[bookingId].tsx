/**
 * One booking (FR-018, FR-020, FR-021): status, the countdown while payment is pending, pay or
 * use a pass, "Add to calendar", and cancellation through a dialog that states the outcome
 * before the student confirms. A pending reservation is never shown as confirmed.
 */
import * as Linking from 'expo-linking';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import type { StudentClient } from '@iris/api-client';

import { StudentPage } from '../../../src/features/account/student-page';
import { Countdown } from '../../../src/features/booking-flow/countdown';
import { AddToCalendarButton } from '../../../src/features/bookings/add-to-calendar-button';
import { CancelBookingDialog } from '../../../src/features/bookings/cancel-booking-dialog';
import { classesById } from '../../../src/features/bookings/class-lookup';
import {
  bookingStatusKey,
  isCancellable,
  predictCancellationOutcome,
  recordedOutcomeKey,
} from '../../../src/features/bookings/labels';
import { useStudentCommand, useStudentResource } from '../../../src/features/bookings/use-bookings';
import { usePublicStudio } from '../../../src/features/public-catalog/studio-context';
import { formatDateTime, formatMoney } from '../../../src/i18n/format';
import { useLocalized } from '../../../src/i18n/localized-text';
import { useLanguage } from '../../../src/preferences/language';
import { Button } from '../../../src/ui/button';
import { StatusBadge } from '../../../src/ui/status-badge';
import { ErrorState, LoadingSkeleton } from '../../../src/ui/states';
import { Text } from '../../../src/ui/text';
import { usePublicPageLoading } from '../../../src/features/public-catalog/page-loading';

export default function BookingDetailScreen() {
  const { t } = useTranslation();
  const language = useLanguage();
  const { timeZone, currency } = usePublicStudio();
  const { bookingId } = useLocalSearchParams<{ bookingId: string }>();
  const load = useCallback(
    async (client: StudentClient, signal: AbortSignal) => {
      const [booking, passes] = await Promise.all([
        client.getBooking(bookingId, signal),
        client.listPasses(signal),
      ]);
      const classes = await classesById([booking.classId], signal);
      return { booking, item: classes.get(booking.classId) ?? null, passes: passes.items };
    },
    [bookingId],
  );
  const { state, reload } = useStudentResource(load);
  usePublicPageLoading(state.status === 'loading');
  const [notice, setNotice] = useState<string | null>(null);
  const [cancelFailed, setCancelFailed] = useState(false);
  const title = useLocalized(
    state.status === 'success' && state.data.item
      ? state.data.item.title
      : { fr: t('bookings.classCancelled'), en: t('bookings.classCancelled') },
  );

  const pay = useStudentCommand(
    useCallback(
      (client: StudentClient, key: string) =>
        client.startCheckout(
          {
            purchaseType: 'class_booking',
            purchaseReference: bookingId,
            returnUrl: Linking.createURL(
              `/book/${state.status === 'success' ? state.data.booking.classId : ''}/return?bookingId=${bookingId}`,
            ),
          },
          key,
        ),
      [bookingId, state],
    ),
  );
  const activePass =
    state.status === 'success'
      ? state.data.passes.find((p) => p.status === 'active' && p.remainingSessions > 0)
      : undefined;
  const applyPass = useStudentCommand(
    useCallback(
      (client: StudentClient, key: string) =>
        client.applyPass(bookingId, activePass?.id ?? '', key),
      [bookingId, activePass?.id],
    ),
  );

  // The page title renders in every state (SC-015): the list title stands in until the booking loads.
  if (state.status === 'loading') {
    return (
      <StudentPage title={t('bookings.title')}>
        <LoadingSkeleton count={1} shape="card" />
      </StudentPage>
    );
  }
  if (state.status === 'error') {
    return (
      <StudentPage title={t('bookings.title')}>
        <ErrorState error={state.error} onRetry={reload} />
      </StudentPage>
    );
  }

  const { booking, item } = state.data;
  const pending = booking.status === 'pending_payment';
  const cancellable = isCancellable(booking, item);
  const recorded = recordedOutcomeKey(booking.cancellationOutcome);
  const predicted = item
    ? predictCancellationOutcome({
        booking,
        startsAt: item.startsAt,
        priceMinor: item.priceMinor ?? 0,
        now: Date.now(),
      })
    : 'late';
  const failed = cancelFailed || pay.error || applyPass.error;

  return (
    <StudentPage
      title={title.text}
      header={{
        titleLang: title.lang,
        focusableTitle: true,
        actions: (
          <StatusBadge
            tone={booking.status === 'confirmed' ? 'success' : pending ? 'warning' : 'danger'}
            label={t(bookingStatusKey(booking))}
          />
        ),
      }}
      description={
        item
          ? `${formatDateTime(item.startsAt, language, item.timezone ?? timeZone)} · ${item.teacherName}${
              item.location ? ` · ${item.location}` : ''
            }`
          : undefined
      }
    >
      <View testID="booking-detail" className="max-w-prose gap-6">
        {pending && booking.expiresAt ? (
          <View className="bg-card border-accent gap-3 rounded-card border p-4 md:p-6">
            <Countdown
              expiresAt={booking.expiresAt}
              onBookAgain={() =>
                router.push({
                  pathname: '/classes/[classId]',
                  params: { classId: booking.classId },
                })
              }
            />
            <View className="flex-row flex-wrap gap-2">
              <Button
                disabled={pay.pending}
                onPress={async () => {
                  const started = await pay.execute();
                  if (started?.providerRedirectUrl) {
                    await Linking.openURL(started.providerRedirectUrl);
                  } else if (started?.status === 'confirmed') {
                    setNotice(t('passes.freeConfirmed'));
                    reload();
                  }
                }}
              >
                <Text numeric>
                  {t('bookings.pay')}
                  {item?.priceMinor ? ` · ${formatMoney(item.priceMinor, currency, language)}` : ''}
                </Text>
              </Button>
              {activePass ? (
                <Button
                  variant="outline"
                  disabled={applyPass.pending}
                  onPress={async () => {
                    const result = await applyPass.execute();
                    if (result && !result.settled) setNotice(t('bookings.passPending'));
                    reload();
                  }}
                >
                  <Text numeric>
                    {t('bookings.usePass', { count: activePass.remainingSessions })}
                  </Text>
                </Button>
              ) : null}
            </View>
          </View>
        ) : null}

        {recorded ? <Text>{t(recorded)}</Text> : null}
        {notice ? <Text aria-live="polite">{notice}</Text> : null}
        {failed ? (
          <Text role="alert" className="text-danger">
            {t('bookings.actionFailed')}
          </Text>
        ) : null}

        <View className="flex-row flex-wrap gap-2">
          {item ? <AddToCalendarButton booking={booking} startsAt={item.startsAt} /> : null}
          {cancellable ? (
            <CancelBookingDialog
              bookingId={bookingId}
              predicted={predicted}
              onCancelled={reload}
              onErrorChange={setCancelFailed}
            />
          ) : null}
        </View>
      </View>
    </StudentPage>
  );
}
