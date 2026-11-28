/**
 * The 7-day strip of the public schedule (feature 010, US1, FR-001, FR-002, FR-006, FR-007).
 *
 * Presentational: the screen owns the week, the selected day and the class counts. Each day is
 * a toggle button (`aria-pressed`) in a labelled group; its accessible name gives the full
 * date plus "today" and "selected". The selected day is shown by its fill and by its name, not
 * by colour alone. Today carries an ochre "Today" marker; a dot (primary colour, hidden from assistive tech) shows days that have classes and their
 * count is part of the name. On a narrow screen the strip scrolls, the selected day is scrolled
 * into view and the next chip shows partly (T149).
 * The live region announcing the class count (`schedule-day-status`) lives in the screen.
 */
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, Pressable, ScrollView, View, type LayoutChangeEvent } from 'react-native';
import { startOfStudioDay } from '@iris/api-client';

import { formatDate, formatDayOfMonth, formatWeekdayShort } from '../../i18n/format';
import type { Language } from '../../i18n';
import { Text } from '../../ui/text';
import { cn } from '../../ui/utils';

const FOCUS = Platform.select({
  web: 'focus-visible:outline-2 focus-visible:outline-primary',
});

// FR-006: at least 44 x 44 points, whatever the content.
const TARGET = { minWidth: 56, minHeight: 88 };

// A ScrollView grows along the parent's main axis by default, so in the screen's column a
// horizontal strip would stretch its day buttons to the remaining page height.
const STRIP = { flexGrow: 0 };

export type DayStripProps = {
  /** The seven days of the week, Monday to Sunday, as studio-local `YYYY-MM-DD`. */
  days: readonly string[];
  selected: string;
  today: string;
  /**
   * Classes per day after the filters; a day with at least one gets a dot and the count in its
   * name. Empty days stay visible and plain.
   */
  classCounts: ReadonlyMap<string, number>;
  language: Language;
  timeZone: string;
  onSelect: (day: string) => void;
};

export function DayStrip({
  days,
  selected,
  today,
  classCounts,
  language,
  timeZone,
  onSelect,
}: DayStripProps) {
  const { t } = useTranslation();
  const scroller = useRef<ScrollView>(null);
  const offsets = useRef(new Map<string, number>());
  // T149: when the strip scrolls (phones), bring the selected day into view and leave the
  // start of the next chip showing, which tells the visitor that the strip continues.
  const reveal = (day: string) => {
    const x = offsets.current.get(day);
    if (x !== undefined) scroller.current?.scrollTo({ x: Math.max(0, x - 16), animated: false });
  };
  useEffect(() => reveal(selected), [selected]);
  return (
    <ScrollView
      ref={scroller}
      horizontal
      testID="day-strip-scroll"
      style={STRIP}
      showsHorizontalScrollIndicator={false}
      contentContainerClassName="min-w-full"
    >
      <View
        role="group"
        aria-label={t('schedule.strip.label')}
        accessibilityLabel={t('schedule.strip.label')}
        testID="day-strip"
        className="flex-1 flex-row gap-2"
      >
        {days.map((day) => {
          const instant = startOfStudioDay(day, timeZone);
          const isSelected = day === selected;
          const isToday = day === today;
          const count = classCounts.get(day) ?? 0;
          const name = [
            formatDate(instant, language, timeZone),
            count > 0 ? t('schedule.strip.count', { count }) : null,
            isToday ? t('schedule.strip.today') : null,
            isSelected ? t('schedule.strip.selected') : null,
          ]
            .filter(Boolean)
            .join(', ');
          return (
            <Pressable
              key={day}
              testID={`day-strip-${day}`}
              role="button"
              aria-label={name}
              accessibilityLabel={name}
              aria-pressed={isSelected}
              accessibilityState={{ selected: isSelected }}
              onLayout={(event: LayoutChangeEvent) => {
                offsets.current.set(day, event.nativeEvent.layout.x);
                if (day === selected) reveal(day);
              }}
              onPress={() => onSelect(day)}
              style={TARGET}
              className={cn(
                'flex-1 items-center justify-center gap-0.5 rounded-card border px-2 py-2',
                isSelected ? 'bg-primary-soft border-primary' : 'border-divider bg-card',
                FOCUS,
              )}
            >
              <Text
                className={cn('text-xs uppercase', isSelected ? 'text-ink' : 'text-muted')}
                importantForAccessibility="no"
              >
                {formatWeekdayShort(instant, language, timeZone)}
              </Text>
              <Text numeric className={cn('font-display text-2xl leading-none', 'text-ink')}>
                {formatDayOfMonth(instant, language, timeZone)}
              </Text>
              {isToday ? (
                <View
                  testID={`day-strip-today-pill-${day}`}
                  className="bg-secondary rounded-badge mt-0.5 shrink-0 px-2 py-px"
                >
                  <Text className="text-on-secondary text-xs font-medium">
                    {t('schedule.today')}
                  </Text>
                </View>
              ) : null}
              {count > 0 ? (
                <View
                  testID={`day-strip-dot-${day}`}
                  aria-hidden
                  className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-primary"
                />
              ) : null}
            </Pressable>
          );
        })}
      </View>
    </ScrollView>
  );
}
