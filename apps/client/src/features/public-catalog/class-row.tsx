/**
 * One class on the schedule (feature 010, FR-008 to FR-012, T138): the start time and duration,
 * the title and a two-line description, a muted level line, and the booking action.
 * From 768 px the row has four columns: time (start time, duration on the same baseline,
 * location below), details (title, description, level line), the teacher (40 px round picture or
 * initials, a small "Teacher" label above the name) and the booking column (availability badge and
 * the Book button with a chevron). Below 768 px the row is compact (SC-001): time, details and the
 * booking action share one line, the description keeps one line, and the muted line carries the
 * teacher's small picture or initials, then teacher and level separated by "·".
 * The time, details and teacher columns are one link to the class page; the booking column stays
 * outside it. The title is underlined on hover and keyboard focus.
 * The availability is a badge above the booking action, the same as on the class page (FR-009).
 * The booking action opens the booking pop-up through `onBook` (US3, FR-029); the host decides
 * what that means (the dialog, or sign-in first).
 * A `past` row (the class has started, T123) is muted and has no availability or booking action;
 * the link to the class page stays.
 * A `booked` row (the student's own booking, T137) shows a "Booked" marker in place of the
 * booking action.
 */
import { Link } from 'expo-router';
import CalendarX from 'lucide-react-native/icons/calendar-x';
import ChevronRight from 'lucide-react-native/icons/chevron-right';
import MapPin from 'lucide-react-native/icons/map-pin';
import { useTranslation } from 'react-i18next';
import { Platform, Pressable, View, useWindowDimensions } from 'react-native';
import { mediaUrl, studioLocalDate, type ClassSession, type Media } from '@iris/api-client';

import { apiBaseUrl } from '../../config/api-base-url';
import { formatDate, formatDuration, formatTime } from '../../i18n/format';
import { useLocalized } from '../../i18n/localized-text';
import { useLanguage } from '../../preferences/language';
import { ScheduleAvailabilityBadge } from '../../ui/availability-badge';
import { Icon } from '../../ui/icon';
import { LinkPressable } from '../../ui/link-pressable';
import { focusRing } from '../../ui/link-focus';
import { Pill } from '../../ui/pill';
import { initialsOf } from '../../ui/initials-avatar';
import { useIsWide } from '../../ui/page-header';
import { Photo, photoSources } from '../../ui/photo';
import { StatusBadge } from '../../ui/status-badge';
import { Text } from '../../ui/text';
import { cn } from '../../ui/utils';
import { classRowModel } from './class-row-model';
import { useDayMarker } from './day-marker';
import { useSession } from '../auth/current-user';
import { usePublicStudio } from './studio-context';

// Web only: the title is underlined while the link is hovered or keyboard-focused.
const TITLE_UNDERLINE = Platform.select({
  web: 'group-hover:underline group-focus-visible:underline',
});
// Web only: the card border darkens on hover.
const CARD_HOVER = Platform.select({ web: 'hover:border-muted' });
// Below Tailwind's `sm` the compact row stacks (T158).
const STACK_BELOW = 640;
const TARGET = { minWidth: 44, minHeight: 44 };

export function ClassRow({
  item,
  photos,
  onBook,
  past = false,
  booked = false,
  className,
}: {
  item: ClassSession;
  /** `teacherId -> public photo`, built from the teacher profiles; a missing entry shows initials. */
  photos: ReadonlyMap<string, Media | null>;
  /** The booking action was pressed for this class. */
  onBook: (item: ClassSession) => void;
  /** The class has started: muted, no booking action. */
  past?: boolean;
  /** The signed-in student has booked this class: a marker replaces the booking action. */
  booked?: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  const compact = !useIsWide();
  const { width } = useWindowDimensions(); // unconditional: hooks must not depend on `compact`
  const stacked = compact && width < STACK_BELOW;
  const language = useLanguage();
  const { timeZone: studioZone } = usePublicStudio();
  const timeZone = item.timezone ?? studioZone;
  const session = useSession();
  const teaches = session.status === 'signed-in' && session.user.id === item.teacherId;
  const model = classRowModel(item, photos);
  const title = useLocalized(item.title);
  const description = useLocalized(item.description ?? { fr: '', en: null });
  const level = useLocalized(model.level ?? { fr: '', en: null });
  const baseUrl = apiBaseUrl();
  const location = item.location?.trim() ?? '';
  const time = formatTime(item.startsAt, language, timeZone);
  // The date in the names ("today", "tomorrow", else "Thursday 6 November"), so the rows of a
  // list are told apart by a screen reader (T165).
  const marker = useDayMarker();
  const day =
    marker(studioLocalDate(new Date(item.startsAt), timeZone))?.toLowerCase() ??
    formatDate(item.startsAt, language, timeZone);

  const parts: { key: string; text: string; lang?: string }[] = [];
  const hasTeacher = model.teacherName.trim() !== '';
  if (compact && hasTeacher) parts.push({ key: 'teacher', text: model.teacherName });
  if (level.text.trim() !== '') parts.push({ key: 'level', text: level.text, lang: level.lang });

  const full = model.tone === 'full';
  const label = t(full ? 'schedule.row.waitlist' : 'schedule.row.book', {
    title: title.text,
    day,
    time,
  });

  // Decorative picture next to the teacher's name (the name is the accessible text): 24 px in the
  // compact meta line, 40 px in the wide teacher column.
  const avatar = (size: 'size-6' | 'size-10') =>
    model.photo && baseUrl ? (
      <Photo
        sources={photoSources((width) => mediaUrl(baseUrl, model.photo!.id, width))}
        alt=""
        aspectRatio={1}
        className={cn(size, 'rounded-full')}
      />
    ) : (
      <View
        className={cn(
          'bg-card border-divider items-center justify-center rounded-full border',
          size,
        )}
      >
        <Text
          className={cn('font-display text-primary', size === 'size-6' ? 'text-xs' : 'text-sm')}
        >
          {initialsOf(model.teacherName)}
        </Text>
      </View>
    );

  const descNode =
    description.text.trim() !== '' ? (
      <Text
        numberOfLines={compact && !stacked ? 1 : 2}
        testID={`class-row-description-${item.id}`}
        className={compact ? 'text-sm' : undefined}
        {...({ lang: description.lang } as object)}
      >
        {description.text}
      </Text>
    ) : null;

  const metaNode =
    compact || parts.length > 0 ? (
      <View testID={`class-row-meta-${item.id}`} className="flex-row flex-wrap items-center">
        {compact ? (
          <View
            testID={`class-row-avatar-${item.id}`}
            className="mr-1.5"
            aria-hidden
            accessibilityElementsHidden
            importantForAccessibility="no"
          >
            {avatar('size-6')}
          </View>
        ) : null}
        {parts.map((part, index) => (
          <Text key={part.key} className="text-muted text-sm" {...({ lang: part.lang } as object)}>
            {index > 0 ? ' · ' : ''}
            {part.text}
          </Text>
        ))}
      </View>
    ) : null;

  return (
    <View
      role="article"
      testID={`class-row-${item.id}`}
      className={cn(
        'bg-card border-divider border',
        stacked
          ? 'rounded-card flex-col gap-2 p-3'
          : compact
            ? 'rounded-card flex-row items-center gap-3 p-3'
            : cn('flex-row items-center gap-6 rounded-card p-4', CARD_HOVER),
        past ? 'opacity-60' : undefined,
        className,
      )}
    >
      <Link href={{ pathname: '/classes/[classId]', params: { classId: item.id } }} asChild>
        <LinkPressable
          role="link"
          accessibilityLabel={`${title.text}, ${day}, ${time}`}
          testID={`class-row-link-${item.id}`}
          className={cn(
            stacked ? 'flex-col gap-2' : 'flex-1 flex-row items-center',
            !stacked && (compact ? 'gap-3' : 'gap-6'),
            Platform.select({ web: 'group' }),
          )}
        >
          <View
            className={
              stacked
                ? 'flex-row flex-wrap items-baseline gap-x-3'
                : compact
                  ? 'items-center gap-1'
                  : 'w-40 items-start gap-2'
            }
          >
            <View
              className={
                stacked ? 'flex-row items-baseline gap-2' : compact ? 'items-center' : 'gap-1'
              }
            >
              <View className={compact ? undefined : 'flex-row items-baseline gap-2'}>
                <Text
                  numeric
                  testID={`class-row-time-${item.id}`}
                  className={cn('font-sans-semibold', compact ? 'text-lg' : 'text-2xl')}
                >
                  {time}
                </Text>
                <Text numeric className="text-muted text-sm">
                  {formatDuration(model.durationMinutes, language)}
                </Text>
              </View>
              {location !== '' ? (
                <View
                  className={cn(
                    'flex-row items-start gap-1',
                    compact ? 'max-w-24 justify-center' : '',
                  )}
                >
                  <Icon as={MapPin} aria-hidden className="text-muted mt-0.5 size-3" />
                  <Text
                    numberOfLines={2}
                    testID={`class-row-location-${item.id}`}
                    className="text-muted shrink text-sm"
                  >
                    {location}
                  </Text>
                </View>
              ) : null}
            </View>
          </View>
          <View className={cn('gap-1', stacked ? undefined : 'flex-1')}>
            <View className="flex-row flex-wrap items-center gap-2">
              <Text
                variant="h3"
                className={cn('font-display', 'text-xl', TITLE_UNDERLINE)}
                {...({ lang: title.lang } as object)}
              >
                {title.text}
              </Text>
              {model.tone === 'cancelled' ? (
                <StatusBadge tone="danger" icon={CalendarX} label={t('availability.cancelled')} />
              ) : null}
            </View>
            {stacked ? metaNode : descNode}
            {stacked ? descNode : metaNode}
          </View>
          {!compact && hasTeacher ? (
            <View
              testID={`class-row-teacher-${item.id}`}
              className="w-40 flex-row items-center gap-3"
            >
              <View
                aria-hidden
                accessibilityElementsHidden
                importantForAccessibility="no"
                testID={`class-row-avatar-${item.id}`}
              >
                {avatar('size-10')}
              </View>
              <View className="shrink">
                <Text className="text-muted text-xs">{t('class.row.teacher')}</Text>
                <Text className="font-sans-semibold" numberOfLines={2}>
                  {model.teacherName}
                </Text>
              </View>
            </View>
          ) : null}
        </LinkPressable>
      </Link>
      {past ? null : (
        <View
          className={stacked ? 'flex-row items-center justify-between gap-2' : 'items-end gap-1'}
        >
          {model.tone === 'cancelled' ? null : (
            <ScheduleAvailabilityBadge
              tone={model.tone}
              count={model.available}
              testID={`class-row-availability-${item.id}`}
            />
          )}
          {model.tone === 'cancelled' ? null : booked ? (
            <Pill testID={`class-row-booked-${item.id}`}>{t('class.action.booked')}</Pill>
          ) : teaches ? (
            <Text
              variant="muted"
              testID={`class-row-teaching-${item.id}`}
              className="text-right text-sm"
            >
              {t('class.action.teaching')}
            </Text>
          ) : (
            <Pressable
              role="button"
              accessibilityLabel={label}
              testID={`class-row-book-${item.id}`}
              onPress={() => onBook(item)}
              style={TARGET}
              className={cn(
                'bg-primary items-center justify-center rounded-md',
                compact ? 'px-3' : 'px-4',
                focusRing(),
              )}
            >
              <View className="flex-row items-center gap-1">
                <Text className="text-on-primary font-sans-semibold">
                  {t(full ? 'class.action.join_waitlist' : 'class.action.book')}
                </Text>
                {compact ? null : (
                  <Icon as={ChevronRight} aria-hidden className="text-on-primary size-4" />
                )}
              </View>
            </Pressable>
          )}
        </View>
      )}
    </View>
  );
}
