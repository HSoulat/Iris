/**
 * Time left on a pending reservation or a waitlist offer (FR-018). The deadline comes from the
 * server (`expiresAt`); the client clock only counts down to it, so a refetch with a new expiry
 * re-syncs immediately. Screen readers hear the time through a polite live region at most once
 * a minute, not every second. At zero it says the place was released and offers to book again.
 */
import Timer from 'lucide-react-native/icons/timer';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { Button } from '../../ui/button';
import { Icon } from '../../ui/icon';
import { Text } from '../../ui/text';

export function remainingMs(expiresAt: string, now: number): number {
  return Math.max(0, Date.parse(expiresAt) - now);
}

function clock(ms: number): string {
  const total = Math.ceil(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, '0');
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}` : `${minutes}:${seconds}`;
}

export function Countdown({ expiresAt, onBookAgain }: { expiresAt: string; onBookAgain: () => void }) {
  const { t } = useTranslation();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [expiresAt]);
  const left = remainingMs(expiresAt, now);
  const minutesLeft = Math.ceil(left / 60_000);

  if (left === 0) {
    return (
      <View className="gap-2" role="status">
        <Text className="text-danger">{t('countdown.expired')}</Text>
        <Button variant="outline" onPress={onBookAgain} className="self-start">
          <Text>{t('countdown.bookAgain')}</Text>
        </Button>
      </View>
    );
  }
  return (
    <View className="flex-row items-center gap-2">
      <Icon as={Timer} className="text-accent size-5" />
      <Text>
        {t('countdown.label')}{' '}
        <Text testID="countdown-time" className="font-sans-semibold text-accent" aria-hidden>
          {clock(left)}
        </Text>
      </Text>
      <Text testID="countdown-announcement" accessibilityLiveRegion="polite" aria-live="polite" className="sr-only">
        {t('countdown.announce', { count: minutesLeft })}
      </Text>
    </View>
  );
}
