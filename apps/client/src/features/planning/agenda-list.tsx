/**
 * The Planning agenda list (feature 004, US2; contracts/ui-contract.md "Agenda list"): one
 * section per studio day that has classes ("mardi 13 octobre"), each row linking to the class
 * detail. Days without classes are left out. Shown at every width; the default below 1024 px.
 * Each row also offers **Dupliquer** (US4, FR-019), a separate link so it is not nested in
 * the row's own link.
 */
import type { AdminClass } from '@iris/api-client';
import { Link } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { Platform, View } from 'react-native';

import { formatDate } from '../../i18n/format';
import { useLanguage } from '../../preferences/language';
import { Text } from '../../ui/text';
import { LinkPressable } from '../../ui/link-pressable';
import { cn } from '../../ui/utils';
import { ClassBadges, classLabel, classTitle, teacherLabel, timeRange } from './class-facts';
import { classesOn } from './week';

export function AgendaList({
  days,
  classes,
  timeZone,
}: {
  days: string[];
  classes: AdminClass[];
  timeZone: string;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  return (
    <View className="gap-6" testID="agenda-list">
      {days.map((day) => {
        const items = classesOn(day, classes, timeZone);
        if (items.length === 0) return null;
        return (
          <View key={day} className="gap-2" nativeID={`agenda-${day}`}>
            <Text numeric variant="h4">
              {formatDate(`${day}T12:00:00Z`, language, 'UTC')}
            </Text>
            <View role="list" className="gap-2">
              {items.map((item) => {
                const { start, end } = timeRange(item, language, timeZone);
                const cancelled = item.status === 'cancelled';
                return (
                  <View role="listitem" key={item.id} className="gap-1">
                    <Link href={`/admin/schedule/${item.id}`} asChild>
                      <LinkPressable
                        accessibilityRole="link"
                        accessibilityLabel={classLabel(item, language, timeZone, t)}
                        className={cn(
                          'bg-card border-divider gap-1 rounded-card border p-3',
                          Platform.select({
                            web: 'hover:border-primary focus-visible:outline-2 focus-visible:outline-primary',
                          }),
                          (cancelled || item.status === 'archived') && 'opacity-70',
                        )}
                      >
                        <View className="flex-row flex-wrap items-baseline gap-x-3">
                          <Text className="font-sans-semibold">
                            {start} – {end}
                          </Text>
                          <Text className={cn('flex-1', cancelled && 'line-through')}>
                            {classTitle(item, language)}
                          </Text>
                        </View>
                        <Text className="text-muted text-sm">{teacherLabel(item, t)}</Text>
                        <ClassBadges item={item} language={language} t={t} />
                      </LinkPressable>
                    </Link>
                    <Link
                      href={{ pathname: '/admin/schedule/new', params: { from: item.id } }}
                      asChild
                    >
                      <LinkPressable
                        accessibilityRole="link"
                        accessibilityLabel={t('planning.duplicate.actionLabel', {
                          title: classTitle(item, language),
                        })}
                        className="self-end px-1"
                      >
                        <Text className="text-primary text-sm">
                          {t('planning.duplicate.action')}
                        </Text>
                      </LinkPressable>
                    </Link>
                  </View>
                );
              })}
            </View>
          </View>
        );
      })}
    </View>
  );
}
