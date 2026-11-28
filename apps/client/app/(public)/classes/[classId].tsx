/**
 * Class detail (FR-014, US2): everything a visitor needs to decide (level, duration, date and
 * time in the studio zone, location, teacher, price, pass eligibility, places left, the
 * cancellation policy) and exactly one primary action from `primaryActionFor`. Live changes
 * refetch the class and show the "updated" notice. A cancelled or unknown class explains
 * itself and links back to the schedule.
 */
import { router, useLocalSearchParams } from 'expo-router';
import CalendarClock from 'lucide-react-native/icons/calendar-clock';
import MapPin from 'lucide-react-native/icons/map-pin';
import Ticket from 'lucide-react-native/icons/ticket';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import {
  ApiError,
  mediaUrl,
  type ClassSession,
  type PublicCatalogClient,
  type TeacherProfile,
} from '@iris/api-client';

import { apiBaseUrl } from '../../../src/config/api-base-url';
import { useSession } from '../../../src/features/auth/current-user';
import { studentClient } from '../../../src/features/bookings/api';
import { useLiveUpdates } from '../../../src/features/notifications/use-live-updates';
import { durationMinutes, formatDuration } from '../../../src/features/public-catalog/class-card';
import { rowToneOf } from '../../../src/features/public-catalog/class-row-model';
import { htmlParagraphs } from '../../../src/features/public-catalog/rich-text';
import { PageHead } from '../../../src/features/public-catalog/page-head';
import {
  primaryActionFor,
  type BookingForAction,
  type PrimaryAction,
  type WaitlistForAction,
} from '../../../src/features/public-catalog/primary-action';
import { usePublicStudio } from '../../../src/features/public-catalog/studio-context';
import { usePublicPageLoading } from '../../../src/features/public-catalog/page-loading';
import { useCatalogResource } from '../../../src/features/public-catalog/use-catalog-resource';
import { formatDateTime, formatMoney, formatTimeZoneName } from '../../../src/i18n/format';
import { LocalizedText, useLocalized } from '../../../src/i18n/localized-text';
import { useLanguage } from '../../../src/preferences/language';
import { availabilityOf, ScheduleAvailabilityBadge } from '../../../src/ui/availability-badge';
import { Band } from '../../../src/ui/band';
import { Button } from '../../../src/ui/button';
import { Icon } from '../../../src/ui/icon';
import { InitialsAvatar } from '../../../src/ui/initials-avatar';
import { PageHeader } from '../../../src/ui/page-header';
import { Photo, photoSources } from '../../../src/ui/photo';
import { EmptyState, ErrorState, LoadingSkeleton, UpdatedNotice } from '../../../src/ui/states';
import { Text } from '../../../src/ui/text';

type Mine = { booking: BookingForAction; bookingId?: string; waitlist: WaitlistForAction };

export default function ClassDetailScreen() {
  const { t } = useTranslation();
  const { classId } = useLocalSearchParams<{ classId: string }>();
  const load = useCallback(
    async (client: PublicCatalogClient, signal: AbortSignal) => {
      const [item, teachers] = await Promise.all([
        client.getClass(classId, signal),
        client.listTeacherProfiles(signal).catch(() => ({ items: [] })),
      ]);
      return { item, teacher: teachers.items.find((p) => p.teacherId === item.teacherId) ?? null };
    },
    [classId],
  );
  const resource = useCatalogResource(load, [load]);
  usePublicPageLoading(resource.status === 'loading');
  const [updated, setUpdated] = useState(false);
  const loaded = useRef(false);
  if (resource.status === 'success') loaded.current = true;

  useLiveUpdates(
    (event) => {
      if (event && event.aggregateId === classId && loaded.current) {
        setUpdated(true);
        resource.reload();
      }
    },
    { authenticated: false },
  );

  if (resource.status === 'loading') {
    return (
      <Band tone="surface">
        <LoadingSkeleton rows={1} rowHeight={360} shape="card" />
      </Band>
    );
  }
  if (resource.status === 'error') {
    if (resource.error instanceof ApiError && resource.error.status === 404) {
      return (
        <>
          <PageHead title={t('class.unavailableTitle')} />
          <Band tone="header" className="pt-8 pb-6 md:pt-8 md:pb-6">
            <PageHeader variant="public" title={t('class.unavailableTitle')} />
          </Band>
          <Band tone="section">
            <EmptyState
              title={t('class.unavailableTitle')}
              description={t('class.unavailableBody')}
              actionLabel={t('class.seeSchedule')}
              onAction={() => router.replace('/schedule')}
            />
          </Band>
        </>
      );
    }
    return (
      <>
        <Band tone="header" className="pt-8 pb-6 md:pt-8 md:pb-6">
          <PageHeader variant="public" title={t('rework.public.classErrorTitle')} />
        </Band>
        <Band tone="section">
          <ErrorState error={resource.error} onRetry={resource.reload} />
        </Band>
      </>
    );
  }
  return (
    <ClassDetail item={resource.data.item} teacher={resource.data.teacher} updated={updated} />
  );
}

function ClassDetail({
  item,
  teacher,
  updated,
}: {
  item: ClassSession;
  teacher: TeacherProfile | null;
  updated: boolean;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const { timeZone: studioZone, currency } = usePublicStudio();
  const timeZone = item.timezone ?? studioZone;
  const title = useLocalized(item.title);
  const level = useLocalized(item.level?.name ?? { fr: '', en: null });
  const description = useLocalized(item.description ?? { fr: '', en: null });
  const excerpt = htmlParagraphs(description.text).join(' ').slice(0, 160).trim();
  const mine = useMine(item.id);
  const session = useSession();
  const started = Date.parse(item.startsAt) <= Date.now();
  const action = primaryActionFor({
    classStatus:
      item.status === 'cancelled'
        ? 'cancelled'
        : started || item.status !== 'scheduled'
          ? 'started'
          : 'scheduled',
    availability: availabilityOf({ remaining: item.availableCount, capacity: item.capacity }) as
      | 'available'
      | 'almost_full'
      | 'full',
    signedIn: session.status === 'signed-in',
    booking: mine.booking,
    waitlistEntry: mine.waitlist,
    teaches: session.status === 'signed-in' && session.user.id === item.teacherId,
  });
  const baseUrl = apiBaseUrl();
  const photo = teacher?.photo ?? null;
  const price = item.priceMinor ?? 0;

  return (
    <>
      <PageHead title={title.text} description={excerpt || t('class.description')} />
      <Band tone="header" className="pt-8 pb-6 md:pt-8 md:pb-6" innerClassName="gap-4">
        {updated ? <UpdatedNotice /> : null}
        <PageHeader
          variant="public"
          title={title.text}
          titleLang={title.lang}
          description={item.level ? level.text : undefined}
          descriptionLang={item.level ? level.lang : undefined}
          focusableTitle
          actions={
            <ScheduleAvailabilityBadge
              tone={rowToneOf({
                available: item.availableCount,
                capacity: item.capacity,
                cancelled: item.status === 'cancelled',
              })}
              count={item.availableCount}
            />
          }
        />
      </Band>

      <Band tone="surface">
        <View className="gap-6 lg:flex-row">
          <View className="gap-6 lg:flex-[2]">
            {item.description?.fr ? (
              <LocalizedText value={item.description} className="text-lg leading-7" />
            ) : null}
            <View className="bg-card-highlight border-divider gap-3 rounded-card border p-4 md:p-5">
              <Fact icon={CalendarClock}>
                {formatDateTime(item.startsAt, language, timeZone)} ·{' '}
                {formatDuration(durationMinutes(item), language)}
                {'\n'}
                <Text variant="muted">{formatTimeZoneName(item.startsAt, language, timeZone)}</Text>
              </Fact>
              {item.location ? <Fact icon={MapPin}>{item.location}</Fact> : null}
              <Fact icon={Ticket}>
                {price > 0 ? formatMoney(price, currency, language) : t('class.free')}
                {item.passEligible && price > 0 ? ` · ${t('class.passEligible')}` : ''}
              </Fact>
              <Text numeric variant="muted">
                {t('class.placesLeft', { count: item.availableCount, capacity: item.capacity })}
              </Text>
            </View>
            <View className="gap-2">
              <Text variant="h4">{t('class.policyTitle')}</Text>
              <Text className="text-muted">{t('class.policyBody')}</Text>
            </View>
          </View>

          <View className="gap-4 lg:flex-1">
            <ActionPanel action={action} item={item} mine={mine} />
            <View className="bg-card-highlight border-divider gap-3 rounded-card border p-4 md:p-5">
              <View className="flex-row items-center gap-3">
                {photo && baseUrl ? (
                  <Photo
                    sources={photoSources((width) => mediaUrl(baseUrl, photo.id, width))}
                    alt={item.teacherName}
                    aspectRatio={1}
                    className="size-16"
                  />
                ) : (
                  <InitialsAvatar name={item.teacherName} size="md" />
                )}
                <View className="flex-1">
                  <Text variant="muted">{t('class.withTeacher')}</Text>
                  <Text className="font-display text-xl">{item.teacherName}</Text>
                </View>
              </View>
              {teacher?.bio.fr ? (
                <LocalizedText value={teacher.bio} className="text-muted" />
              ) : null}
            </View>
          </View>
        </View>
      </Band>
    </>
  );
}

function Fact({ icon, children }: { icon: typeof Ticket; children: React.ReactNode }) {
  return (
    <View className="flex-row items-start gap-3">
      <Icon as={icon} className="text-primary mt-1 size-5" />
      <Text className="flex-1">{children}</Text>
    </View>
  );
}

/** The signed-in student's booking or waitlist entry for this class, if any. */
function useMine(classId: string): Mine {
  const session = useSession();
  const [mine, setMine] = useState<Mine>({ booking: 'none', waitlist: 'none' });
  useEffect(() => {
    if (session.status !== 'signed-in' || !session.user.roles.includes('student')) return;
    const controller = new AbortController();
    const client = studentClient();
    void Promise.all([
      client.listBookings(controller.signal),
      client.listWaitlist(controller.signal),
    ])
      .then(([bookings, waitlist]) => {
        if (controller.signal.aborted) return;
        const booking = bookings.items.find(
          (b) =>
            b.classId === classId && (b.status === 'confirmed' || b.status === 'pending_payment'),
        );
        const entry = waitlist.items.find(
          (w) => w.classId === classId && (w.status === 'waiting' || w.status === 'offered'),
        );
        setMine({
          booking: booking ? (booking.status === 'confirmed' ? 'confirmed' : 'pending') : 'none',
          bookingId: booking?.id,
          waitlist: entry ? (entry.status === 'offered' ? 'offered' : 'waiting') : 'none',
        });
      })
      .catch((error: unknown) => console.warn('[iris] own bookings unavailable', error));
    return () => controller.abort();
  }, [classId, session]);
  return mine;
}

function ActionPanel({
  action,
  item,
  mine,
}: {
  action: PrimaryAction;
  item: ClassSession;
  mine: Mine;
}) {
  const { t } = useTranslation();
  const go = () => {
    switch (action) {
      case 'sign_in':
        router.push({ pathname: '/sign-in', params: { returnTo: `/classes/${item.id}` } });
        return;
      case 'book':
      case 'join_waitlist':
        router.push({ pathname: '/book/[classId]', params: { classId: item.id } });
        return;
      case 'booked':
        if (mine.bookingId)
          router.push({ pathname: '/bookings/[bookingId]', params: { bookingId: mine.bookingId } });
        return;
      default:
    }
  };
  return (
    <View className="bg-card border-primary gap-3 rounded-card border-2 p-4 md:p-5">
      {action === 'teaching' ? (
        <Text variant="muted" testID="class-teaching">
          {t('class.action.teaching')}
        </Text>
      ) : (
        <Button size="lg" disabled={action === 'not_available'} onPress={go}>
          <Text>{t(`class.action.${action}`)}</Text>
        </Button>
      )}
      {action === 'booked' && mine.booking === 'pending' ? (
        <Text variant="muted">{t('class.pendingNote')}</Text>
      ) : null}
      {mine.waitlist === 'waiting' ? <Text variant="muted">{t('class.waitingNote')}</Text> : null}
      {mine.waitlist === 'offered' ? (
        <Text className="text-accent font-sans-semibold">{t('class.offeredNote')}</Text>
      ) : null}
      {action === 'join_waitlist' ? <Text variant="muted">{t('class.waitlistNote')}</Text> : null}
    </View>
  );
}
