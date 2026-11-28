/**
 * Booking confirmation view (FR-032): a check mark, the class, teacher, date and time,
 * location, how it was paid, the credits left when a pass was used, and the actions
 * "Add to calendar" (the existing calendar export), "View booking" and "Done".
 */
import type { Booking, ClassSession } from '@iris/api-client';
import * as Linking from 'expo-linking';
import { Link } from 'expo-router';
import Check from 'lucide-react-native/icons/check';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { formatDateTime } from '../../i18n/format';
import { useLocalized } from '../../i18n/localized-text';
import { useLanguage } from '../../preferences/language';
import { Button } from '../../ui/button';
import { Text } from '../../ui/text';
import { studentClient } from '../bookings/api';
import { usePublicStudio } from '../public-catalog/studio-context';

export type PaymentUsed = 'online' | 'pass' | 'voucher' | 'free';

interface BookingConfirmationProps {
  item: ClassSession;
  booking: Booking;
  payment: PaymentUsed;
  /** Sessions left on the pass after this booking; null when no pass was used. */
  creditsLeft: number | null;
  onDone: () => void;
}

export function BookingConfirmation({
  item,
  booking,
  payment,
  creditsLeft,
  onDone,
}: BookingConfirmationProps) {
  const { t } = useTranslation();
  const language = useLanguage();
  const { timeZone } = usePublicStudio();
  const title = useLocalized(item.title);
  const method =
    payment === 'free'
      ? t('class.free')
      : payment === 'pass'
        ? t('booking.confirmation.pass')
        : t(payment === 'voucher' ? 'book.voucher' : 'book.online');

  return (
    <View className="gap-6" testID="booking-confirmation">
      <View className="items-center gap-2">
        <View className="bg-success/15 size-12 items-center justify-center rounded-full">
          <Check size={28} className="text-success" aria-hidden />
        </View>
        <Text variant="h3">{t('booking.confirmation.title')}</Text>
      </View>
      <View className="bg-card border-divider gap-2 rounded-card border p-4">
        <Text className="font-display text-2xl" {...({ lang: title.lang } as object)}>
          {title.text}
        </Text>
        <Text numeric className="text-muted">
          {formatDateTime(item.startsAt, language, item.timezone ?? timeZone)} · {item.teacherName}
        </Text>
        {item.location ? <Text className="text-muted">{item.location}</Text> : null}
        <Text>{t('booking.confirmation.paidWith', { method })}</Text>
        {creditsLeft !== null ? (
          <Text>{t('booking.confirmation.creditsLeft', { count: creditsLeft })}</Text>
        ) : null}
      </View>
      <View className="gap-3">
        <Button
          variant="outline"
          testID="booking-confirmation-calendar"
          onPress={() => Linking.openURL(studentClient().getCalendarEntryUrl(booking.id, language))}
        >
          <Text>{t('booking.confirmation.addToCalendar')}</Text>
        </Button>
        <Link
          href={{ pathname: '/bookings/[bookingId]', params: { bookingId: booking.id } }}
          asChild
        >
          <Button variant="outline" accessibilityRole="link">
            <Text>{t('booking.confirmation.viewBooking')}</Text>
          </Button>
        </Link>
        <Button testID="booking-confirmation-done" onPress={onDone}>
          <Text>{t('booking.confirmation.done')}</Text>
        </Button>
      </View>
    </View>
  );
}
