/**
 * Planning state and data (feature 004, US2). The week, scope, filters and "show archived"
 * live in the route query (`week`, `scope`, `teacher`, `level`, `archived`, `q`, `status`), so a view can be
 * shared and survives a reload. Every page of the week is loaded, following `nextCursor`, and
 * `studio.class.*` live events reload it, debounced by 500 ms.
 */
import type { AdminClass, PlanningQuery } from '@iris/api-client';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useLiveUpdates } from '../notifications/use-live-updates';
import { teacherClient } from '../teacher/api';
import { mondayOf, parseTypedDate, studioToday } from './date-time';
import { visibleWeek } from './week';

export const LIVE_RELOAD_DEBOUNCE_MS = 500;

export type PlanningScope = 'all' | 'mine';

export interface PlanningFilters {
  /** The Monday of the shown week. */
  week: string;
  scope: PlanningScope;
  teacher: string | null;
  level: string | null;
  archived: boolean;
  /** Prefix search on the class title (FR-028). */
  q: string | null;
  status: PlanningStatus | null;
}

export type PlanningStatus = NonNullable<PlanningQuery['status']>;
export const PLANNING_STATUSES: PlanningStatus[] = [
  'scheduled',
  'cancelled',
  'completed',
  'archived',
];

export type PlanningData =
  | { status: 'loading' }
  | { status: 'error'; error: unknown }
  | { status: 'success'; classes: AdminClass[] };

type Params = {
  week?: string;
  scope?: string;
  teacher?: string;
  level?: string;
  archived?: string;
  q?: string;
  status?: string;
};

/** Filters from the query, with defaults; a professor's scope is always "mine". */
export function filtersFrom(
  params: Params,
  isOwner: boolean,
  timeZone: string,
  now?: Date,
): PlanningFilters {
  const week = params.week ? parseTypedDate(params.week) : null;
  return {
    week: mondayOf(week ?? studioToday(timeZone, now)),
    scope: !isOwner || params.scope === 'mine' ? 'mine' : 'all',
    teacher: isOwner && params.teacher ? params.teacher : null,
    level: params.level || null,
    archived: params.archived === '1',
    q: params.q?.trim() || null,
    status: PLANNING_STATUSES.find((status) => status === params.status) ?? null,
  };
}

/** The API query for the filters. */
export function queryFor(filters: PlanningFilters, timeZone: string): PlanningQuery {
  const { from, to } = visibleWeek(filters.week, timeZone);
  return {
    from,
    to,
    mine: filters.scope === 'mine' || undefined,
    teacher: filters.scope === 'all' ? (filters.teacher ?? undefined) : undefined,
    level: filters.level ?? undefined,
    includeArchived: filters.archived || undefined,
    q: filters.q ?? undefined,
    status: filters.status ?? undefined,
  };
}

/** Read every page of the week. */
export async function loadWeek(query: PlanningQuery, signal: AbortSignal): Promise<AdminClass[]> {
  const client = teacherClient();
  const classes: AdminClass[] = [];
  let cursor: string | undefined;
  do {
    const page = await client.listPlanningClasses({ ...query, cursor }, signal);
    classes.push(...page.items);
    cursor = page.page.nextCursor ?? undefined;
  } while (cursor);
  return classes;
}

export function usePlanning(isOwner: boolean, timeZone: string) {
  const params = useLocalSearchParams<Params>();
  const filters = useMemo(
    () => filtersFrom(params, isOwner, timeZone),
    // The query object changes identity on every render; its values are what matter.
    [
      params.week,
      params.scope,
      params.teacher,
      params.level,
      params.archived,
      params.q,
      params.status,
      isOwner,
      timeZone,
    ],
  );
  const [data, setData] = useState<PlanningData>({ status: 'loading' });
  const [generation, setGeneration] = useState(0);
  const query = useMemo(() => queryFor(filters, timeZone), [filters, timeZone]);

  useEffect(() => {
    const controller = new AbortController();
    setData((current) =>
      current.status === 'success' && generation > 0 ? current : { status: 'loading' },
    );
    loadWeek(query, controller.signal).then(
      (classes) => !controller.signal.aborted && setData({ status: 'success', classes }),
      (error: unknown) => !controller.signal.aborted && setData({ status: 'error', error }),
    );
    return () => controller.abort();
  }, [query, generation]);

  const reload = useCallback(() => setGeneration((value) => value + 1), []);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useLiveUpdates(
    (event) => {
      if (event && !event.eventType.startsWith('studio.class.')) return;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(reload, LIVE_RELOAD_DEBOUNCE_MS);
    },
    { authenticated: true },
  );
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  /** Change filters in the query; `null` removes a parameter. */
  const setFilters = useCallback(
    (changes: Partial<PlanningFilters>) => {
      const next = { ...filters, ...changes };
      router.setParams({
        week: next.week,
        scope: next.scope === 'mine' && isOwner ? 'mine' : undefined,
        teacher: next.scope === 'all' ? (next.teacher ?? undefined) : undefined,
        level: next.level ?? undefined,
        archived: next.archived ? '1' : undefined,
        q: next.q ?? undefined,
        status: next.status ?? undefined,
      });
    },
    [filters, isOwner],
  );

  return { filters, setFilters, data, reload };
}
