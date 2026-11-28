/**
 * Booking page (FR-017, FR-037, US3): the page header plus the shared booking panel. After a
 * confirmed booking it shows the confirmation view (Done goes to "My bookings"). The same
 * panel runs in the schedule pop-up.
 */
import type { Booking } from '@iris/api-client';
import * as Linking from 'expo-linking';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { BookingConfirmation } from '../../../../src/features/booking-flow/booking-confirmation';
import { BookingPanel } from '../../../../src/features/booking-flow/booking-panel';
import {
  useBookingFlow,
  type BookingFlowResult,
} from '../../../../src/features/booking-flow/use-booking-flow';
import { PageHead } from '../../../../src/features/public-catalog/page-head';
import { PageHeader } from '../../../../src/ui/page-header';
import { ErrorState, LoadingSkeleton } from '../../../../src/ui/states';
import { usePublicPageLoading } from '../../../../src/features/public-catalog/page-loading';

export default function BookingSummaryScreen() {
  const { t } = useTranslation();
  const { classId } = useLocalSearchParams<{ classId: string }>();
  const flow = useBookingFlow(classId);
  const { state, reload } = flow;
  usePublicPageLoading(state.status === 'loading');
  const [done, setDone] = useState<{
    booking: Booking;
    payment: 'online' | 'pass' | 'voucher' | 'free';
    creditsLeft: number | null;
  } | null>(null);

  // The page title renders in every state (SC-015).
  if (state.status === 'loading') {
    return (
      <View className="mx-auto w-full max-w-2xl gap-6">
        <PageHeader title={t('book.title')} />
        <LoadingSkeleton count={1} shape="card" />
      </View>
    );
  }
  if (state.status === 'error') {
    return (
      <View className="mx-auto w-full max-w-2xl gap-6">
        <PageHeader title={t('book.title')} />
        <ErrorState error={state.error} onRetry={reload} />
      </View>
    );
  }
  const { item, full } = flow;

  const onResult = async (result: BookingFlowResult) => {
    if (result.kind === 'waitlisted') router.replace('/waitlist');
    else if (result.kind === 'confirmed') {
      const usedPass = flow.choice === 'pass' && flow.price > 0 && flow.passes.length > 0;
      setDone({
        booking: result.booking,
        payment: flow.price <= 0 ? 'free' : flow.choice,
        creditsLeft: usedPass ? Math.max(flow.passes[0].remainingSessions - 1, 0) : null,
      });
    } else if (result.kind === 'redirect') await Linking.openURL(result.url);
    else if (result.kind === 'waiting') router.replace(result.returnPath as never);
  };

  if (done && item) {
    return (
      <View className="mx-auto w-full max-w-2xl gap-6">
        <PageHead title={t('booking.confirmation.title')} />
        <BookingConfirmation
          item={item}
          booking={done.booking}
          payment={done.payment}
          creditsLeft={done.creditsLeft}
          onDone={() => router.replace('/bookings')}
        />
      </View>
    );
  }

  return (
    <View className="mx-auto w-full max-w-2xl gap-6">
      <PageHead title={t('book.title')} />
      <PageHeader title={full ? t('book.waitlistTitle') : t('book.title')} />
      <BookingPanel flow={flow} onResult={onResult} />
    </View>
  );
}
