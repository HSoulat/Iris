/**
 * Schedule a class (feature 004, US1; contracts/ui-contract.md "Routes" and "Scheduling form").
 * `date` and `time` query parameters prefill the form when it is opened from a Planning slot.
 * `from=<classId>` duplicates that class (US4, FR-019): every attribute is copied, the time is
 * kept, and the date moves to the same weekday next week. On success a "Cours programmé" (or
 * "N cours programmés" for a weekly series) toast appears and Planning opens on the first
 * class's week.
 */
import {
  ApiError,
  instantToStudioWallTime,
  type AdminClass,
  type TeacherClient,
} from '@iris/api-client';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { useSession } from '../../../../src/features/auth/current-user';
import { adminRoleOf } from '../../../../src/features/admin/menu';
import { ClassForm, type FormUser } from '../../../../src/features/planning/class-form';
import { duplicateValues } from '../../../../src/features/planning/class-form-model';
import {
  mondayOf,
  parseTypedDate,
  parseTypedTime,
} from '../../../../src/features/planning/date-time';
import { usePublicStudio } from '../../../../src/features/public-catalog/studio-context';
import { useTeacherResource } from '../../../../src/features/teacher/api';
import { PageHeader } from '../../../../src/ui/page-header';
import { EmptyState, ErrorState, LoadingSkeleton } from '../../../../src/ui/states';
import { useToast } from '../../../../src/ui/toast';

export default function ScheduleClassScreen() {
  const { t } = useTranslation();
  const session = useSession();
  const params = useLocalSearchParams<{ date?: string; time?: string; from?: string }>();
  const user = useMemo<FormUser | null>(() => {
    if (session.status !== 'signed-in') return null;
    const role = adminRoleOf(session.user.roles);
    return role ? { id: session.user.id, displayName: session.user.displayName, role } : null;
  }, [session]);

  return (
    <View className="gap-6">
      <PageHeader title={t(params.from ? 'planning.duplicate.heading' : 'planning.form.heading')} />
      {!user ? (
        <LoadingSkeleton count={2} shape="card" />
      ) : params.from ? (
        <DuplicateClass user={user} classId={params.from} />
      ) : (
        <ScheduleForm user={user} date={params.date} time={params.time} />
      )}
    </View>
  );
}

function ScheduleForm({
  user,
  date,
  time,
  source,
}: {
  user: FormUser;
  date?: string;
  time?: string;
  source?: AdminClass;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const { timeZone, currency } = usePublicStudio();
  const prefill = useMemo(
    () => ({
      date: date ? (parseTypedDate(date) ?? undefined) : undefined,
      time: time ? (parseTypedTime(time) ?? undefined) : undefined,
    }),
    [date, time],
  );
  const initial = useMemo(
    () => (source ? duplicateValues(source, { timeZone, currency }, user) : undefined),
    [source, timeZone, currency, user],
  );

  const back = (week?: string) =>
    router.replace(week ? { pathname: '/admin/schedule', params: { week } } : '/admin/schedule');
  const weekOf = (item: AdminClass) =>
    mondayOf(instantToStudioWallTime(item.startsAt, timeZone).date);

  return (
    <View className="bg-card border-divider mx-auto w-full max-w-2xl gap-6 rounded-card border p-4 lg:p-6">
      <ClassForm
        user={user}
        timeZone={timeZone}
        currency={currency}
        prefill={prefill}
        initial={initial}
        duplicate={Boolean(source)}
        onCancel={() => back()}
        onCreated={(created) => {
          toast.show({ title: t('planning.scheduled'), tone: 'success' });
          back(weekOf(created));
        }}
        onSeriesCreated={(classes) => {
          toast.show({
            title: t('planning.seriesScheduled', { count: classes.length }),
            tone: 'success',
          });
          back(classes[0] ? weekOf(classes[0]) : undefined);
        }}
      />
    </View>
  );
}

function DuplicateClass({ user, classId }: { user: FormUser; classId: string }) {
  const { t } = useTranslation();
  const load = useCallback(
    (client: TeacherClient, signal: AbortSignal) =>
      client.getAdminClass(classId, signal).catch((error: unknown) => {
        if (error instanceof ApiError && (error.status === 403 || error.status === 404))
          return null;
        throw error;
      }),
    [classId],
  );
  const { state, reload } = useTeacherResource(load);

  if (state.status === 'loading') return <LoadingSkeleton count={2} shape="card" />;
  if (state.status === 'error')
    return (
      <ErrorState error={state.error} onRetry={reload} messageKey="planning.detail.loadError" />
    );
  if (!state.data) {
    return (
      <EmptyState
        title={t('planning.detail.notFound')}
        description={t('planning.detail.notFoundBody')}
      />
    );
  }
  return <ScheduleForm user={user} source={state.data} />;
}
