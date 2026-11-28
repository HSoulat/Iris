import { startOfStudioDay, shiftDate, studioLocalDate, type AuditEvent } from '@iris/api-client';
import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { PAGE_SIZE, StatusFilter, usePagedList } from '../../../../src/features/admin/paged-list';
import { auditEventLabel } from '../../../../src/features/admin/audit-event-label';
import { AdminPage } from '../../../../src/features/admin/page';
import { DatePicker } from '../../../../src/features/planning/date-picker';
import { usePublicStudio } from '../../../../src/features/public-catalog/studio-context';
import { teacherClient } from '../../../../src/features/teacher/api';
import { formatDateTime } from '../../../../src/i18n/format';
import { useLanguage } from '../../../../src/preferences/language';
import { Button } from '../../../../src/ui/button';
import { Label } from '../../../../src/ui/label';
import { RecordList, type RecordColumn } from '../../../../src/ui/record-list';
import { Text } from '../../../../src/ui/text';

/** The event families the owner filters by; each is a prefix of the audit event type. */
export const EVENT_TYPE_PREFIXES = [
  'finance.',
  'support.',
  'privacy.',
  'agreement.',
  'settings.',
] as const;

/**
 * Owner-only security log (FR-017, FR-019, FR-028): the audit trail, filtered by event family
 * and by date. Dates are studio calendar days; the server takes an inclusive start instant and
 * an exclusive end instant, so the end day is covered up to its last minute. Invitations,
 * MFA reset, and offboarding live in Team.
 */
export default function SecurityScreen() {
  const { t, i18n } = useTranslation();
  const language = useLanguage();
  const { timeZone } = usePublicStudio();
  // Events with a translation show it; others show a generic label, not the technical name.
  const eventLabel = (eventType: string) =>
    auditEventLabel(eventType, t, (key) => i18n.exists(key));
  const [eventType, setEventType] = useState<string>('');
  const [from, setFrom] = useState<string | null>(null);
  const [to, setTo] = useState<string | null>(null);
  const today = studioLocalDate(new Date(), timeZone);
  const rangeInvalid = from !== null && to !== null && from > to;

  const options = useMemo(
    () => [
      { value: '', label: t('admin.list.statusAll') },
      ...EVENT_TYPE_PREFIXES.map((prefix) => ({
        value: prefix,
        label: t(`admin.security.type.${prefix.slice(0, -1)}`),
      })),
    ],
    [t],
  );

  const audit = usePagedList<AuditEvent>(
    useCallback(
      async (cursor, signal) => {
        const range = rangeInvalid
          ? {}
          : {
              from: from ? startOfStudioDay(from, timeZone).toISOString() : undefined,
              to: to ? startOfStudioDay(shiftDate(to, 1), timeZone).toISOString() : undefined,
            };
        return teacherClient().listAuditEvents(
          { eventType: eventType || undefined, ...range, cursor, limit: PAGE_SIZE },
          signal,
        );
      },
      [eventType, from, to, rangeInvalid, timeZone],
    ),
  );

  const columns: RecordColumn<AuditEvent>[] = [
    {
      key: 'event',
      header: t('rework.admin.security.colEvent'),
      render: (event) => (
        <View className="flex-row items-center gap-2">
          <Text className="font-sans-semibold">{eventLabel(event.eventType)}</Text>
        </View>
      ),
    },
    {
      key: 'date',
      header: t('rework.admin.security.colDate'),
      render: (event) => formatDateTime(event.occurredAt, language, timeZone),
    },
  ];

  return (
    <AdminPage title={t('admin.security.title')} description={t('admin.security.intro')}>
      <View
        role="group"
        accessibilityLabel={t('rework.admin.security.filters')}
        className="bg-card border-divider gap-3 rounded-card border p-4"
      >
        <StatusFilter
          id="audit-type"
          label={t('admin.security.typeLabel')}
          value={eventType}
          options={options}
          onChange={setEventType}
        />
        <View className="flex-row flex-wrap items-end gap-3">
          <View className="gap-1">
            <Label nativeID="audit-from">{t('admin.security.from')}</Label>
            <DatePicker value={from} onChange={setFrom} today={today} labelId="audit-from" />
          </View>
          <View className="gap-1">
            <Label nativeID="audit-to">{t('admin.security.to')}</Label>
            <DatePicker
              value={to}
              onChange={setTo}
              today={today}
              labelId="audit-to"
              invalid={rangeInvalid}
            />
          </View>
          {from || to ? (
            <Button
              variant="ghost"
              onPress={() => {
                setFrom(null);
                setTo(null);
              }}
            >
              <Text>{t('admin.security.clearDates')}</Text>
            </Button>
          ) : null}
        </View>
        {rangeInvalid ? (
          <Text role="alert" className="text-danger">
            {t('admin.security.dateInvalid')}
          </Text>
        ) : null}
      </View>
      <RecordList
        columns={columns}
        paged={audit}
        rowKey={(event) => event.id}
        rowName={(event) => eventLabel(event.eventType)}
        emptyTitle={t('admin.security.emptyAudit')}
        errorKey="admin.security.loadError"
      />
    </AdminPage>
  );
}
