/**
 * Teachers (FR-010, feature 010 US7): a featured teacher (photo, bio, classes this week, "View
 * sessions") and a group of selectable cards in the service's order. The choice lives in the
 * `teacher` URL parameter (FR-040); an unknown id features the first teacher.
 */
import { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { PublicCatalogClient } from '@iris/api-client';

import { PageHead } from '../../../src/features/public-catalog/page-head';
import {
  TeacherSpotlight,
  useTeacherWeekCounts,
} from '../../../src/features/public-catalog/teacher-spotlight';
import { usePublicPageLoading } from '../../../src/features/public-catalog/page-loading';
import { useCatalogResource } from '../../../src/features/public-catalog/use-catalog-resource';
import { Band } from '../../../src/ui/band';
import { PageHeader } from '../../../src/ui/page-header';
import { EmptyState, ErrorState, LoadingSkeleton } from '../../../src/ui/states';

export default function TeachersScreen() {
  const { t } = useTranslation();
  const load = useCallback(
    (client: PublicCatalogClient, signal: AbortSignal) => client.listTeacherProfiles(signal),
    [],
  );
  const teachers = useCatalogResource(load, []);
  usePublicPageLoading(teachers.status === 'loading');
  const counts = useTeacherWeekCounts();
  const items = useMemo(
    () => (teachers.status === 'success' ? teachers.data.items : []),
    [teachers],
  );
  return (
    <>
      <PageHead title={t('teachers.title')} description={t('teachers.description')} />
      <Band tone="header" className="pt-8 pb-6 md:pt-8 md:pb-6">
        <PageHeader
          variant="public"
          title={t('teachers.title')}
          description={t('teachers.description')}
        />
      </Band>
      <Band tone="surface" className="py-6 md:py-8">
        {teachers.status === 'loading' ? (
          <LoadingSkeleton count={3} shape="card" />
        ) : teachers.status === 'error' ? (
          <ErrorState error={teachers.error} onRetry={teachers.reload} />
        ) : items.length === 0 ? (
          <EmptyState title={t('teachers.empty')} />
        ) : (
          <TeacherSpotlight
            teachers={items}
            counts={counts.status === 'success' ? counts.data : undefined}
            mode="url"
          />
        )}
      </Band>
    </>
  );
}
