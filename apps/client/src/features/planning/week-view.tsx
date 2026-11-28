/**
 * The Planning week view (feature 004, US2; contracts/ui-contract.md "Week view"), offered
 * from 1024 px: seven Monday-first columns, 15-minute rows from 06:00 to 23:00, class blocks
 * in up to three lanes with "+N" beyond, edge markers for classes outside those hours, and
 * empty future slots that open the scheduling form. The slot grid is one tab stop with
 * arrow-key roving focus (up/down by slot, left/right by day) and Enter to activate.
 *
 * The 24 px rows stay (WCAG target size), so the grid would run ~1,630 px. The day header stays
 * put and the grid (hour labels + columns) sits in its own vertical scroll box whose height is the
 * window height minus the space above it (floor 360 px), so the page does not scroll past the
 * week. It opens at the earlier of 08:00 and one hour before the week's first class (not before
 * 06:00), on mount and on week change; arrow-key focus scrolls itself into view.
 */
import { studioWallTimeToInstant, type AdminClass } from '@iris/api-client';
import { Link, router } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, Pressable, ScrollView, useWindowDimensions, View } from 'react-native';

import { formatDate, formatShortDate } from '../../i18n/format';
import { useLanguage } from '../../preferences/language';
import { Text } from '../../ui/text';
import { LinkPressable } from '../../ui/link-pressable';
import { cn } from '../../ui/utils';
import { classLabel, classTitle, teacherLabel, timeRange } from './class-facts';
import { studioToday } from './date-time';
import { wallTimeLabel } from './time-picker';
import { daySlots, FIRST_HOUR, placeClasses, SLOT_MINUTES, wallStartMinutes } from './week';

// 24 px is the smallest pointer target WCAG 2.2 accepts (axe `target-size`).
const SLOT_HEIGHT = 24;
const MIN_GRID_HEIGHT = 360;
// Space above the grid until the first measurement arrives (app header, planning header, tabs).
const DEFAULT_TOP = 240;
const DEFAULT_START_MINUTES = 8 * 60;
const FOCUS_RING = Platform.select({
  web: 'focus-visible:outline-2 focus-visible:outline-primary',
});

type Focusable = { focus: () => void } | null;

export function WeekView({
  days,
  classes,
  timeZone,
  onShowDay,
  now,
}: {
  days: string[];
  classes: AdminClass[];
  timeZone: string;
  /** "+N" and edge markers open that day in the list. */
  onShowDay: (day: string) => void;
  now?: Date;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const slots = useMemo(() => daySlots(), []);
  const today = studioToday(timeZone, now);
  const [focus, setFocus] = useState({
    day: Math.max(0, days.indexOf(today)),
    slot: 12 * (60 / SLOT_MINUTES) - FIRST_HOUR * 4,
  });
  const refs = useRef(new Map<string, Focusable>());
  const placements = useMemo(
    () => days.map((day) => placeClasses(day, classes, timeZone)),
    [days, classes, timeZone],
  );
  // Slots that already started are disabled (the form would refuse them anyway). Only today
  // needs instants: earlier days are all past and later days all future.
  const past = useMemo(() => {
    const current = (now ?? new Date()).getTime();
    return days.map((day) =>
      slots.map((slot) => {
        if (day !== today) return day < today;
        const start = studioWallTimeToInstant(day, slot, timeZone);
        return !('instant' in start) || start.instant.getTime() <= current;
      }),
    );
  }, [days, slots, timeZone, now, today]);

  // Scroll box: window height minus the space above the grid.
  const { height: windowHeight } = useWindowDimensions();
  const [top, setTop] = useState(DEFAULT_TOP);
  const rootRef = useRef<View>(null);
  const headerRef = useRef<View>(null);
  const measureTop = () => {
    const header = headerRef.current;
    const root = rootRef.current;
    if (!header || !root || typeof root.measureInWindow !== 'function') return;
    root.measureInWindow((_x, y) => {
      header.measure?.((_hx, _hy, _w, headerHeight) => {
        if (Number.isFinite(y) && Number.isFinite(headerHeight)) setTop(y + headerHeight);
      });
    });
  };
  const gridHeight = Math.max(MIN_GRID_HEIGHT, windowHeight - top);
  const scrollRef = useRef<ScrollView>(null);
  const scrollY = useRef(0);
  const firstStart = useMemo(() => {
    let first = Infinity;
    placements.forEach((placement) => {
      if (placement.before.length > 0) first = 0;
      placement.placed.forEach((placed) => {
        first = Math.min(first, placed.start);
      });
      placement.overflow.forEach((item) => {
        first = Math.min(first, wallStartMinutes(item, timeZone));
      });
    });
    return first;
  }, [placements, timeZone]);
  const openingMinutes = Math.max(
    FIRST_HOUR * 60,
    Math.min(DEFAULT_START_MINUTES, firstStart - 60),
  );
  const firstDay = days[0];
  useEffect(() => {
    const y = ((openingMinutes - FIRST_HOUR * 60) / SLOT_MINUTES) * SLOT_HEIGHT;
    scrollY.current = y;
    scrollRef.current?.scrollTo({ y, animated: false });
  }, [openingMinutes, firstDay]);
  const revealSlot = (slot: number) => {
    const slotTop = slot * SLOT_HEIGHT;
    let y = scrollY.current;
    if (slotTop < y) y = slotTop;
    else if (slotTop + SLOT_HEIGHT > y + gridHeight) y = slotTop + SLOT_HEIGHT - gridHeight;
    if (y !== scrollY.current) {
      scrollY.current = y;
      scrollRef.current?.scrollTo({ y, animated: false });
    }
  };

  const move = (dayDelta: number, slotDelta: number) => {
    const next = {
      day: Math.min(days.length - 1, Math.max(0, focus.day + dayDelta)),
      slot: Math.min(slots.length - 1, Math.max(0, focus.slot + slotDelta)),
    };
    setFocus(next);
    revealSlot(next.slot);
    refs.current.get(`${next.day}:${next.slot}`)?.focus();
  };
  const onKeyDown = (event: { key: string; preventDefault?: () => void }) => {
    const moves: Record<string, [number, number]> = {
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
    };
    const delta = moves[event.key];
    if (delta) {
      event.preventDefault?.();
      move(delta[0], delta[1]);
    }
  };
  const hourLabel = (hour: number) =>
    t('planning.week.hour', { hour, padded: String(hour).padStart(2, '0') });

  return (
    <View
      ref={rootRef}
      onLayout={measureTop}
      className="bg-card border-divider rounded-card border"
      testID="week-view"
    >
      <View ref={headerRef} className="border-divider flex-row border-b">
        <View className="w-12" />
        {days.map((day) => (
          <View
            key={day}
            className={cn('flex-1 items-center py-2', day === today && 'bg-primary/10')}
          >
            <Text
              className={cn(
                'text-sm',
                day === today ? 'font-sans-semibold text-primary' : 'text-ink',
              )}
            >
              {formatShortDate(`${day}T12:00:00Z`, language, 'UTC')}
              {day === today ? ` · ${t('planning.week.today')}` : ''}
            </Text>
          </View>
        ))}
      </View>
      <ScrollView
        ref={scrollRef}
        testID="week-scroll"
        style={{ height: gridHeight }}
        onScroll={(event) => {
          scrollY.current = event.nativeEvent.contentOffset.y;
        }}
        scrollEventThrottle={16}
      >
        <View
          className="flex-row"
          role="group"
          aria-label={t('planning.week.grid')}
          testID="week-grid"
          // Arrow keys exist on web only; native moves focus with the platform screen reader.
          {...(Platform.OS === 'web' ? ({ onKeyDown } as object) : {})}
        >
          <View className="w-12" aria-hidden>
            {slots.map((slot) =>
              slot.endsWith(':00') ? (
                <Text
                  key={slot}
                  className="text-muted pr-1 text-right text-xs"
                  style={{ height: SLOT_HEIGHT * 4 }}
                >
                  {hourLabel(Number(slot.slice(0, 2)))}
                </Text>
              ) : null,
            )}
          </View>
          {days.map((day, dayIndex) => {
            const placement = placements[dayIndex];
            const date = formatDate(`${day}T12:00:00Z`, language, 'UTC');
            return (
              <View
                key={day}
                className={cn(
                  'border-divider relative flex-1 border-l',
                  day === today && 'bg-primary/5',
                )}
                style={{ height: SLOT_HEIGHT * slots.length }}
              >
                {slots.map((slot, slotIndex) => {
                  const focused = focus.day === dayIndex && focus.slot === slotIndex;
                  const disabled = past[dayIndex][slotIndex];
                  return (
                    <Pressable
                      key={slot}
                      ref={(node) => {
                        refs.current.set(`${dayIndex}:${slotIndex}`, node as Focusable);
                      }}
                      accessibilityRole="button"
                      accessibilityLabel={t('planning.week.slot', {
                        date,
                        time: wallTimeLabel(slot, language),
                      })}
                      accessibilityState={{ disabled }}
                      aria-disabled={disabled}
                      // One tab stop for the whole grid; arrow keys move between slots.
                      tabIndex={focused ? 0 : -1}
                      onFocus={() => setFocus({ day: dayIndex, slot: slotIndex })}
                      onPress={
                        disabled
                          ? undefined
                          : () =>
                              router.push({
                                pathname: '/admin/schedule/new',
                                params: { date: day, time: slot },
                              })
                      }
                      className={cn(
                        'w-full',
                        slot.endsWith(':00') && 'border-divider border-t',
                        !disabled && Platform.select({ web: 'hover:bg-primary/10' }),
                        FOCUS_RING,
                      )}
                      style={{ height: SLOT_HEIGHT }}
                    />
                  );
                })}
                {placement.placed.map((placed) => {
                  const { start, end } = timeRange(placed.item, language, timeZone);
                  const cancelled = placed.item.status === 'cancelled';
                  return (
                    <Link key={placed.item.id} href={`/admin/schedule/${placed.item.id}`} asChild>
                      <LinkPressable
                        accessibilityRole="link"
                        accessibilityLabel={classLabel(placed.item, language, timeZone, t)}
                        className={cn(
                          'border-primary bg-surface absolute overflow-hidden rounded-md border-l-4 px-1 py-0.5 shadow-sm',
                          (cancelled || placed.item.status === 'archived') &&
                            'border-muted opacity-70',
                          FOCUS_RING,
                        )}
                        style={{
                          top: ((placed.start - FIRST_HOUR * 60) / SLOT_MINUTES) * SLOT_HEIGHT,
                          height: Math.max(
                            SLOT_HEIGHT * 2,
                            ((placed.end - placed.start) / SLOT_MINUTES) * SLOT_HEIGHT - 2,
                          ),
                          left: `${(placed.lane / placed.lanes) * 100}%`,
                          width: `${100 / placed.lanes}%`,
                        }}
                      >
                        <Text className="text-xs" numberOfLines={1}>
                          {start} – {end}
                        </Text>
                        <Text
                          className={cn('font-sans-semibold text-xs', cancelled && 'line-through')}
                          numberOfLines={2}
                        >
                          {classTitle(placed.item, language)}
                        </Text>
                        <Text className="text-muted text-xs" numberOfLines={1}>
                          {teacherLabel(placed.item, t)}
                          {placed.item.location ? ` · ${placed.item.location}` : ''}
                        </Text>
                        <Text numeric className="text-muted text-xs" numberOfLines={1}>
                          {t('planning.fill', {
                            booked: placed.item.bookedCount,
                            capacity: placed.item.capacity,
                          })}
                          {placed.item.status !== 'scheduled'
                            ? ` · ${t(`planning.status.${placed.item.status}`)}`
                            : ''}
                          {placed.item.seriesPosition && placed.item.seriesSize
                            ? ` · ${t('planning.series', { position: placed.item.seriesPosition, size: placed.item.seriesSize })}`
                            : ''}
                        </Text>
                      </LinkPressable>
                    </Link>
                  );
                })}
                {placement.overflow.length > 0 ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('planning.week.moreLabel', {
                      count: placement.overflow.length,
                      date,
                    })}
                    onPress={() => onShowDay(day)}
                    className={cn('bg-primary absolute right-0 rounded-md px-1', FOCUS_RING)}
                    style={{
                      top:
                        ((wallStartMinutes(placement.overflow[0], timeZone) - FIRST_HOUR * 60) /
                          SLOT_MINUTES) *
                        SLOT_HEIGHT,
                    }}
                  >
                    <Text className="text-on-primary text-xs">
                      {t('planning.week.more', { count: placement.overflow.length })}
                    </Text>
                  </Pressable>
                ) : null}
                {placement.before.length > 0 ? (
                  <EdgeMarker
                    label={t('planning.week.before', { count: placement.before.length })}
                    accessibilityLabel={t('planning.week.edgeLabel', {
                      count: placement.before.length,
                      date,
                    })}
                    onPress={() => onShowDay(day)}
                    position="top"
                  />
                ) : null}
                {placement.after.length > 0 ? (
                  <EdgeMarker
                    label={t('planning.week.after', { count: placement.after.length })}
                    accessibilityLabel={t('planning.week.edgeLabel', {
                      count: placement.after.length,
                      date,
                    })}
                    onPress={() => onShowDay(day)}
                    position="bottom"
                  />
                ) : null}
              </View>
            );
          })}
        </View>
      </ScrollView>
    </View>
  );
}

function EdgeMarker({
  label,
  accessibilityLabel,
  onPress,
  position,
}: {
  label: string;
  accessibilityLabel: string;
  onPress: () => void;
  position: 'top' | 'bottom';
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      className={cn(
        'bg-card border-divider absolute left-0 right-0 items-center rounded-md border',
        position === 'top' ? 'top-0' : 'bottom-0',
        FOCUS_RING,
      )}
    >
      <Text className="text-muted text-xs">{label}</Text>
    </Pressable>
  );
}
