import { ApiError, type RosterClass, type TeacherClient } from '@iris/api-client';
import { Link, Slot, useLocalSearchParams, type Href } from 'expo-router';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { usePublicStudio } from '../../../../../src/features/public-catalog/studio-context';
import { useTeacherResource } from '../../../../../src/features/teacher/api';
import { formatDate, formatTime } from '../../../../../src/i18n/format';
import { useLocalized } from '../../../../../src/i18n/localized-text';
import { useLanguage } from '../../../../../src/preferences/language';
import { PageHeader } from '../../../../../src/ui/page-header';
import { EmptyState, ErrorState, LoadingSkeleton } from '../../../../../src/ui/states';

const BACK_HREF = '/admin/rosters' as Href;

function BackLink() {
  const { t } = useTranslation();
  return (
    <Link href={BACK_HREF} className="text-primary px-4 py-2 md:px-6">
      {t('admin.rosterClass.back')}
    </Link>
  );
}

/** A class the account cannot see (404 or 403) looks the same as one that does not exist. */
function isNotFound(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 404 || error.status === 403);
}

function ClassHeader({ klass }: { klass: RosterClass }) {
  const language = useLanguage();
  const { timeZone } = usePublicStudio();
  const title = useLocalized(klass.title).text;
  const when = `${formatDate(klass.startsAt, language, timeZone)}, ${formatTime(
    klass.startsAt,
    language,
    timeZone,
  )} – ${formatTime(klass.endsAt, language, timeZone)}`;
  return <PageHeader title={title} description={when} focusableTitle />;
}

/**
 * The shared frame of a class's roster and attendance screens (feature 007, US3): the class
 * header read once from the roster's `class` field, the link back to
 * the list, and the not-found state. The merged list (feature 012) renders inside it.
 */
export default function RosterClassLayout() {
  const { classId } = useLocalSearchParams<{ classId: string }>();
  const { t } = useTranslation();
  const load = useCallback(
    async (client: TeacherClient, signal: AbortSignal) =>
      (await client.getRoster(classId, { limit: 1 }, signal)).class,
    [classId],
  );
  const { state, reload } = useTeacherResource(load);

  if (state.status === 'error' && isNotFound(state.error)) {
    return (
      <View className="gap-4">
        <BackLink />
        <PageHeader title={t('admin.classList.title')} />
        <View className="px-4 md:px-6">
          <EmptyState
            title={t('admin.rosterClass.notFound.title')}
            description={t('admin.rosterClass.notFound.description')}
          />
        </View>
      </View>
    );
  }

  return (
    <View className="gap-4">
      <BackLink />
      {state.status === 'loading' ? (
        <>
          <PageHeader title={t('admin.classList.title')} />
          <LoadingSkeleton rows={1} rowHeight={72} shape="row" />
        </>
      ) : state.status === 'error' ? (
        <>
          <PageHeader title={t('admin.classList.title')} />
          <ErrorState
            error={state.error}
            onRetry={reload}
            messageKey="admin.rosterClass.loadError"
          />
        </>
      ) : (
        <>
          <ClassHeader klass={state.data} />
          <Slot />
        </>
      )}
    </View>
  );
}
