/**
 * Bookings & waitlists (feature 002, T106; US4, FR-055 to FR-058, FR-066). Owner only: the
 * section guard keeps professors out, so none of these requests is made for them.
 *
 * The contracts have no bookings search or waitlist/payment/refund listing, so the screen is
 * built on what exists: find a class in a period (by title or teacher), read its roster
 * (booking and payment status, searched by student), see class-cancellation progress, and
 * cancel a booking for the student. The other support actions are in `support-dialogs.tsx`,
 * ready to be wired when a listing exposes their target identifiers.
 */
import {
  ApiError,
  startOfStudioDay,
  shiftDate,
  type AdminClass,
  type ClassCancellationStatus,
  type RosterAttendee,
  type StudioPeriod,
} from '@iris/api-client';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { formatDateTime } from '../../i18n/format';
import { useLanguage } from '../../preferences/language';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import { FormField, FormSection } from '../../ui/form-section';
import { PageHeader } from '../../ui/page-header';
import { EmptyState, ErrorState, LoadingSkeleton } from '../../ui/states';
import { FillMeter } from '../../ui/fill-meter';
import { Text } from '../../ui/text';
import { PeriodSelector } from '../finance/period-selector';
import { useLoad } from '../finance/use-load';
import { usePublicStudio } from '../public-catalog/studio-context';
import { teacherClient } from '../teacher/api';
import { CancelForStudentDialog, PartialRefundDialog } from './support-dialogs';

const text = (value: { fr: string; en: string | null }, language: string) =>
  language === 'en' && value.en ? value.en : value.fr;

export function BookingsAdminScreen() {
  const { t } = useTranslation();
  const [period, setPeriod] = useState<StudioPeriod | null>(null);
  const [selected, setSelected] = useState<AdminClass | null>(null);
  // Held back until the class list has settled so the section isn't pushed out of the
  // viewport when the list loads (FR-081); once shown it stays.
  const [listSettled, setListSettled] = useState(false);
  const onSettled = useCallback(() => setListSettled(true), []);
  return (
    <View className="gap-6">
      <PageHeader title={t('admin.bookings.title')} />
      <PeriodSelector idPrefix="bookings" initialKind="week" onChange={setPeriod} />
      {period ? (
        <ClassSearch
          period={period}
          selected={selected}
          onSelect={setSelected}
          onSettled={onSettled}
        />
      ) : null}
      {selected ? <ClassBookings key={selected.id} item={selected} /> : null}
      {listSettled ? <PartialRefundEntry /> : null}
    </View>
  );
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Partial refund (FR-066). No listing exposes payment identifiers yet, so the owner enters the
 * payment ID (as on the adjustments screen); the dialog states the consequence and asks for
 * a reason, and the server refuses an amount above what is still refundable.
 */
function PartialRefundEntry() {
  const { t } = useTranslation();
  const { currency } = usePublicStudio();
  const [paymentId, setPaymentId] = useState('');
  const [invalid, setInvalid] = useState(false);
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState(false);
  return (
    <View testID="partial-refund-entry">
      <FormSection
        title={t('admin.bookings.partialEntry.title')}
        description={t('admin.bookings.partialEntry.hint')}
      >
        <FormField
          label={t('admin.bookings.partialEntry.field')}
          error={invalid ? t('admin.bookings.partialEntry.invalid') : undefined}
        >
          <Input
            accessibilityLabel={t('admin.bookings.partialEntry.field')}
            value={paymentId}
            onChangeText={(value) => {
              setPaymentId(value);
              setInvalid(false);
              setDone(false);
            }}
            aria-invalid={invalid}
          />
        </FormField>
        <View className="flex-row">
          <Button
            variant="outline"
            onPress={() => {
              if (UUID.test(paymentId.trim())) setOpen(true);
              else setInvalid(true);
            }}
          >
            <Text>{t('admin.bookings.partialEntry.open')}</Text>
          </Button>
        </View>
      </FormSection>
      {done ? <Text role="status">{t('admin.bookings.partialEntry.done')}</Text> : null}
      <PartialRefundDialog
        open={open}
        paymentId={paymentId.trim()}
        currency={currency}
        onClose={() => setOpen(false)}
        onDone={() => {
          setOpen(false);
          setDone(true);
        }}
      />
    </View>
  );
}

function ClassSearch({
  period,
  selected,
  onSelect,
  onSettled,
}: {
  period: StudioPeriod;
  selected: AdminClass | null;
  onSelect: (item: AdminClass) => void;
  onSettled: () => void;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const { timeZone } = usePublicStudio();
  const [query, setQuery] = useState('');
  const load = useCallback(
    async (signal: AbortSignal) =>
      (
        await teacherClient().listPlanningClasses(
          {
            from: startOfStudioDay(period.fromDate, timeZone).toISOString(),
            to: startOfStudioDay(shiftDate(period.toDate, 1), timeZone).toISOString(),
            limit: 100,
          },
          signal,
        )
      ).items,
    [period, timeZone],
  );
  const { state, reload } = useLoad<AdminClass[]>(load);
  const settled = state.status !== 'loading';
  useEffect(() => {
    if (settled) onSettled();
  }, [settled, onSettled]);
  const needle = query.trim().toLowerCase();
  return (
    <View className="gap-3">
      <Input
        accessibilityLabel={t('admin.bookings.searchClass')}
        placeholder={t('admin.bookings.searchClass')}
        value={query}
        onChangeText={setQuery}
      />
      {state.status === 'loading' ? <LoadingSkeleton count={3} shape="row" /> : null}
      {state.status === 'error' ? (
        <ErrorState error={state.error} onRetry={reload} messageKey="admin.bookings.loadError" />
      ) : null}
      {state.status === 'success'
        ? (() => {
            const items = state.data.filter(
              (item) =>
                !needle ||
                `${item.title.fr} ${item.title.en ?? ''} ${item.teacherName}`
                  .toLowerCase()
                  .includes(needle),
            );
            if (items.length === 0) return <EmptyState title={t('admin.bookings.noClasses')} />;
            return (
              <View className="gap-2" role="list" testID="class-list">
                {items.map((item) => (
                  <View
                    key={item.id}
                    role="listitem"
                    className="bg-card border-divider flex-row flex-wrap items-center justify-between gap-2 rounded-card border p-3"
                  >
                    <View className="flex-1 gap-1">
                      <Text className="font-sans-semibold">{text(item.title, language)}</Text>
                      <Text numeric variant="muted">
                        {formatDateTime(item.startsAt, language, timeZone)} · {item.teacherName}
                      </Text>
                      <FillMeter
                        booked={item.bookedCount}
                        capacity={item.capacity}
                        label={t('planning.fill', {
                          booked: item.bookedCount,
                          capacity: item.capacity,
                        }).replace('/', ' / ')}
                        accessibilityLabel={t('planning.fillLabel', {
                          booked: item.bookedCount,
                          capacity: item.capacity,
                        })}
                        fullLabel={t('admin.bookings.full')}
                      />
                    </View>
                    <Button
                      variant={selected?.id === item.id ? 'default' : 'outline'}
                      onPress={() => onSelect(item)}
                      accessibilityLabel={t('admin.bookings.open', {
                        title: text(item.title, language),
                      })}
                    >
                      <Text>{t('admin.bookings.openAction')}</Text>
                    </Button>
                  </View>
                ))}
              </View>
            );
          })()
        : null}
    </View>
  );
}

function ClassBookings({ item }: { item: AdminClass }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const [query, setQuery] = useState('');
  const [cancelling, setCancelling] = useState<RosterAttendee | null>(null);
  const load = useCallback(
    (signal: AbortSignal) => teacherClient().getRoster(item.id, signal),
    [item.id],
  );
  const { state, reload } = useLoad(load);
  const needle = query.trim().toLowerCase();
  return (
    <View className="gap-3" testID="class-bookings">
      <Text variant="h3">{text(item.title, language)}</Text>
      {item.status === 'cancelled' ? <CancellationProgress classId={item.id} /> : null}
      <Input
        accessibilityLabel={t('admin.bookings.searchStudent')}
        placeholder={t('admin.bookings.searchStudent')}
        value={query}
        onChangeText={setQuery}
      />
      {state.status === 'loading' ? <LoadingSkeleton count={3} shape="row" /> : null}
      {state.status === 'error' ? (
        <ErrorState error={state.error} onRetry={reload} messageKey="admin.bookings.loadError" />
      ) : null}
      {state.status === 'success'
        ? (() => {
            const rows = state.data.attendees.filter(
              (row) => !needle || `${row.name} ${row.email}`.toLowerCase().includes(needle),
            );
            if (rows.length === 0) return <EmptyState title={t('admin.bookings.noBookings')} />;
            return (
              <View className="gap-2" role="list" testID="booking-list">
                {rows.map((row) => (
                  <View
                    key={row.bookingId}
                    role="listitem"
                    testID="booking-row"
                    className="bg-card border-divider flex-row flex-wrap items-center justify-between gap-2 rounded-card border p-3"
                  >
                    <View className="flex-1 gap-1">
                      <View className="flex-row items-center gap-2">
                        <Text className="font-sans-semibold">{row.name || row.email}</Text>
                      </View>
                      <Text variant="muted">{row.email}</Text>
                      <Text variant="muted">
                        {t('admin.bookings.rowStatus', {
                          booking: t(`bookings.status.${row.bookingStatus}`, {
                            defaultValue: row.bookingStatus,
                          }),
                          payment: row.paymentStatus,
                        })}
                      </Text>
                    </View>
                    {row.bookingStatus === 'confirmed' ||
                    row.bookingStatus === 'pending_payment' ? (
                      <Button
                        variant="outline"
                        onPress={() => setCancelling(row)}
                        accessibilityLabel={t('admin.bookings.cancelFor', {
                          name: row.name || row.email,
                        })}
                      >
                        <Text>{t('admin.bookings.cancel.action')}</Text>
                      </Button>
                    ) : null}
                  </View>
                ))}
              </View>
            );
          })()
        : null}
      {cancelling ? (
        <CancelForStudentDialog
          open
          bookingId={cancelling.bookingId}
          startsAt={item.startsAt}
          onClose={() => setCancelling(null)}
          onDone={() => {
            setCancelling(null);
            reload();
          }}
        />
      ) : null}
    </View>
  );
}

function CancellationProgress({ classId }: { classId: string }) {
  const { t } = useTranslation();
  const load = useCallback(
    async (signal: AbortSignal) => {
      try {
        return await teacherClient().getCancellation(classId, signal);
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return null;
        throw error;
      }
    },
    [classId],
  );
  const { state } = useLoad<ClassCancellationStatus | null>(load);
  if (state.status !== 'success' || !state.data) return null;
  const { status, affectedBookingCount, refundCount, passRestorationCount } = state.data;
  return (
    <View
      className="bg-card border-divider gap-1 rounded-card border p-3"
      testID="cancellation-progress"
    >
      <Text className="font-sans-semibold">{t(`admin.bookings.cancellation.${status}`)}</Text>
      <Text variant="muted">
        {t('admin.bookings.cancellation.counts', {
          bookings: affectedBookingCount,
          refunds: refundCount,
          restorations: passRestorationCount,
        })}
      </Text>
    </View>
  );
}
