/**
 * Admin Overview (feature 002, T085; US4, FR-025, FR-026): today's classes with fill bars, one
 * attention list merged from the studio, commerce, and identity services, and quick actions.
 * Owners also get a period selector (this week Monday to Sunday, this month, or a custom range
 * in studio-local dates) with operational stats and the finance summary. Professors see their
 * own classes and attention only, never business figures.
 *
 * Every block loads on its own: a failing service never blanks the others. The attention list
 * names the failure ("some alerts could not be loaded") and keeps the items it did get; stats
 * and finance show the standard error state with Retry. Colours come from theme tokens only.
 */
import {
  mergeAttention,
  startOfStudioDay,
  shiftDate,
  studioLocalDate,
  studioPeriod,
  type AdminClass,
  type AttentionItem,
  type AttentionService,
  type FinanceSummary,
  type OperationalStats,
  type PeriodKind,
  type StudioPeriod,
} from '@iris/api-client';
import { Link, type Href } from 'expo-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { formatMoney, formatPercent, formatTime, formatWeekRange } from '../../i18n/format';
import { useLanguage } from '../../preferences/language';
import { Button } from '../../ui/button';
import { Label } from '../../ui/label';
import { PageHeader } from '../../ui/page-header';
import { EmptyState, ErrorState, LoadingSkeleton } from '../../ui/states';
import { Text } from '../../ui/text';
import { cn } from '../../ui/utils';
import { useSession } from '../auth/current-user';
import { DatePicker } from '../planning/date-picker';
import { classTitle } from '../planning/class-facts';
import { usePublicStudio } from '../public-catalog/studio-context';
import { adminClient, financeClient, teacherClient } from '../teacher/api';
import { adminRoleOf } from './menu';

type Load<T> =
  | { status: 'loading' }
  | { status: 'error'; error: unknown }
  | { status: 'success'; data: T };

/** Load once per `load` identity; `reload` runs it again. */
function useLoad<T>(load: (signal: AbortSignal) => Promise<T>): {
  state: Load<T>;
  reload: () => void;
} {
  const [state, setState] = useState<Load<T>>({ status: 'loading' });
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setState({ status: 'loading' });
    // A synchronous throw (for example a missing API address) is an error state, not a crash.
    Promise.resolve()
      .then(() => load(controller.signal))
      .then(
        (data) => !controller.signal.aborted && setState({ status: 'success', data }),
        (error: unknown) => !controller.signal.aborted && setState({ status: 'error', error }),
      );
    return () => controller.abort();
  }, [load, generation]);
  return { state, reload: useCallback(() => setGeneration((value) => value + 1), []) };
}

export function Overview() {
  const { t } = useTranslation();
  const session = useSession();
  const role = session.status === 'signed-in' ? adminRoleOf(session.user.roles) : null;
  if (!role) return <LoadingSkeleton rows={3} rowHeight={160} shape="card" />;
  const owner = role === 'owner';
  return (
    <View className="gap-8">
      <PageHeader title={t('admin.overview.title')} />
      <QuickActions owner={owner} />
      <View className="gap-8 lg:flex-row">
        <View className="gap-8 lg:flex-1">
          <TodayClasses />
        </View>
        <View className="gap-8 lg:flex-1">
          <AttentionList owner={owner} />
        </View>
      </View>
      {owner ? <OwnerFigures /> : null}
    </View>
  );
}

function Section({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <View className="gap-3" role="region" aria-labelledby={id}>
      <Text variant="h3" nativeID={id}>
        {title}
      </Text>
      {children}
    </View>
  );
}

function QuickActions({ owner }: { owner: boolean }) {
  const { t } = useTranslation();
  const actions: Array<{ href: string; label: string }> = [
    { href: '/admin/schedule/new', label: t('admin.overview.quick.schedule') },
    { href: '/admin/content', label: t('admin.overview.quick.news') },
    ...(owner ? [{ href: '/admin/team', label: t('admin.overview.quick.invite') }] : []),
  ];
  return (
    <Section id="overview-quick" title={t('admin.overview.quick.title')}>
      <View className="flex-row flex-wrap gap-3">
        {actions.map((action) => (
          <Link key={action.href} href={action.href as Href} asChild>
            <Button variant="outline" accessibilityRole="link">
              <Text>{action.label}</Text>
            </Button>
          </Link>
        ))}
      </View>
    </Section>
  );
}

/** A bar for a 0–1 ratio, drawn with theme tokens. */
export function FillBar({ ratio, label }: { ratio: number; label: string }) {
  const clamped = Math.max(0, Math.min(1, ratio));
  return (
    <View
      accessible
      role="progressbar"
      accessibilityLabel={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(clamped * 100)}
      className="bg-divider h-2 w-full overflow-hidden rounded-full"
    >
      <View
        className={cn('h-2 rounded-full', clamped >= 1 ? 'bg-accent' : 'bg-primary')}
        style={{ width: `${clamped * 100}%` }}
      />
    </View>
  );
}

function TodayClasses() {
  const { t } = useTranslation();
  const language = useLanguage();
  const { timeZone } = usePublicStudio();
  const load = useCallback(
    async (signal: AbortSignal) => {
      const today = studioLocalDate(new Date(), timeZone);
      const page = await teacherClient().listPlanningClasses(
        {
          from: startOfStudioDay(today, timeZone).toISOString(),
          to: startOfStudioDay(shiftDate(today, 1), timeZone).toISOString(),
          limit: 100,
        },
        signal,
      );
      return page.items;
    },
    [timeZone],
  );
  const { state, reload } = useLoad<AdminClass[]>(load);
  return (
    <Section id="overview-today" title={t('admin.overview.today.title')}>
      {state.status === 'loading' ? (
        <LoadingSkeleton rows={2} rowHeight={72} shape="row" />
      ) : state.status === 'error' ? (
        <ErrorState
          error={state.error}
          onRetry={reload}
          messageKey="admin.overview.today.loadError"
        />
      ) : state.data.length === 0 ? (
        <EmptyState title={t('admin.overview.today.empty')} />
      ) : (
        <View className="gap-3" role="list">
          {state.data.map((item) => (
            <View
              key={item.id}
              role="listitem"
              className="bg-card border-divider gap-2 rounded-card border p-3"
            >
              <Link
                href={`/admin/schedule/${item.id}` as Href}
                className="text-primary font-sans-semibold"
              >
                {`${formatTime(item.startsAt, language, timeZone)} · ${classTitle(item, language)}`}
              </Link>
              <FillBar
                ratio={item.capacity > 0 ? item.bookedCount / item.capacity : 0}
                label={t('planning.fillLabel', {
                  booked: item.bookedCount,
                  capacity: item.capacity,
                })}
              />
              <Text numeric variant="muted">
                {t('planning.fillLabel', { booked: item.bookedCount, capacity: item.capacity })}
              </Text>
            </View>
          ))}
        </View>
      )}
    </Section>
  );
}

const SEVERITY_TEXT: Record<AttentionItem['severity'], string> = {
  critical: 'text-danger',
  warning: 'text-warning',
  info: 'text-muted',
};

type AttentionResult = { items: AttentionItem[]; failed: AttentionService[] };

function AttentionList({ owner }: { owner: boolean }) {
  const { t } = useTranslation();
  // A professor's studio list covers their own classes; the other two services are owner-only.
  const services = useMemo<AttentionService[]>(
    () => (owner ? ['studio', 'commerce', 'identity'] : ['studio']),
    [owner],
  );
  const load = useCallback(
    async (signal: AbortSignal): Promise<AttentionResult> => {
      const client = adminClient();
      const results = await Promise.allSettled(
        services.map((service) => client.listAttention(service, signal)),
      );
      const failed = services.filter((_, index) => results[index].status === 'rejected');
      const lists = results.flatMap((result) =>
        result.status === 'fulfilled' ? [result.value] : [],
      );
      return { items: mergeAttention(lists), failed };
    },
    [services],
  );
  const { state, reload } = useLoad<AttentionResult>(load);
  const allFailed = state.status === 'success' && state.data.failed.length === services.length;
  return (
    <Section id="overview-attention" title={t('admin.overview.attention.title')}>
      {state.status === 'loading' ? (
        <LoadingSkeleton rows={2} rowHeight={72} shape="row" />
      ) : state.status === 'error' || allFailed ? (
        <ErrorState
          error={state.status === 'error' ? state.error : undefined}
          onRetry={reload}
          messageKey="admin.overview.attention.loadError"
        />
      ) : (
        <>
          {state.data.failed.length > 0 ? (
            <View
              role="status"
              className="bg-card border-warning flex-row flex-wrap items-center gap-3 rounded-card border-l-4 p-3"
            >
              <Text className="flex-1">{t('admin.overview.attention.partial')}</Text>
              <Button variant="outline" size="sm" onPress={reload}>
                <Text>{t('common.retry')}</Text>
              </Button>
            </View>
          ) : null}
          {state.data.items.length === 0 ? (
            state.data.failed.length === 0 ? (
              <EmptyState title={t('admin.overview.attention.empty')} />
            ) : null
          ) : (
            <View className="gap-2" role="list">
              {state.data.items.map((item) => (
                <View
                  key={`${item.kind}-${item.target}`}
                  role="listitem"
                  className="bg-card border-divider rounded-card border p-3"
                >
                  <Link
                    href={item.target as Href}
                    className={cn('font-sans-semibold', SEVERITY_TEXT[item.severity])}
                  >
                    {t(`admin.overview.attention.kind.${item.kind}`, {
                      count: item.count,
                      defaultValue: item.label,
                    })}
                  </Link>
                </View>
              ))}
            </View>
          )}
        </>
      )}
    </Section>
  );
}

function OwnerFigures() {
  const { t } = useTranslation();
  const language = useLanguage();
  const { timeZone } = usePublicStudio();
  const today = studioLocalDate(new Date(), timeZone);
  const [kind, setKind] = useState<PeriodKind>('week');
  const [from, setFrom] = useState<string | null>(null);
  const [to, setTo] = useState<string | null>(null);
  const [applied, setApplied] = useState<StudioPeriod | null>(null);
  const [rangeError, setRangeError] = useState(false);

  const preset = useMemo(
    () => (kind === 'custom' ? null : studioPeriod(kind, new Date(), timeZone)),
    [kind, timeZone],
  );
  const period = kind === 'custom' ? applied : preset;

  const applyCustom = () => {
    try {
      if (!from || !to) throw new RangeError('incomplete');
      setApplied(studioPeriod('custom', new Date(), timeZone, { fromDate: from, toDate: to }));
      setRangeError(false);
    } catch {
      setRangeError(true);
    }
  };

  const options: Array<{ kind: PeriodKind; label: string }> = [
    { kind: 'week', label: t('admin.overview.period.week') },
    { kind: 'month', label: t('admin.overview.period.month') },
    { kind: 'custom', label: t('admin.overview.period.custom') },
  ];

  return (
    <Section id="overview-figures" title={t('admin.overview.figures.title')}>
      <View
        role="group"
        aria-label={t('admin.overview.period.label')}
        className="flex-row flex-wrap gap-2"
      >
        {options.map((option) => (
          <Button
            key={option.kind}
            variant={kind === option.kind ? 'default' : 'outline'}
            aria-pressed={kind === option.kind}
            onPress={() => setKind(option.kind)}
          >
            <Text>{option.label}</Text>
          </Button>
        ))}
      </View>
      {kind === 'custom' ? (
        <View className="gap-3">
          <View className="flex-row flex-wrap items-end gap-3">
            <View className="gap-1">
              <Label nativeID="overview-from">{t('admin.overview.period.from')}</Label>
              <DatePicker value={from} onChange={setFrom} today={today} labelId="overview-from" />
            </View>
            <View className="gap-1">
              <Label nativeID="overview-to">{t('admin.overview.period.to')}</Label>
              <DatePicker value={to} onChange={setTo} today={today} labelId="overview-to" />
            </View>
            <Button onPress={applyCustom}>
              <Text>{t('admin.overview.period.apply')}</Text>
            </Button>
          </View>
          {rangeError ? (
            <Text role="alert" className="text-danger">
              {t('admin.overview.period.invalid')}
            </Text>
          ) : null}
        </View>
      ) : null}
      {period ? (
        <>
          <Text variant="muted">{formatWeekRange(period.fromDate, period.toDate, language)}</Text>
          <Stats period={period} />
          <Finance period={period} />
        </>
      ) : null}
    </Section>
  );
}

function Tile({ label, value }: { label: string; value: string }) {
  return (
    <View className="bg-card border-divider min-w-40 flex-1 gap-1 rounded-card border p-3">
      <Text variant="muted">{label}</Text>
      <Text className="font-display text-2xl">{value}</Text>
    </View>
  );
}

function Stats({ period }: { period: StudioPeriod }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const load = useCallback(
    (signal: AbortSignal) => adminClient().getOperationalStats(period, signal),
    [period],
  );
  const { state, reload } = useLoad<OperationalStats>(load);
  if (state.status === 'loading') return <LoadingSkeleton rows={1} rowHeight={120} shape="row" />;
  if (state.status === 'error') {
    return (
      <ErrorState
        error={state.error}
        onRetry={reload}
        messageKey="admin.overview.stats.loadError"
      />
    );
  }
  const s = state.data;
  return (
    <View className="gap-3" role="region" aria-label={t('admin.overview.stats.title')}>
      <View className="flex-row flex-wrap gap-3">
        <Tile label={t('admin.overview.stats.bookings')} value={String(s.bookings)} />
        <Tile label={t('admin.overview.stats.cancellations')} value={String(s.cancellations)} />
        <Tile label={t('admin.overview.stats.offersMade')} value={String(s.waitlistOffersMade)} />
        <Tile
          label={t('admin.overview.stats.offersClaimed')}
          value={String(s.waitlistOffersClaimed)}
        />
      </View>
      <View className="gap-1">
        <Text>
          {t('admin.overview.stats.fillRate', { rate: formatPercent(s.averageFillRate, language) })}
        </Text>
        <FillBar ratio={s.averageFillRate} label={t('admin.overview.stats.fillRateLabel')} />
      </View>
    </View>
  );
}

function Finance({ period }: { period: StudioPeriod }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const load = useCallback(
    (signal: AbortSignal) => financeClient().getFinanceSummary(period, signal),
    [period],
  );
  const { state, reload } = useLoad<FinanceSummary>(load);
  if (state.status === 'loading') return <LoadingSkeleton rows={1} rowHeight={120} shape="row" />;
  if (state.status === 'error') {
    return (
      <ErrorState
        error={state.error}
        onRetry={reload}
        messageKey="admin.overview.finance.loadError"
      />
    );
  }
  const f = state.data;
  const money = (minor: number) => formatMoney(minor, f.currency, language);
  return (
    <View className="gap-3" role="region" aria-label={t('admin.overview.finance.title')}>
      <Text variant="h4">{t('admin.overview.finance.title')}</Text>
      <View className="flex-row flex-wrap gap-3">
        <Tile label={t('admin.overview.finance.gross')} value={money(f.grossMinor)} />
        <Tile label={t('admin.overview.finance.refunds')} value={money(f.refundsMinor)} />
        <Tile label={t('admin.overview.finance.net')} value={money(f.netMinor)} />
        <Tile label={t('admin.overview.finance.vat')} value={money(f.vatCollectedMinor)} />
        <Tile label={t('admin.overview.finance.passesSold')} value={String(f.passesSold)} />
      </View>
    </View>
  );
}
