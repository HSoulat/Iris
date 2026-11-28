/**
 * Planning (feature 004, US2; contracts/ui-contract.md): the header, then the week view
 * (from 1024 px, by choice) or the agenda list over the same classes. The owner sees every
 * class with an All/My classes switch and a teacher filter; a professor sees only their own
 * classes under "Mes cours". State lives in the query so a view can be shared.
 */
import { useEffect, useMemo, useState } from 'react';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useWindowDimensions, View } from 'react-native';

import { useSession } from '../../../../src/features/auth/current-user';
import { adminRoleOf } from '../../../../src/features/admin/menu';
import { AgendaList } from '../../../../src/features/planning/agenda-list';
import { PlanningHeader, type FilterOption } from '../../../../src/features/planning/planning-header';
import { usePlanning } from '../../../../src/features/planning/use-planning';
import { usePlanningLayout } from '../../../../src/features/planning/view-preference';
import { visibleWeek } from '../../../../src/features/planning/week';
import { WeekView } from '../../../../src/features/planning/week-view';
import { WIDE_LAYOUT } from '../../../../src/features/public-catalog/public-shell';
import { usePublicStudio } from '../../../../src/features/public-catalog/studio-context';
import { publicCatalogClient } from '../../../../src/features/public-catalog/use-catalog-resource';
import { teacherClient } from '../../../../src/features/teacher/api';
import { useLanguage } from '../../../../src/preferences/language';
import { EmptyState, ErrorState, LoadingSkeleton } from '../../../../src/ui/states';
import { Text } from '../../../../src/ui/text';

/** Teacher and level choices for the filters; failures leave a filter with only "Tous". */
function useFilterOptions(isOwner: boolean) {
  const language = useLanguage();
  const [teachers, setTeachers] = useState<FilterOption[]>([]);
  const [levels, setLevels] = useState<Array<{ id: string; fr: string; en?: string | null }>>([]);
  useEffect(() => {
    const controller = new AbortController();
    if (isOwner) {
      teacherClient()
        .listTeacherAccounts(controller.signal)
        .then(
          (result) =>
            setTeachers(
              result.items
                .filter((teacher) => teacher.status !== 'revoked')
                .map((teacher) => ({ value: teacher.id, label: teacher.displayName })),
            ),
          (error: unknown) => console.warn('[iris] planning teachers', error),
        );
    }
    publicCatalogClient()
      ?.listClassLevels(controller.signal)
      .then(
        (result) => setLevels(result.items.map((level) => ({ id: level.id, fr: level.name.fr, en: level.name.en }))),
        (error: unknown) => console.warn('[iris] planning levels', error),
      );
    return () => controller.abort();
  }, [isOwner]);
  return {
    teachers,
    levels: levels.map((level) => ({ value: level.id, label: language === 'en' && level.en ? level.en : level.fr })),
  };
}

export default function PlanningScreen() {
  const session = useSession();
  const role = session.status === 'signed-in' ? adminRoleOf(session.user.roles) : null;
  // The admin layout only renders signed-in owners and professors.
  if (!role) return <LoadingSkeleton count={3} shape="card" />;
  return <Planning isOwner={role === 'owner'} />;
}

export function Planning({ isOwner, now }: { isOwner: boolean; now?: Date }) {
  const { t } = useTranslation();
  const { timeZone } = usePublicStudio();
  const { width } = useWindowDimensions();
  const wide = width >= WIDE_LAYOUT;
  const [layout, setLayout] = usePlanningLayout(width);
  const { filters, setFilters, data, reload } = usePlanning(isOwner, timeZone);
  const { teachers, levels } = useFilterOptions(isOwner);
  const days = useMemo(() => visibleWeek(filters.week, timeZone).days, [filters.week, timeZone]);
  // "+N" and edge markers show that week's list without changing the saved choice.
  const [listForWeek, setListForWeek] = useState<string | null>(null);
  const shown = listForWeek === filters.week ? 'list' : layout;

  return (
    <View className="gap-6">
      <PlanningHeader
        filters={filters}
        onChange={(changes) => {
          setListForWeek(null);
          setFilters(changes);
        }}
        isOwner={isOwner}
        timeZone={timeZone}
        teachers={teachers}
        levels={levels}
        layout={shown}
        onLayout={(next) => {
          setListForWeek(null);
          setLayout(next);
        }}
        wide={wide}
        now={now}
      />
      {data.status === 'loading' ? (
        <LoadingSkeleton count={3} shape="row" />
      ) : data.status === 'error' ? (
        <ErrorState error={data.error} onRetry={reload} messageKey="planning.loadError" />
      ) : shown === 'week' ? (
        // An empty week keeps its grid: the empty slots are how a class is scheduled there.
        <View className="gap-3">
          {data.classes.length === 0 ? <Text className="text-muted">{t('planning.empty')}</Text> : null}
          <WeekView days={days} classes={data.classes} timeZone={timeZone} onShowDay={() => setListForWeek(filters.week)} now={now} />
        </View>
      ) : data.classes.length === 0 ? (
        <EmptyState
          title={t('planning.empty')}
          actionLabel={t('planning.schedule')}
          onAction={() => router.push('/admin/schedule/new')}
        />
      ) : (
        <AgendaList days={days} classes={data.classes} timeZone={timeZone} />
      )}
    </View>
  );
}
