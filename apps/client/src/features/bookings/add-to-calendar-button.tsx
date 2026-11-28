/**
 * "Add to calendar" for one confirmed, upcoming booking: opens the booking's `.ics` file.
 * Shared by the booking detail screen and the bookings list. Renders nothing otherwise.
 */
import * as Linking from 'expo-linking';
import CalendarPlus from 'lucide-react-native/icons/calendar-plus';
import { useTranslation } from 'react-i18next';
import type { Booking } from '@iris/api-client';

import { apiBaseUrl } from '../../config/api-base-url';
import { useLanguage } from '../../preferences/language';
import { Button, type ButtonProps } from '../../ui/button';
import { Icon } from '../../ui/icon';
import { Text } from '../../ui/text';

export function AddToCalendarButton({
  booking,
  startsAt,
  accessibilityLabel,
  size,
}: {
  booking: Pick<Booking, 'id' | 'status'>;
  startsAt: string;
  accessibilityLabel?: string;
  size?: ButtonProps['size'];
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const baseUrl = apiBaseUrl();
  if (booking.status !== 'confirmed' || !baseUrl || Date.parse(startsAt) <= Date.now()) {
    return null;
  }
  return (
    <Button
      variant="outline"
      size={size}
      accessibilityLabel={accessibilityLabel}
      onPress={() =>
        void Linking.openURL(
          new URL(
            `/api/v1/bookings/${booking.id}/calendar.ics?lang=${language}`,
            baseUrl,
          ).toString(),
        )
      }
    >
      <Icon as={CalendarPlus} className="size-4" />
      <Text>{t('bookings.addToCalendar')}</Text>
    </Button>
  );
}
