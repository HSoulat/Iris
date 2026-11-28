/**
 * Class detail (feature 004, US3; contracts/ui-contract.md "Class detail"): the class facts in
 * the interface language and studio time, roster and attendance links, editing through the
 * scheduling form (date, start, duration and every other field, FR-020), the booked-students
 * confirmation step, and cancellation. A professor opening another teacher's class gets the
 * "not found or not assigned to you" state.
 *
 * US4: a **Dupliquer** link opens the form filled from this class. For a class of a series, a
 * badge names its place and rule, and edit, reschedule, and cancel first ask for the scope:
 * "this class only" keeps the single-class calls, "this and following" proposes a series change
 * or cancellation, shows the review, then confirms it.
 */
import {
  ApiError,
  instantToStudioWallTime,
  newIdempotencyKey,
  type AdminClass,
  type ChangeProposal,
  type ClassInput,
  type SeriesChangeProposal,
  type TeacherClient,
} from '@iris/api-client';
import { Link } from 'expo-router';
import { useLocalSearchParams } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { useSession } from '../../../../src/features/auth/current-user';
import { ConfirmDestructive } from '../../../../src/features/admin/confirm-destructive';
import { adminRoleOf } from '../../../../src/features/admin/menu';
import {
  ClassBadges,
  classTitle,
  teacherLabel,
  timeRange,
} from '../../../../src/features/planning/class-facts';
import { ClassForm, type FormUser } from '../../../../src/features/planning/class-form';
import {
  changedFields,
  toClassInput,
  toSeriesChanges,
  valuesFromClass,
} from '../../../../src/features/planning/class-form-model';
import { mondayOf } from '../../../../src/features/planning/date-time';
import { problemMessage } from '../../../../src/features/planning/problem-messages';
import { SeriesReview } from '../../../../src/features/planning/series-review';
import {
  SeriesScopeDialog,
  type SeriesScope,
} from '../../../../src/features/planning/series-scope-dialog';
import { usePublicStudio } from '../../../../src/features/public-catalog/studio-context';
import { teacherClient, useTeacherResource } from '../../../../src/features/teacher/api';
import { formatDate, formatTime, formatWeekday } from '../../../../src/i18n/format';
import { useLanguage } from '../../../../src/preferences/language';
import { Button } from '../../../../src/ui/button';
import { Label } from '../../../../src/ui/label';
import { PageHeader } from '../../../../src/ui/page-header';
import { EmptyState, ErrorState, LoadingSkeleton } from '../../../../src/ui/states';
import { Text } from '../../../../src/ui/text';
import { Textarea } from '../../../../src/ui/textarea';
import { useToast } from '../../../../src/ui/toast';

export default function ClassDetailScreen() {
  const { classId } = useLocalSearchParams<{ classId: string }>();
  const { t } = useTranslation();
  const load = useCallback(
    (client: TeacherClient, signal: AbortSignal) =>
      client.getAdminClass(classId, signal).catch((error: unknown) => {
        // Unknown or not assigned: the "not found or not assigned to you" state, no data shown.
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
  return <ClassDetail item={state.data} reload={reload} />;
}

function ClassDetail({ item, reload }: { item: AdminClass; reload: () => void }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const toast = useToast();
  const session = useSession();
  const { timeZone, currency } = usePublicStudio();
  const [editing, setEditing] = useState(false);
  const [proposal, setProposal] = useState<ChangeProposal | null>(null);
  const [stale, setStale] = useState(false);
  const [reason, setReason] = useState('');
  const [cancelKey] = useState(newIdempotencyKey);
  const [seriesCancelKey] = useState(newIdempotencyKey);
  // Which action the scope dialog was opened for, and the scope chosen for the edit.
  const [scopeFor, setScopeFor] = useState<'edit' | 'cancel' | null>(null);
  const [following, setFollowing] = useState(false);
  const [seriesProposal, setSeriesProposal] = useState<SeriesChangeProposal | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);

  const user = useMemo<FormUser | null>(() => {
    if (session.status !== 'signed-in') return null;
    const role = adminRoleOf(session.user.roles);
    return role ? { id: session.user.id, displayName: session.user.displayName, role } : null;
  }, [session]);
  const context = { timeZone, currency };
  const initial = useMemo(
    () => valuesFromClass(item, { timeZone, currency }),
    [item, timeZone, currency],
  );
  const { start, end } = timeRange(item, language, timeZone);
  const day = instantToStudioWallTime(item.startsAt, timeZone).date;
  const seriesId = item.seriesId;
  const inSeries = Boolean(seriesId && item.seriesPosition && item.seriesSize);
  const followingCount = inSeries
    ? Math.max((item.seriesSize ?? 0) - (item.seriesPosition ?? 0) + 1, 1)
    : 1;

  /** A 412 asks to reload; other problems are translated, never the server's English. */
  const fail = (error: unknown) => {
    if (error instanceof ApiError && error.status === 412) {
      setStale(true);
      return;
    }
    console.warn('[iris] class detail', error);
    setProblem(problemMessage(error, t).message);
  };

  const save = async (input: ClassInput) => {
    const changes = changedFields(toClassInput(initial, context), input);
    if (Object.keys(changes).length === 0) {
      setEditing(false);
      return;
    }
    try {
      if (following && seriesId) {
        setSeriesProposal(
          await teacherClient().proposeSeriesChange(
            seriesId,
            item.id,
            item.version,
            toSeriesChanges(changes, input, timeZone),
          ),
        );
        return;
      }
      const result = await teacherClient().updateClass(item.id, item.version, changes);
      if ('affectedBookingCount' in result) {
        setProposal(result);
      } else {
        toast.show({ title: t('planning.detail.updated'), tone: 'success' });
        setEditing(false);
        reload();
      }
    } catch (error: unknown) {
      if (error instanceof ApiError && error.status === 412) {
        setStale(true);
        return;
      }
      throw error; // the form places field problems
    }
  };

  const run = async (action: () => Promise<unknown>, done: string) => {
    setProblem(null);
    setBusy(true);
    try {
      await action();
      toast.show({ title: done, tone: 'success' });
      setProposal(null);
      setSeriesProposal(null);
      setEditing(false);
      setFollowing(false);
      reload();
    } catch (error: unknown) {
      fail(error);
    } finally {
      setBusy(false);
    }
  };

  const cancelOnly = () =>
    run(
      () => teacherClient().cancelClass(item.id, reason.trim(), cancelKey),
      t('planning.detail.cancelled'),
    );

  const chooseScope = (scope: SeriesScope) => {
    const action = scopeFor;
    setScopeFor(null);
    if (action === 'edit') {
      setFollowing(scope === 'following');
      setEditing(true);
    } else if (action === 'cancel' && scope === 'only') {
      setConfirmCancel(true);
    } else if (action === 'cancel' && seriesId) {
      void (async () => {
        setProblem(null);
        setBusy(true);
        try {
          setSeriesProposal(
            await teacherClient().proposeSeriesCancel(
              seriesId,
              item.id,
              item.version,
              reason.trim(),
              seriesCancelKey,
            ),
          );
        } catch (error: unknown) {
          fail(error);
        } finally {
          setBusy(false);
        }
      })();
    }
  };

  return (
    <View className="gap-6">
      <Link
        href={{ pathname: '/admin/schedule', params: { week: mondayOf(day) } }}
        className="text-primary"
      >
        {t('planning.detail.back')}
      </Link>
      <PageHeader
        title={classTitle(item, language)}
        description={t('planning.detail.when', {
          date: formatDate(item.startsAt, language, timeZone),
          start,
          end,
        })}
        focusableTitle
      />
      <View className="bg-card border-divider gap-3 rounded-card border p-4">
        <Text className="text-muted">{teacherLabel(item, t)}</Text>
        <ClassBadges item={item} language={language} t={t} />
        {inSeries ? (
          <Text numeric testID="series-badge" className="text-muted">
            {t('planning.detail.seriesBadge', {
              position: item.seriesPosition,
              size: item.seriesSize,
              weekday: formatWeekday(item.startsAt, language, timeZone),
              time: formatTime(item.startsAt, language, timeZone),
            })}
          </Text>
        ) : null}
        <Text numeric>
          {t('planning.fillLabel', { booked: item.bookedCount, capacity: item.capacity })}
        </Text>
        <View className="flex-row flex-wrap gap-4">
          <Link
            href={{ pathname: '/admin/schedule/new', params: { from: item.id } }}
            className="text-primary"
            accessibilityLabel={t('planning.duplicate.actionLabel', {
              title: classTitle(item, language),
            })}
          >
            {t('planning.duplicate.action')}
          </Link>
          <Link href={`/admin/rosters/${item.id}`} className="text-primary">
            {t('planning.detail.roster')}
          </Link>
          <Link href={`/admin/rosters/${item.id}/attendance`} className="text-primary">
            {t('planning.detail.attendance')}
          </Link>
        </View>
      </View>

      {stale ? (
        <View
          className="bg-card border-warning flex-row flex-wrap items-center gap-3 rounded-card border-l-4 p-4"
          role="alert"
        >
          <Text className="flex-1">{t('planning.detail.stale')}</Text>
          <Button
            variant="outline"
            onPress={() => {
              setStale(false);
              setProposal(null);
              setSeriesProposal(null);
              reload();
            }}
          >
            <Text>{t('planning.detail.reload')}</Text>
          </Button>
        </View>
      ) : null}
      {problem ? (
        <Text role="alert" className="text-danger">
          {problem}
        </Text>
      ) : null}

      {item.status === 'scheduled' && user ? (
        <View className="bg-card border-divider gap-4 rounded-card border p-4">
          {editing ? (
            <>
              <Text variant="h3">
                {following
                  ? t('planning.detail.editSeriesHeading', { count: followingCount })
                  : t('planning.detail.editHeading')}
              </Text>
              <ClassForm
                user={user}
                timeZone={timeZone}
                currency={currency}
                initial={initial}
                excludeClassId={item.id}
                onSubmit={save}
                submitLabel={t('planning.detail.save')}
                onCancel={() => {
                  setEditing(false);
                  setFollowing(false);
                  setProposal(null);
                  setSeriesProposal(null);
                }}
              />
            </>
          ) : (
            <Button
              variant="outline"
              className="self-start"
              onPress={() => (inSeries ? setScopeFor('edit') : setEditing(true))}
            >
              <Text>{t('planning.detail.edit')}</Text>
            </Button>
          )}
          {proposal ? (
            <View className="border-warning gap-3 rounded-card border-l-4 p-4" role="status">
              <Text>{t('planning.detail.proposal', { count: proposal.affectedBookingCount })}</Text>
              <View className="flex-row flex-wrap gap-3">
                <Button
                  disabled={busy}
                  onPress={() =>
                    run(
                      () => teacherClient().confirmChange(item.id, proposal.id),
                      t('planning.detail.updated'),
                    )
                  }
                >
                  <Text>{t('planning.detail.confirmNotify')}</Text>
                </Button>
                <Button variant="outline" onPress={() => setProposal(null)}>
                  <Text>{t('planning.detail.discard')}</Text>
                </Button>
              </View>
            </View>
          ) : null}
          {seriesProposal && seriesProposal.kind === 'change' && seriesId ? (
            <SeriesReview
              proposal={seriesProposal}
              timeZone={timeZone}
              busy={busy}
              onConfirm={() =>
                run(
                  () => teacherClient().confirmSeriesProposal(seriesId, seriesProposal.id),
                  t('planning.seriesReview.applied'),
                )
              }
              onDiscard={() => setSeriesProposal(null)}
            />
          ) : null}
        </View>
      ) : null}

      {item.status === 'scheduled' ? (
        <View className="bg-card border-divider gap-3 rounded-card border p-4">
          <Text variant="h3">{t('planning.detail.cancelHeading')}</Text>
          <Text>{t('planning.detail.cancelBody')}</Text>
          <Label nativeID="cancel-reason">{t('planning.detail.reason')}</Label>
          <Textarea
            aria-labelledby="cancel-reason"
            maxLength={500}
            value={reason}
            onChangeText={setReason}
          />
          <Button
            variant="destructive"
            className="self-start"
            disabled={!reason.trim() || busy}
            onPress={() => (inSeries ? setScopeFor('cancel') : setConfirmCancel(true))}
          >
            <Text>{t('planning.detail.cancelConfirm')}</Text>
          </Button>
          {seriesProposal && seriesProposal.kind === 'cancel' && seriesId ? (
            <SeriesReview
              proposal={seriesProposal}
              timeZone={timeZone}
              busy={busy}
              onConfirm={() =>
                run(
                  () => teacherClient().confirmSeriesProposal(seriesId, seriesProposal.id),
                  t('planning.seriesReview.cancelled'),
                )
              }
              onDiscard={() => setSeriesProposal(null)}
            />
          ) : null}
        </View>
      ) : null}

      <ConfirmDestructive
        open={confirmCancel}
        onOpenChange={setConfirmCancel}
        title={t('planning.detail.cancelConfirmTitle', { title: classTitle(item, language) })}
        consequences={[
          item.bookedCount > 0
            ? t('planning.detail.cancelEffectBooked', { count: item.bookedCount })
            : t('planning.detail.cancelEffectNone'),
          t('planning.detail.cancelEffectFinal'),
        ]}
        confirmLabel={t('planning.detail.cancelDialogConfirm')}
        onConfirm={() => {
          setConfirmCancel(false);
          return cancelOnly();
        }}
      />

      <SeriesScopeDialog
        open={scopeFor !== null}
        followingCount={followingCount}
        onChoose={chooseScope}
        onClose={() => setScopeFor(null)}
      />
    </View>
  );
}
