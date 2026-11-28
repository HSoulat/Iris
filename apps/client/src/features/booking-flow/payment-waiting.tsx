/**
 * After the payment provider returns (FR-019): wait for the server to confirm, never showing
 * "confirmed" before it does. Live updates plus polling every 3 s; after 30 s without an
 * outcome the on-screen wait stops and explains that the booking is still being confirmed, the
 * student will be notified, and the place stays held until the reservation expires. The live
 * subscription stays open, so the screen still turns to "confirmed" if the outcome arrives.
 */
import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import type { Booking } from '@iris/api-client';

import { studentClient } from '../bookings/api';
import { useLiveUpdates } from '../notifications/use-live-updates';
import { Button } from '../../ui/button';
import { PageHeader } from '../../ui/page-header';
import { Progress } from '../../ui/progress';
import { StatusBadge } from '../../ui/status-badge';
import { Text } from '../../ui/text';

export const POLL_MS = 3_000;
export const GIVE_UP_MS = 30_000;

type Phase = 'waiting' | 'slow' | 'confirmed' | 'failed';

export function phaseOf(booking: Booking | null, elapsedMs: number): Phase {
  if (booking?.status === 'confirmed') return 'confirmed';
  if (
    booking &&
    (booking.status === 'expired' ||
      booking.status === 'cancelled' ||
      booking.paymentStatus === 'failed')
  ) {
    return 'failed';
  }
  return elapsedMs >= GIVE_UP_MS ? 'slow' : 'waiting';
}

export function PaymentWaiting({
  bookingId,
  classId,
  onSettled,
}: {
  bookingId: string;
  classId: string;
  /** When set, called once with the confirmed booking instead of offering the detail route. */
  onSettled?: (booking: Booking) => void;
}) {
  const { t } = useTranslation();
  const [booking, setBooking] = useState<Booking | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const started = useRef(Date.now());
  const phase = phaseOf(booking, elapsed);
  const settledCalled = useRef(false);
  const onSettledRef = useRef(onSettled);
  onSettledRef.current = onSettled;

  useEffect(() => {
    if (phase === 'confirmed' && booking && !settledCalled.current && onSettledRef.current) {
      settledCalled.current = true;
      onSettledRef.current(booking);
    }
  }, [phase, booking]);

  const refresh = useRef(async () => {
    try {
      setBooking(await studentClient().getBooking(bookingId));
    } catch (error) {
      console.warn('[iris] booking refresh failed', error);
    }
  });

  useEffect(() => {
    void refresh.current();
    const timer = setInterval(() => {
      const now = Date.now() - started.current;
      setElapsed(now);
      if (now < GIVE_UP_MS) void refresh.current();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, []);

  useLiveUpdates(
    (event) => {
      if (!event || event.aggregateId === bookingId) void refresh.current();
    },
    { authenticated: true },
  );

  return (
    <View className="mx-auto w-full max-w-xl gap-6">
      <PageHeader title={t('rework.student.payment.title')} />
      <View
        className="bg-card border-divider gap-4 rounded-card border p-4 md:p-6"
        aria-live="polite"
      >
        {phase === 'confirmed' ? (
          <>
            <StatusBadge tone="success" label={t('payment.confirmedBadge')} />
            <Text variant="h2" className="border-b-0">
              {t('payment.confirmedTitle')}
            </Text>
            <Button
              onPress={() =>
                router.replace({ pathname: '/bookings/[bookingId]', params: { bookingId } })
              }
            >
              <Text>{t('payment.seeBooking')}</Text>
            </Button>
          </>
        ) : phase === 'failed' ? (
          <>
            <StatusBadge tone="danger" label={t('payment.failedBadge')} />
            <Text>{t('payment.failedBody')}</Text>
            <Button
              onPress={() =>
                router.replace({ pathname: '/classes/[classId]', params: { classId } })
              }
            >
              <Text>{t('payment.bookAgain')}</Text>
            </Button>
          </>
        ) : phase === 'slow' ? (
          <>
            <StatusBadge tone="warning" label={t('payment.pendingBadge')} />
            <Text>{t('payment.slowBody')}</Text>
            <Button variant="outline" onPress={() => router.replace('/bookings')}>
              <Text>{t('payment.myBookings')}</Text>
            </Button>
          </>
        ) : (
          <>
            <StatusBadge tone="info" label={t('payment.pendingBadge')} />
            <Text>{t('payment.waitingBody')}</Text>
            <Progress
              label={t('payment.waitingBody')}
              value={Math.min(100, (elapsed / GIVE_UP_MS) * 100)}
            />
          </>
        )}
      </View>
    </View>
  );
}
