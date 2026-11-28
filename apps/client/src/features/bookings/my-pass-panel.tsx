/**
 * "My pass" (feature 010 US6, FR-018..FR-020): a header button that opens the signed-in
 * student's active passes, the credits left, and the next three bookings, each linking to its
 * booking page (cancelling stays there and on "My bookings"; FR-019 was withdrawn). A popover from 768 px; below, the button is icon-only (feature 015, 44 px, credits pill kept) and asks `MyPassHost` (outside the header menu) to open
 * the panel as a bottom-sheet dialog.
 * Only the student's own data is read, through the existing student endpoints (FR-028).
 */
import { Link, router, type Href } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import type { Booking, ClassSession, StudentClient, StudentPass } from '@iris/api-client';

import { Button } from '../../ui/button';
import { Icon } from '../../ui/icon';
import { LinkPressable } from '../../ui/link-pressable';
import { NAV_ICONS } from '../../ui/nav-icons';
import { Pill } from '../../ui/pill';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '../../ui/dialog';
import { useIsWide } from '../../ui/page-header';
import { Popover, PopoverContent, PopoverTrigger } from '../../ui/popover';
import { ErrorState, LoadingSkeleton } from '../../ui/states';
import { Text } from '../../ui/text';
import { formatDate, formatDateTime } from '../../i18n/format';
import { useLocalized, type LocalizedValue } from '../../i18n/localized-text';
import { useLanguage } from '../../preferences/language';
import { useSession } from '../auth/current-user';
import { hasStudentRole } from '../auth/personal-menu';
import { useLiveUpdates } from '../notifications/use-live-updates';
import { usePublicStudio } from '../public-catalog/studio-context';
import { classesById } from './class-lookup';
import { refreshMyPassCount, setMyPassCount, useMyPassCount } from './my-pass-count';
import { clearMyPassRequest, requestMyPass, useMyPassRequested } from './my-pass-request';
import { useStudentResource } from './use-bookings';

const DAY_MS = 24 * 60 * 60 * 1000;
const EXPIRES_SOON_MS = 7 * DAY_MS;
const MAX_UPCOMING = 3;

export type MyPassSummary = {
  passes: { id: string; remainingSessions: number; expiresAt: string; expiresSoon: boolean }[];
  totalRemaining: number;
  upcoming: {
    bookingId: string;
    classId: string;
    title: LocalizedValue;
    startsAt: string;
    timezone: string | null;
  }[];
};

/**
 * Builds the panel content. `classes` maps class IDs to their public class (null when the
 * class is no longer public); a booking whose class is missing from it is left out. Upcoming
 * means not cancelled (or expired) and starting after `now`.
 */
export function myPassSummary({
  passes,
  bookings,
  classes,
  now,
}: {
  passes: StudentPass[];
  bookings: Booking[];
  classes: Map<string, ClassSession | null>;
  now: number;
}): MyPassSummary {
  const active = passes
    .filter((pass) => pass.status === 'active' && pass.remainingSessions > 0)
    .map((pass) => ({
      id: pass.id,
      remainingSessions: pass.remainingSessions,
      expiresAt: pass.expiresAt,
      expiresSoon: Date.parse(pass.expiresAt) - now <= EXPIRES_SOON_MS,
    }));
  const upcoming: MyPassSummary['upcoming'] = [];
  for (const booking of bookings) {
    if (booking.status === 'cancelled' || booking.status === 'expired') continue;
    const item = classes.get(booking.classId);
    if (!item || Date.parse(item.startsAt) <= now) continue;
    upcoming.push({
      bookingId: booking.id,
      classId: booking.classId,
      title: item.title,
      startsAt: item.startsAt,
      timezone: item.timezone ?? null,
    });
  }
  upcoming.sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
  return {
    passes: active,
    totalRemaining: active.reduce((sum, pass) => sum + pass.remainingSessions, 0),
    upcoming: upcoming.slice(0, MAX_UPCOMING),
  };
}

function UpcomingRow({
  entry,
  onNavigate,
}: {
  entry: MyPassSummary['upcoming'][number];
  onNavigate: () => void;
}) {
  const language = useLanguage();
  const { timeZone } = usePublicStudio();
  const title = useLocalized(entry.title);
  const when = formatDateTime(entry.startsAt, language, entry.timezone ?? timeZone);
  return (
    <Link
      href={{ pathname: '/bookings/[bookingId]', params: { bookingId: entry.bookingId } }}
      asChild
      onPress={onNavigate}
    >
      <LinkPressable
        role="link"
        accessibilityLabel={`${title.text}, ${when}`}
        testID={`my-pass-booking-${entry.bookingId}`}
        className="min-h-11 gap-2 py-2"
      >
        <Text lang={title.lang} className="font-sans-semibold">
          {title.text}
        </Text>
        <Text numeric className="text-muted">
          {when}
        </Text>
      </LinkPressable>
    </Link>
  );
}

/** The panel content; it loads when mounted, that is when the panel opens. */
export function MyPassPanelBody({ onNavigate }: { onNavigate: () => void }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const { timeZone } = usePublicStudio();
  const load = useCallback(async (client: StudentClient, signal: AbortSignal) => {
    const [passes, bookings] = await Promise.all([
      client.listPasses(signal),
      client.listBookings(signal),
    ]);
    // A failed or missing class read leaves that booking out; it must not break the panel.
    const classes = new Map<string, ClassSession | null>();
    const ids = [...new Set(bookings.items.map((b) => b.classId))];
    await Promise.all(
      ids.map(async (id) => {
        try {
          classes.set(id, (await classesById([id], signal)).get(id) ?? null);
        } catch {
          classes.set(id, null);
        }
      }),
    );
    return myPassSummary({
      passes: passes.items,
      bookings: bookings.items,
      classes,
      now: Date.now(),
    });
  }, []);
  const { state, reload } = useStudentResource(load);
  useLiveUpdates(() => reload(), { authenticated: true });
  const loadedTotal = state.status === 'success' ? state.data.totalRemaining : null;
  // The panel just read the passes: share the total with the button instead of a second request.
  useEffect(() => {
    if (loadedTotal !== null) setMyPassCount(loadedTotal);
  }, [loadedTotal]);

  if (state.status === 'loading') return <LoadingSkeleton rows={3} rowHeight={48} shape="row" />;
  if (state.status === 'error') return <ErrorState error={state.error} onRetry={reload} />;
  const { passes, totalRemaining, upcoming } = state.data;
  const go = (href: Href) => {
    onNavigate();
    router.push(href);
  };

  return (
    <View testID="my-pass-panel" className="gap-4">
      {passes.length === 0 ? (
        <View className="gap-2">
          <Text className="font-sans-semibold">{t('myPass.noPass')}</Text>
        </View>
      ) : (
        <View className="gap-2">
          <Text numeric testID="my-pass-total" variant="h4" className="leading-7">
            {t('myPass.total', { count: totalRemaining })}
          </Text>
          {passes.map((pass) => (
            <View key={pass.id} testID={`my-pass-pass-${pass.id}`} className="gap-1">
              <Text numeric>
                {t('myPass.passLine', {
                  count: pass.remainingSessions,
                  date: formatDate(pass.expiresAt, language, timeZone),
                })}
              </Text>
              {pass.expiresSoon ? (
                <Text className="text-danger font-sans-semibold">{t('myPass.expiresSoon')}</Text>
              ) : null}
            </View>
          ))}
        </View>
      )}
      <View className="gap-1">
        <Text className="font-sans-semibold">{t('myPass.upcoming')}</Text>
        {upcoming.length === 0 ? (
          <Text className="text-muted">{t('myPass.noUpcoming')}</Text>
        ) : (
          upcoming.map((entry) => (
            <UpcomingRow key={entry.bookingId} entry={entry} onNavigate={onNavigate} />
          ))
        )}
      </View>
      <Button variant="outline" className="min-h-11 self-start" onPress={() => go('/bookings')}>
        <Text>{t('myPass.allBookings')}</Text>
      </Button>
      <Button variant="outline" className="min-h-11 self-start" onPress={() => go('/passes')}>
        <Text>{passes.length === 0 ? t('myPass.buyPass') : t('myPass.seeMyPasses')}</Text>
      </Button>
    </View>
  );
}

/**
 * Header button for signed-in students only (FR-020; staff-only sessions get none); nothing is rendered otherwise.
 * `onPress` runs when the button is pressed on a phone, after the panel is requested from
 * `MyPassHost` (the phone header uses it to close its menu, which unmounts this button).
 * Needs a mounted `MyPassHost` on a phone. Same small size as the other header actions, in the
 * primary fill so it stands out.
 */
export function MyPassButton({ onPress }: { onPress?: () => void }) {
  const { t } = useTranslation();
  const session = useSession();
  const wide = useIsWide();
  const [open, setOpen] = useState(false);
  const isStudent = session.status === 'signed-in' && hasStudentRole(session.user.roles);
  const remaining = useMyPassCount(isStudent ? session.user.id : null);
  // A booking or cancellation elsewhere changes the count; live updates are hints to refetch.
  useLiveUpdates(() => refreshMyPassCount(), { authenticated: isStudent });
  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (next) onPress?.();
  };
  if (!isStudent) return null;
  const close = () => setOpen(false);
  // Icon-only on a phone: the button always needs a name, since the text is not shown.
  const accessibilityLabel =
    remaining > 0
      ? t('myPass.buttonA11y', { count: remaining })
      : wide
        ? undefined
        : t('myPass.button');
  // The sessions left sit in an ochre pill so the count reads at a glance on the green button.
  const content = (
    <>
      <Icon as={NAV_ICONS['my-pass']} className="size-4" />
      {wide ? <Text>{t('myPass.button')}</Text> : null}
      {remaining > 0 ? (
        <Pill testID="my-pass-count" className="px-2">
          {String(remaining)}
        </Pill>
      ) : null}
    </>
  );
  if (wide) {
    return (
      <Popover onOpenChange={changeOpen}>
        <PopoverTrigger asChild>
          <Button size="touch" testID="my-pass-button" accessibilityLabel={accessibilityLabel}>
            {content}
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-96" align="end">
          {open ? <MyPassPanelBody onNavigate={close} /> : null}
        </PopoverContent>
      </Popover>
    );
  }
  // On a phone the panel is shown by `MyPassHost`, which lives outside the header menu: this
  // button may be unmounted by `onPress` (the menu closing), so it must not own the dialog.
  return (
    <Button
      size="touchIcon"
      // The credits pill widens the 44 px square; it never shrinks below it.
      className={remaining > 0 ? 'h-[44px] w-auto min-w-[44px] gap-1 px-1' : 'h-[44px] w-[44px]'}
      testID="my-pass-button"
      accessibilityLabel={accessibilityLabel}
      onPress={() => {
        requestMyPass();
        onPress?.();
      }}
    >
      {content}
    </Button>
  );
}

/**
 * Opens the same panel content in a dialog when the personal menu asks for it. It lives outside
 * the header menu, so closing that menu on the phone does not close the panel.
 */
export function MyPassHost() {
  const { t } = useTranslation();
  const session = useSession();
  const requested = useMyPassRequested();
  if (session.status !== 'signed-in' || !hasStudentRole(session.user.roles)) return null;
  return (
    <Dialog open={requested} onOpenChange={(next) => !next && clearMyPassRequest()}>
      <DialogContent sheetOnPhone testID="my-pass-dialog">
        <DialogHeader>
          <DialogTitle>{t('myPass.title')}</DialogTitle>
        </DialogHeader>
        {requested ? <MyPassBodyWithClose /> : null}
      </DialogContent>
    </Dialog>
  );
}

function MyPassBodyWithClose() {
  return <MyPassPanelBody onNavigate={clearMyPassRequest} />;
}
