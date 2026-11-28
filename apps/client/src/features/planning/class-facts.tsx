/**
 * The facts every Planning class shows, in the week view and the list alike (feature 004,
 * contracts/ui-contract.md): time range, title in the interface language (French fallback),
 * teacher, level, location, fill, status and series position. Status is always written, never
 * shown by colour alone.
 */
import type { AdminClass } from '@iris/api-client';
import type { TFunction } from 'i18next';
import { View } from 'react-native';

import { formatTime, type Language } from '../../i18n/format';
import { Badge } from '../../ui/badge';
import { Text } from '../../ui/text';
import { cn } from '../../ui/utils';

export function classTitle(item: AdminClass, language: Language): string {
  return language === 'en' && item.title.en ? item.title.en : item.title.fr;
}

export function timeRange(
  item: AdminClass,
  language: Language,
  timeZone: string,
): { start: string; end: string } {
  return {
    start: formatTime(item.startsAt, language, timeZone),
    end: formatTime(item.endsAt, language, timeZone),
  };
}

export function teacherLabel(item: AdminClass, t: TFunction): string {
  return item.teacherActive && item.teacherName ? item.teacherName : t('planning.teacherInactive');
}

/** The accessible name of a class link: title, times and teacher. */
export function classLabel(
  item: AdminClass,
  language: Language,
  timeZone: string,
  t: TFunction,
): string {
  const { start, end } = timeRange(item, language, timeZone);
  return t('planning.classLabel', {
    title: classTitle(item, language),
    start,
    end,
    teacher: teacherLabel(item, t),
  });
}

/** Level, location, fill, status (when not scheduled) and series badges. */
export function ClassBadges({
  item,
  language,
  t,
  compact = false,
}: {
  item: AdminClass;
  language: Language;
  t: TFunction;
  compact?: boolean;
}) {
  const level = item.level
    ? language === 'en' && item.level.name.en
      ? item.level.name.en
      : item.level.name.fr
    : null;
  return (
    <View className={cn('flex-row flex-wrap items-center gap-1', compact && 'gap-0.5')}>
      {level ? (
        <Badge variant="secondary">
          <Text>{level}</Text>
        </Badge>
      ) : null}
      {item.location ? <Text className="text-muted text-xs">{item.location}</Text> : null}
      <Text
        numeric
        className="text-muted text-xs"
        accessibilityLabel={t('planning.fillLabel', {
          booked: item.bookedCount,
          capacity: item.capacity,
        })}
      >
        {t('planning.fill', { booked: item.bookedCount, capacity: item.capacity })}
      </Text>
      {item.status !== 'scheduled' ? (
        <Badge variant={item.status === 'cancelled' ? 'destructive' : 'outline'}>
          <Text>{t(`planning.status.${item.status}`)}</Text>
        </Badge>
      ) : null}
      {item.seriesId && item.seriesPosition && item.seriesSize ? (
        <Badge
          variant="outline"
          accessibilityLabel={t('planning.seriesLabel', {
            position: item.seriesPosition,
            size: item.seriesSize,
          })}
        >
          <Text>
            {t('planning.series', { position: item.seriesPosition, size: item.seriesSize })}
          </Text>
        </Badge>
      ) : null}
    </View>
  );
}
