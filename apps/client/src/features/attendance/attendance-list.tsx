/**
 * The attendance rows (feature 007, FR-009, FR-012, FR-015, FR-040, FR-049): a check box per
 * markable booking whose accessible name carries the saved state, a text label for that state,
 * "Changed" while the box differs, name search above 20 bookings, and a reason instead of a box
 * for bookings that cannot be marked. The owner gets a row menu with "Clear mark".
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, View } from 'react-native';

import { Button } from '../../ui/button';
import { Checkbox } from '../../ui/checkbox';
import { Input } from '../../ui/input';
import { StatusBadge, type StatusTone } from '../../ui/status-badge';
import { Text } from '../../ui/text';
import { ContactSheet } from '../rosters/contact-sheet';
import { isChanged, type AttendanceRow } from './use-attendance';

const BOOKING_TONES: Record<string, StatusTone> = {
  pending_payment: 'warning',
  confirmed: 'info',
  attended: 'success',
  absent: 'danger',
  cancelled: 'danger',
  expired: 'danger',
};
const PAYMENT_TONES: Record<string, StatusTone> = {
  pending: 'warning',
  paid: 'success',
  pass: 'success',
  not_required: 'info',
};

/** Name search appears when there are more bookings than this. */
const SEARCH_THRESHOLD = 20;

export function AttendanceList({
  classId,
  rows,
  readOnly,
  canClear,
  onToggle,
  onClear,
}: {
  /** The class, for the contact sheet a pressed name opens. */
  classId: string;
  rows: AttendanceRow[];
  readOnly: boolean;
  /** The owner may set a saved row back to "Not marked". */
  canClear: boolean;
  onToggle: (bookingId: string) => void;
  onClear: (bookingId: string) => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [contactFor, setContactFor] = useState<AttendanceRow | null>(null);
  // An unknown status falls back to a generic word, never the raw value (SC-011).
  const bookingLabel = (value: string) =>
    t(`admin.rosterClass.booking.${value}`, { defaultValue: t('admin.rosterClass.booking.other') });
  const paymentLabel = (value: string) =>
    t(`admin.rosterClass.payment.${value}`, { defaultValue: t('admin.rosterClass.payment.other') });
  const displayName = (row: AttendanceRow) =>
    row.deletedStudent ? t('admin.rosterClass.formerStudent') : row.name;
  const needle = query.trim().toLowerCase();
  const shown = needle
    ? rows.filter((row) => displayName(row).toLowerCase().includes(needle))
    : rows;

  return (
    <View className="gap-3">
      {rows.length > SEARCH_THRESHOLD ? (
        <Input
          value={query}
          onChangeText={setQuery}
          inputMode="search"
          placeholder={t('admin.attendance.search')}
          accessibilityLabel={t('admin.attendance.search')}
        />
      ) : null}
      {shown.length === 0 ? <Text variant="muted">{t('admin.attendance.noMatch')}</Text> : null}
      <View role="list" className="gap-2">
        {shown.map((row) => {
          const name = displayName(row);
          const state = t(`admin.attendance.state.${row.saved ?? 'notMarked'}`);
          const changed = isChanged(row);
          const label = t(
            changed ? 'admin.attendance.rowLabelChanged' : 'admin.attendance.rowLabel',
            {
              name,
              state,
            },
          );
          return (
            <View
              key={row.bookingId}
              role="listitem"
              className="bg-card border-divider gap-2 rounded-card border p-3"
            >
              <View className="min-h-11 flex-row items-center gap-3">
                {row.markable && !readOnly ? (
                  <Checkbox
                    className="size-6"
                    checked={row.checked}
                    onCheckedChange={() => onToggle(row.bookingId)}
                    aria-label={label}
                    accessibilityLabel={label}
                  />
                ) : null}
                <View className="flex-1 gap-1">
                  <View className="flex-row flex-wrap items-center gap-2">
                    {row.deletedStudent ? (
                      <Text className="font-sans-semibold">{name}</Text>
                    ) : (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={name}
                        className="min-h-11 min-w-11 justify-center"
                        onPress={() => setContactFor(row)}
                      >
                        <Text className="font-sans-semibold underline">{name}</Text>
                      </Pressable>
                    )}
                  </View>
                  {row.email ? <Text variant="muted">{row.email}</Text> : null}
                  <View className="flex-row flex-wrap items-center gap-2">
                    <StatusBadge
                      tone={BOOKING_TONES[row.bookingStatus] ?? 'info'}
                      label={bookingLabel(row.bookingStatus)}
                    />
                    <StatusBadge
                      tone={PAYMENT_TONES[row.paymentStatus] ?? 'info'}
                      label={paymentLabel(row.paymentStatus)}
                    />
                  </View>
                </View>
                {row.markable ? (
                  <View className="items-end">
                    <Text variant="muted">{state}</Text>
                    {changed ? (
                      <Text className="text-warning text-xs">{t('admin.attendance.changed')}</Text>
                    ) : null}
                  </View>
                ) : (
                  <Text variant="muted">
                    {t(`admin.attendance.notEligible.${row.reason ?? 'unknown'}`)}
                  </Text>
                )}
                {canClear && row.markable && row.saved !== null ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={t('admin.attendance.rowMenu', { name })}
                    aria-expanded={menuFor === row.bookingId}
                    onPress={() => setMenuFor(menuFor === row.bookingId ? null : row.bookingId)}
                  >
                    <Text>…</Text>
                  </Button>
                ) : null}
              </View>
              {menuFor === row.bookingId ? (
                <View className="flex-row justify-end">
                  <Button
                    variant="outline"
                    size="sm"
                    onPress={() => {
                      setMenuFor(null);
                      onClear(row.bookingId);
                    }}
                  >
                    <Text>{t('admin.attendance.clearMark')}</Text>
                  </Button>
                </View>
              ) : null}
            </View>
          );
        })}
      </View>
      {contactFor ? (
        <ContactSheet
          open
          onOpenChange={(next) => (next ? undefined : setContactFor(null))}
          classId={classId}
          studentId={contactFor.studentId}
          studentName={contactFor.name}
        />
      ) : null}
    </View>
  );
}
