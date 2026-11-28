/**
 * One class in a list (home, schedule): day and studio-local time, duration, teacher, level,
 * and availability (FR-009, FR-013). The whole card links to the class detail.
 */
import { Link } from 'expo-router';
import CalendarX from 'lucide-react-native/icons/calendar-x';
import { useTranslation } from 'react-i18next';
import { Platform, View } from 'react-native';
import type { ClassSession, TimeOfDay } from '@iris/api-client';

import { formatDate, formatDuration, formatTime } from '../../i18n/format';
import { useLocalized } from '../../i18n/localized-text';
import { useLanguage } from '../../preferences/language';
import { availabilityOf } from '../../ui/availability-badge';
import { LinkPressable } from '../../ui/link-pressable';
import { StatusBadge } from '../../ui/status-badge';
import { Text } from '../../ui/text';
import { cn } from '../../ui/utils';
import { usePublicStudio } from './studio-context';

export function durationMinutes(item: Pick<ClassSession, 'startsAt' | 'endsAt'>): number {
  return Math.round((Date.parse(item.endsAt) - Date.parse(item.startsAt)) / 60_000);
}

/** "45 min", "1 h", "1 h 30" (French) / "1 h 30 min" (English). */
// Moved to the shared formats (feature 004); re-exported for existing imports.
export { formatDuration };

/** Morning before 12:00, afternoon 12:00–17:59, evening from 18:00, in the class's zone. */
export function timeOfDay(
  item: Pick<ClassSession, 'startsAt' | 'timezone'>,
  studioZone: string,
): TimeOfDay {
  const hour = Number(
    new Intl.DateTimeFormat('en-GB', {
      hour: '2-digit',
      hourCycle: 'h23',
      timeZone: item.timezone ?? studioZone,
    }).format(new Date(item.startsAt)),
  );
  if (hour < 12) return 'morning';
  return hour < 18 ? 'afternoon' : 'evening';
}

export const CARD_FOCUS = Platform.select({
  web: 'hover:border-primary focus-visible:outline-2 focus-visible:outline-primary',
});

export function ClassCard({
  item,
  showDate = true,
  className,
}: {
  item: ClassSession;
  showDate?: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const { timeZone: studioZone } = usePublicStudio();
  const timeZone = item.timezone ?? studioZone;
  const title = useLocalized(item.title);
  const level = useLocalized(item.level?.name ?? { fr: '', en: null });
  const when = showDate
    ? `${formatDate(item.startsAt, language, timeZone)}, ${formatTime(item.startsAt, language, timeZone)}`
    : formatTime(item.startsAt, language, timeZone);
  const cancelled = item.status === 'cancelled';
  // Quiet metadata (FR-013): one muted line, parts joined by "·"; empty parts are skipped.
  const parts: { key: string; text: string; lang?: string }[] = [
    { key: 'when', text: `${when} · ${formatDuration(durationMinutes(item), language)}` },
    { key: 'teacher', text: item.teacherName },
  ];
  if (item.level) {
    parts.push({ key: 'level', text: t('class.level', { level: level.text }), lang: level.lang });
  }
  if (!cancelled) {
    const availability = availabilityOf({
      remaining: item.availableCount,
      capacity: item.capacity,
    });
    parts.push({
      key: 'availability',
      text: t(`availability.${availability}`, { count: item.availableCount }),
    });
  }
  const shown = parts.filter((part) => part.text.trim() !== '');
  return (
    <Link href={{ pathname: '/classes/[classId]', params: { classId: item.id } }} asChild>
      <LinkPressable
        accessibilityRole="link"
        accessibilityLabel={`${title.text}, ${when}, ${item.teacherName}`}
        className={cn(
          'bg-card border-divider gap-2 rounded-card border p-4',
          CARD_FOCUS,
          className,
        )}
      >
        <View className="flex-row flex-wrap items-start justify-between gap-2">
          <Text className="font-display text-xl" {...({ lang: title.lang } as object)}>
            {title.text}
          </Text>
          {cancelled ? (
            <StatusBadge tone="danger" icon={CalendarX} label={t('availability.cancelled')} />
          ) : null}
        </View>
        <Text className="text-muted">
          {shown.map((part, index) => (
            <Text key={part.key} className="text-muted" {...({ lang: part.lang } as object)}>
              {index > 0 ? ' · ' : ''}
              {part.text}
            </Text>
          ))}
        </Text>
      </LinkPressable>
    </Link>
  );
}
