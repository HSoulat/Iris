import { startOfStudioDay, shiftDate, studioLocalDate, type AdminClass } from '@iris/api-client';
import { Link, type Href } from 'expo-router';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { PAGE_SIZE, PagedRows, usePagedList } from '../../../../src/features/admin/paged-list';
import { AdminCard, AdminPage } from '../../../../src/features/admin/page';
import { classTitle } from '../../../../src/features/planning/class-facts';
import { usePublicStudio } from '../../../../src/features/public-catalog/studio-context';
import { teacherClient } from '../../../../src/features/teacher/api';
import { formatDateTime } from '../../../../src/i18n/format';
import { useLanguage } from '../../../../src/preferences/language';
import { Text } from '../../../../src/ui/text';

/** Rosters start here: the classes of the next two weeks (a professor's own), each with one entry point to its roster and attendance (FR-006). */
const DAYS_AHEAD = 14;

export default function RostersIndexScreen() {
  const { t } = useTranslation();
  const language = useLanguage();
  const { timeZone } = usePublicStudio();
  const paged = usePagedList<AdminClass>(
    useCallback(
      async (cursor, signal) => {
        const today = studioLocalDate(new Date(), timeZone);
        return teacherClient().listPlanningClasses(
          {
            from: startOfStudioDay(today, timeZone).toISOString(),
            to: startOfStudioDay(shiftDate(today, DAYS_AHEAD), timeZone).toISOString(),
            status: 'scheduled',
            cursor,
            limit: PAGE_SIZE,
          },
          signal,
        );
      },
      [timeZone],
    ),
  );

  return (
    <AdminPage title={t('admin.menu.rosters')}>
      <Text className="text-muted">{t('admin.roster.indexIntro')}</Text>
      <PagedRows
        paged={paged}
        rowKey={(item) => item.id}
        emptyTitle={t('admin.roster.indexEmpty')}
        errorKey="admin.roster.indexLoadError"
        renderRow={(item) => {
          const title = classTitle(item, language);
          return (
            <AdminCard className="gap-2">
              <Link
                href={`/admin/rosters/${item.id}` as Href}
                className="font-sans-semibold text-primary"
                accessibilityLabel={t('admin.roster.openRosterFor', { title })}
              >
                {title}
              </Link>
              <Text numeric variant="muted">
                {formatDateTime(item.startsAt, language, timeZone)} ·{' '}
                {t('admin.roster.booked', { booked: item.bookedCount, capacity: item.capacity })}
              </Text>
            </AdminCard>
          );
        }}
      />
    </AdminPage>
  );
}
