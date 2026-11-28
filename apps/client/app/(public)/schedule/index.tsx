/**
 * Schedule (FR-011, FR-012, US2; feature 010 US1): a 7-day strip picks one day of a studio-local
 * week and the list shows only that day's classes. The time zone is named, previous/next week
 * and "this week" are kept, and the week, the day and the filters of teacher, level, and time
 * of day live in the URL (`?week=&day=&teacher=&level=&time=&past=`) so a view can be shared or
 * reloaded. A class that has started (`startsAt <= now`) is past and muted, without the booking
 * action. Today, the day list and the empty state count only upcoming classes and a "Previous
 * classes (N)" toggle (`past=1`) lists the past ones first; a day entirely in the past lists its
 * classes directly, with no toggle; the status line counts only upcoming classes (feature 010,
 * T123, T133, T135).
 * Previous/next week keeps the weekday; once the new week has loaded, an empty weekday gives way
 * to the next day with classes (else the earliest), written to `day` in the URL (T141). A day in
 * the URL (reload, shared link, strip pick) and "This week" are left as they are. With no day in
 * the URL (first visit, nav link) the same rule opens on today if it has upcoming classes, else
 * the next day of the week with classes, written with `replace` (T149).
 * The booking pop-up (US3) opens from `book=<classId>`; `booking=<id>` is added when a payment
 * returns, so a reload or a sign-in return reopens it. Signed out, the booking action goes to
 * sign-in first and comes back here with `book` set (FR-034).
 */
import { router, useLocalSearchParams } from 'expo-router';
import CalendarDays from 'lucide-react-native/icons/calendar-days';
import ChevronLeft from 'lucide-react-native/icons/chevron-left';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import {
  shiftDate,
  startOfStudioDay,
  studioLocalDate,
  studioPeriod,
  type ClassSession,
  type Media,
  type PublicCatalogClient,
  type TimeOfDay,
} from '@iris/api-client';

import { returnToFor, safeReturnTo } from '../../../src/features/auth/return-to';
import { useSession } from '../../../src/features/auth/current-user';
import { BookingDialog } from '../../../src/features/booking-flow/booking-dialog';
import { timeOfDay } from '../../../src/features/public-catalog/class-card';
import { ClassRow } from '../../../src/features/public-catalog/class-row';
import { DayStrip } from '../../../src/features/public-catalog/day-strip';
import { loadWeek } from '../../../src/features/public-catalog/load-week';
import { PageHead } from '../../../src/features/public-catalog/page-head';
import {
  classesOnDay,
  landingDay,
  resolveDay,
  shiftWeekKeepingWeekday,
} from '../../../src/features/public-catalog/schedule-day';
import { useRestoreFocus } from '../../../src/features/public-catalog/restore-focus';
import { ScheduleFilters } from '../../../src/features/public-catalog/schedule-filters';
import { usePublicStudio } from '../../../src/features/public-catalog/studio-context';
import { usePublicPageLoading } from '../../../src/features/public-catalog/page-loading';
import { useCatalogResource } from '../../../src/features/public-catalog/use-catalog-resource';
import { formatDate, formatTimeZoneName } from '../../../src/i18n/format';
import { useLanguage } from '../../../src/preferences/language';
import { Band } from '../../../src/ui/band';
import { Button } from '../../../src/ui/button';
import { Icon } from '../../../src/ui/icon';
import { PageHeader, useIsWide } from '../../../src/ui/page-header';
import { EmptyState, ErrorState, LoadingSkeleton } from '../../../src/ui/states';
import { Text } from '../../../src/ui/text';

const TIMES: TimeOfDay[] = ['morning', 'afternoon', 'evening'];
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

type Params = {
  week?: string;
  day?: string;
  teacher?: string;
  level?: string;
  time?: string;
  past?: string;
  book?: string;
  booking?: string;
};

export default function ScheduleScreen() {
  const { t } = useTranslation();
  const language = useLanguage();
  const wide = useIsWide();
  const { timeZone } = usePublicStudio();
  const params = useLocalSearchParams<Params>();
  const today = studioLocalDate(new Date(), timeZone);
  const thisWeek = studioPeriod('week', new Date(), timeZone).fromDate;
  const monday =
    params.week && ISO_DATE.test(params.week)
      ? studioPeriod('week', startOfStudioDay(params.week, timeZone), timeZone).fromDate
      : thisWeek;
  const urlDay = resolveDay(params.day, monday, today);
  // Set by previous/next week only: the week to land on a day with classes, and the week data
  // shown before it loaded (the resource still holds it for one render after the week changes).
  const [landing, setLanding] = useState<{ monday: string; stale: unknown } | null>(null);
  const time = TIMES.includes(params.time as TimeOfDay) ? (params.time as TimeOfDay) : undefined;
  const teacher = params.teacher || undefined;
  const level = params.level || undefined;

  const loadClasses = useCallback(
    (client: PublicCatalogClient, signal: AbortSignal) =>
      loadWeek(
        client,
        startOfStudioDay(monday, timeZone).toISOString(),
        startOfStudioDay(shiftDate(monday, 7), timeZone).toISOString(),
        signal,
      ),
    [monday, timeZone],
  );
  const week = useCatalogResource(loadClasses, [loadClasses]);
  usePublicPageLoading(week.status === 'loading');
  const restoreFocus = useRestoreFocus(week.status === 'success');
  const loadOptions = useCallback(async (client: PublicCatalogClient, signal: AbortSignal) => {
    const [levels, teachers] = await Promise.all([
      client.listClassLevels(signal),
      client.listTeacherProfiles(signal).catch(() => ({ items: [] })),
    ]);
    return { levels: levels.items, teachers: teachers.items };
  }, []);
  const options = useCatalogResource(loadOptions, []);

  const teacherOptions = useMemo(() => {
    const names = new Map<string, string>();
    if (options.status === 'success')
      for (const p of options.data.teachers) names.set(p.teacherId, p.displayName);
    if (week.status === 'success') for (const c of week.data) names.set(c.teacherId, c.teacherName);
    return [...names].sort((a, b) => a[1].localeCompare(b[1]));
  }, [options, week]);
  const photos = useMemo(() => {
    const byTeacher = new Map<string, Media | null>();
    if (options.status === 'success')
      for (const p of options.data.teachers) byTeacher.set(p.teacherId, p.photo);
    return byTeacher;
  }, [options]);
  const levelOptions = options.status === 'success' ? options.data.levels : [];

  const visible = useMemo(() => {
    if (week.status !== 'success') return [];
    return week.data.filter(
      (item) =>
        (!teacher || item.teacherId === teacher) &&
        (!level || item.level?.id === level) &&
        (!time || timeOfDay(item, timeZone) === time),
    );
  }, [week, teacher, level, time, timeZone]);

  const days = Array.from({ length: 7 }, (_, index) => shiftDate(monday, index));
  const classCounts = new Map<string, number>();
  const upcomingDays = new Set<string>();
  const startNow = Date.now();
  for (const item of visible) {
    const itemDay = studioLocalDate(new Date(item.startsAt), timeZone);
    classCounts.set(itemDay, (classCounts.get(itemDay) ?? 0) + 1);
    if (new Date(item.startsAt).getTime() > startNow) upcomingDays.add(itemDay);
  }
  const daysWithClasses = new Set(classCounts.keys());
  // T149: with no `day` in the URL, open on today when it has upcoming classes, else on the
  // next day of the week with classes (else today and the empty-week state).
  const opened =
    !params.day && landing === null && week.status === 'success'
      ? landingDay(urlDay, days, upcomingDays)
      : undefined;
  // T141: after a week change, once the new week has loaded, an empty weekday gives way to the
  // next day with classes (else the earliest). Used at once so the empty day never shows.
  const landed =
    landing !== null &&
    landing.monday === monday &&
    week.status === 'success' &&
    week.data !== landing.stale
      ? landingDay(urlDay, days, daysWithClasses)
      : undefined;
  const day = landed ?? opened ?? urlDay;
  useEffect(() => {
    if (opened !== undefined && opened !== urlDay) router.setParams({ day: opened });
  }, [opened, urlDay]);
  useEffect(() => {
    if (landed === undefined) return;
    if (landed !== urlDay) router.setParams({ day: landed });
    setLanding(null);
  }, [landed, urlDay]);
  const dayAll = classesOnDay(visible, day, timeZone);
  const nowMs = Date.now();
  const pastClasses = dayAll.filter((item) => new Date(item.startsAt).getTime() <= nowMs);
  const dayClasses = dayAll.filter((item) => new Date(item.startsAt).getTime() > nowMs);
  // Only today has a toggle; an earlier day shows its (all past) classes directly.
  const canTogglePast = day === today && pastClasses.length > 0;
  const showPast = canTogglePast ? params.past === '1' : pastClasses.length > 0;

  const setParam = (key: keyof Params, value: string | undefined) =>
    router.setParams({ [key]: value ?? '' });
  const clear = () => router.setParams({ teacher: undefined, level: undefined, time: undefined });
  const active = Boolean(teacher || level || time);
  const goToWeek = (direction: 7 | -7) => {
    const nextMonday = shiftWeekKeepingWeekday(monday, direction);
    setLanding({ monday: nextMonday, stale: week.status === 'success' ? week.data : undefined });
    router.setParams({ week: nextMonday, day: shiftWeekKeepingWeekday(day, direction) });
  };
  const nextDayWithClasses = days.find(
    (candidate) => candidate > day && daysWithClasses.has(candidate),
  );
  const emptyAction = active
    ? { label: t('schedule.clear'), run: clear }
    : nextDayWithClasses
      ? { label: t('schedule.nextDay'), run: () => setParam('day', nextDayWithClasses) }
      : { label: t('schedule.nextWeek'), run: () => goToWeek(7) };
  const session = useSession();
  // The schedule address without the pop-up parameters, plus `book` (and `booking`) when given.
  const scheduleUrl = (book: string, booking?: string) => {
    const view: Record<string, string | undefined> = {
      week: params.week,
      day: params.day,
      teacher: params.teacher,
      level: params.level,
      time: params.time,
      past: params.past,
    };
    for (const key of Object.keys(view)) if (!view[key]) delete view[key];
    return returnToFor('/schedule', { ...view, book, ...(booking ? { booking } : {}) });
  };
  const bookClass = (item: ClassSession) => {
    if (session.status === 'signed-in') {
      router.setParams({ book: item.id, booking: '' });
    } else {
      router.push({
        pathname: '/sign-in',
        params: { returnTo: safeReturnTo(scheduleUrl(item.id), '/schedule') },
      });
    }
  };
  const closeBooking = ({ booked }: { booked: boolean }) => {
    const rowId = `class-row-book-${params.book}`;
    router.setParams({ book: '', booking: '' });
    if (booked) week.reload();
    // Return focus to the row's booking action (FR-036), after the reload when there is one.
    restoreFocus(rowId, booked);
  };
  const zoneName = formatTimeZoneName(new Date(), language, timeZone);
  // Phone (SC-001): icon-only week buttons in the title row; the week itself is shown by the day
  // strip and the status line, so the "Week of" label is left out.
  const weekNavCompact = (
    <>
      <Button
        variant="outline"
        size="icon"
        className="size-11 sm:size-11"
        onPress={() => goToWeek(-7)}
        testID="schedule-week-prev"
        accessibilityLabel={t('schedule.previousWeek')}
      >
        <Icon as={ChevronLeft} className="size-5" />
      </Button>
      <Button
        variant="outline"
        size="icon"
        className="size-11 sm:size-11"
        onPress={() => goToWeek(7)}
        testID="schedule-week-next"
        accessibilityLabel={t('schedule.nextWeek')}
      >
        <Icon as={ChevronRight} className="size-5" />
      </Button>
      {monday !== thisWeek ? (
        <Button
          variant="outline"
          size="icon"
          className="size-11 sm:size-11"
          testID="schedule-week-current"
          accessibilityLabel={t('schedule.thisWeek')}
          onPress={() => router.setParams({ week: '', day: '' })}
        >
          <Icon as={CalendarDays} className="size-5" />
        </Button>
      ) : null}
    </>
  );

  return (
    <>
      <PageHead title={t('schedule.title')} description={t('schedule.description')} />
      {/* Phone (SC-001): tight vertical spacing so the first class row ends and the second starts
          inside 375x667, with the Filters row (T089) in the controls band. */}
      <Band tone="header" testID="schedule-band-header" className="pt-4 pb-4 md:pt-8 md:pb-6">
        <PageHeader
          variant="public"
          title={t('schedule.title')}
          description={t('schedule.timeZone', { zone: zoneName })}
          inlineActions
          actions={wide ? undefined : weekNavCompact}
        />
      </Band>

      <Band
        tone="section"
        testID="schedule-band-controls"
        className="py-3 md:py-8"
        innerClassName="gap-2 md:gap-6"
      >
        {wide ? (
          <View className="flex-row flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onPress={() => goToWeek(-7)}
              testID="schedule-week-prev"
              accessibilityLabel={t('schedule.previousWeek')}
            >
              <Icon as={ChevronLeft} className="size-4" />
              <Text>{t('schedule.previousWeek')}</Text>
            </Button>
            <Text numeric className="font-sans-semibold px-2" aria-live="polite">
              {t('schedule.weekOf', {
                date: formatDate(startOfStudioDay(monday, timeZone), language, timeZone),
              })}
            </Text>
            <Button
              variant="outline"
              size="sm"
              onPress={() => goToWeek(7)}
              testID="schedule-week-next"
              accessibilityLabel={t('schedule.nextWeek')}
            >
              <Text>{t('schedule.nextWeek')}</Text>
              <Icon as={ChevronRight} className="size-4" />
            </Button>
            {monday !== thisWeek ? (
              <Button
                variant="link"
                size="sm"
                testID="schedule-week-current"
                onPress={() => router.setParams({ week: '', day: '' })}
              >
                <Text>{t('schedule.thisWeek')}</Text>
              </Button>
            ) : null}
          </View>
        ) : null}

        <ScheduleFilters levels={levelOptions} teachers={teacherOptions} />

        <DayStrip
          days={days}
          selected={day}
          today={today}
          classCounts={classCounts}
          language={language}
          timeZone={timeZone}
          onSelect={(selected) => setParam('day', selected)}
        />
      </Band>

      <Band
        tone="surface"
        testID="schedule-band-list"
        className="pt-3 pb-6 md:py-8"
        innerClassName="gap-4 md:gap-6"
      >
        <Text variant="h2" className="sr-only border-b-0 pb-0" testID="schedule-list-heading">
          {t('schedule.listHeading')}
        </Text>
        {week.status === 'success' ? (
          <Text numeric className="text-muted" aria-live="polite" testID="schedule-day-status">
            {t('schedule.strip.status', {
              count: dayClasses.length,
              date: formatDate(startOfStudioDay(day, timeZone), language, timeZone),
            })}
          </Text>
        ) : null}

        {week.status === 'loading' ? (
          <LoadingSkeleton rows={4} rowHeight={72} shape="row" />
        ) : week.status === 'error' ? (
          <ErrorState error={week.error} onRetry={week.reload} />
        ) : null}
        {week.status === 'success' && canTogglePast ? (
          <Button
            variant="outline"
            size="sm"
            className="self-start"
            testID="schedule-past-toggle"
            aria-expanded={showPast}
            onPress={() => setParam('past', showPast ? undefined : '1')}
          >
            <Text>
              {showPast
                ? t('schedule.past.hide')
                : t('schedule.past.show', { count: pastClasses.length })}
            </Text>
          </Button>
        ) : null}
        {week.status === 'loading' || week.status === 'error' ? null : dayClasses.length === 0 &&
          !showPast ? (
          <EmptyState
            titleVariant="h3"
            title={
              active
                ? t('schedule.noMatch')
                : visible.length === 0
                  ? t('schedule.emptyWeek')
                  : pastClasses.length > 0
                    ? t('schedule.past.none')
                    : t('schedule.emptyDay')
            }
            actionLabel={emptyAction.label}
            onAction={emptyAction.run}
          />
        ) : (
          <View className="gap-3">
            {(showPast ? pastClasses : []).map((item) => (
              <ClassRow key={item.id} item={item} photos={photos} onBook={bookClass} past />
            ))}
            {dayClasses.map((item) => (
              <ClassRow key={item.id} item={item} photos={photos} onBook={bookClass} />
            ))}
            {dayClasses.length === 0 ? (
              <Text className="text-muted" testID="schedule-past-none">
                {t('schedule.past.none')}
              </Text>
            ) : null}
          </View>
        )}
        {params.book && session.status === 'signed-in' ? (
          <BookingDialog
            key={params.book}
            classId={params.book}
            bookingId={params.booking || undefined}
            returnPath={(bookingId) => scheduleUrl(params.book!, bookingId)}
            onClose={closeBooking}
          />
        ) : null}
      </Band>
    </>
  );
}
