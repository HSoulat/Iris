/**
 * My bookings (FR-016, FR-018, FR-020): upcoming and past tabs, the pending-reservation
 * countdown, and a prominent notice when a waitlist place is offered (US3 AS5).
 */
import { StudentPage, StudentStack } from '../../../src/features/account/student-page';
import { Link, router } from 'expo-router';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import type { Booking, ClassSession, StudentClient } from '@iris/api-client';

import { Countdown } from '../../../src/features/booking-flow/countdown';
import { classesById } from '../../../src/features/bookings/class-lookup';
import { AddToCalendarButton } from '../../../src/features/bookings/add-to-calendar-button';
import { CancelBookingDialog } from '../../../src/features/bookings/cancel-booking-dialog';
import {
  bookingStatusKey,
  isCancellable,
  predictCancellationOutcome,
} from '../../../src/features/bookings/labels';
import { useStudentResource } from '../../../src/features/bookings/use-bookings';
import { useLiveUpdates } from '../../../src/features/notifications/use-live-updates';
import { CARD_FOCUS } from '../../../src/features/public-catalog/class-card';
import { usePublicStudio } from '../../../src/features/public-catalog/studio-context';
import { formatDateTime } from '../../../src/i18n/format';
import { useLocalized } from '../../../src/i18n/localized-text';
import { useLanguage } from '../../../src/preferences/language';
import { Button } from '../../../src/ui/button';
import { LinkPressable } from '../../../src/ui/link-pressable';
import { StatusBadge, type StatusTone } from '../../../src/ui/status-badge';
import { EmptyState, ErrorState, LoadingSkeleton } from '../../../src/ui/states';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../../src/ui/tabs';
import { Text } from '../../../src/ui/text';
import { cn } from '../../../src/ui/utils';
import { usePublicPageLoading } from '../../../src/features/public-catalog/page-loading';

const TONE: Record<Booking['status'], StatusTone> = {
  pending_payment: 'warning',
  confirmed: 'success',
  cancelled: 'danger',
  expired: 'danger',
  attended: 'info',
  absent: 'warning',
};

export default function MyBookingsScreen() {
  const { t } = useTranslation();
  const [tab, setTab] = useState('upcoming');
  const load = useCallback(async (client: StudentClient, signal: AbortSignal) => {
    const [bookings, waitlist] = await Promise.all([
      client.listBookings(signal),
      client.listWaitlist(signal),
    ]);
    const classes = await classesById(
      [...bookings.items.map((b) => b.classId), ...waitlist.items.map((w) => w.classId)],
      signal,
    );
    return {
      bookings: bookings.items,
      offers: waitlist.items.filter((w) => w.status === 'offered'),
      classes,
    };
  }, []);
  const { state, reload } = useStudentResource(load);
  usePublicPageLoading(state.status === 'loading');
  // A payment confirmed after the return page gave up (FR-019) shows up here without reload.
  useLiveUpdates(() => reload(), { authenticated: true });

  return (
    <StudentPage title={t('bookings.title')}>
      {state.status === 'loading' ? (
        <LoadingSkeleton rows={3} rowHeight={88} shape="row" />
      ) : state.status === 'error' ? (
        <ErrorState error={state.error} onRetry={reload} />
      ) : (
        <>
          {state.data.offers.map((offer) => (
            <View
              key={offer.id}
              role="alert"
              className="bg-card border-accent gap-3 rounded-card border-2 p-4 md:p-6"
            >
              <Text className="font-sans-semibold text-accent text-lg">
                {t('bookings.offerNotice')}
              </Text>
              {offer.offerExpiresAt ? (
                <Countdown
                  expiresAt={offer.offerExpiresAt}
                  onBookAgain={() => router.push('/schedule')}
                />
              ) : null}
              <Button
                className="self-start"
                onPress={() =>
                  router.push({
                    pathname: '/classes/[classId]',
                    params: { classId: offer.classId },
                  })
                }
              >
                <Text>{t('bookings.offerAction')}</Text>
              </Button>
            </View>
          ))}
          <Tabs value={tab} onValueChange={setTab} className="gap-4">
            <TabsList className="self-start">
              <TabsTrigger value="upcoming">
                <Text>{t('bookings.upcoming')}</Text>
              </TabsTrigger>
              <TabsTrigger value="past">
                <Text>{t('bookings.past')}</Text>
              </TabsTrigger>
            </TabsList>
            {(['upcoming', 'past'] as const).map((which) => {
              const items = split(state.data.bookings, state.data.classes)[which];
              return (
                <TabsContent key={which} value={which}>
                  {items.length === 0 ? (
                    <EmptyState
                      title={
                        which === 'upcoming' ? t('bookings.emptyUpcoming') : t('bookings.emptyPast')
                      }
                      actionLabel={t('bookings.findClass')}
                      onAction={() => router.push('/schedule')}
                    />
                  ) : (
                    <StudentStack>
                      {items.map((booking) => (
                        <BookingRow
                          key={booking.id}
                          booking={booking}
                          item={state.data.classes.get(booking.classId) ?? null}
                          onCancelled={reload}
                        />
                      ))}
                    </StudentStack>
                  )}
                </TabsContent>
              );
            })}
          </Tabs>
        </>
      )}
    </StudentPage>
  );
}

function split(bookings: Booking[], classes: Map<string, ClassSession | null>) {
  const now = Date.now();
  const upcoming: Booking[] = [];
  const past: Booking[] = [];
  for (const booking of bookings) {
    const item = classes.get(booking.classId);
    const active = booking.status === 'confirmed' || booking.status === 'pending_payment';
    (active && item && Date.parse(item.startsAt) > now ? upcoming : past).push(booking);
  }
  const startOf = (b: Booking) => Date.parse(classes.get(b.classId)?.startsAt ?? b.createdAt);
  upcoming.sort((a, b) => startOf(a) - startOf(b));
  past.sort((a, b) => startOf(b) - startOf(a));
  return { upcoming, past };
}

function BookingRow({
  booking,
  item,
  onCancelled,
}: {
  booking: Booking;
  item: ClassSession | null;
  onCancelled: () => void;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const { timeZone } = usePublicStudio();
  const title = useLocalized(
    item?.title ?? { fr: t('bookings.classCancelled'), en: t('bookings.classCancelled') },
  );
  const when = item ? formatDateTime(item.startsAt, language, item.timezone ?? timeZone) : '';
  const cancellable = isCancellable(booking, item);
  const calendar = booking.status === 'confirmed' && item !== null;
  // The actions sit beside the link, not inside it: no button nested in a link.
  return (
    <View className={cn('bg-card border-divider gap-3 rounded-card border p-4 md:p-6')}>
      <Link href={{ pathname: '/bookings/[bookingId]', params: { bookingId: booking.id } }} asChild>
        <LinkPressable accessibilityRole="link" className={cn('gap-2 rounded-card', CARD_FOCUS)}>
          <View className="flex-row flex-wrap items-center justify-between gap-2">
            <Text className="font-display text-xl" {...({ lang: title.lang } as object)}>
              {title.text}
            </Text>
            <StatusBadge tone={TONE[booking.status]} label={t(bookingStatusKey(booking))} />
          </View>
          {item ? (
            <Text numeric className="text-muted">
              {when} · {item.teacherName}
            </Text>
          ) : null}
          {booking.status === 'pending_payment' && booking.expiresAt ? (
            <Countdown
              expiresAt={booking.expiresAt}
              onBookAgain={() =>
                router.push({
                  pathname: '/classes/[classId]',
                  params: { classId: booking.classId },
                })
              }
            />
          ) : null}
        </LinkPressable>
      </Link>
      {cancellable && item ? (
        <View className="flex-row flex-wrap gap-2">
          {calendar ? (
            <AddToCalendarButton
              booking={booking}
              startsAt={item.startsAt}
              size="touch"
              accessibilityLabel={t('bookings.addToCalendarFor', { title: title.text, date: when })}
            />
          ) : null}
          <CancelBookingDialog
            bookingId={booking.id}
            predicted={predictCancellationOutcome({
              booking,
              startsAt: item.startsAt,
              priceMinor: item.priceMinor ?? 0,
              now: Date.now(),
            })}
            onCancelled={onCancelled}
            triggerSize="touch"
            triggerLabel={t('bookings.cancelFor', { title: title.text, date: when })}
          />
        </View>
      ) : null}
    </View>
  );
}
