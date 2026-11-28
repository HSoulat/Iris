import { useLocalSearchParams } from 'expo-router';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, View, type ViewStyle } from 'react-native';

import { AttendanceList } from '../../../../../src/features/attendance/attendance-list';
import { useAttendance } from '../../../../../src/features/attendance/use-attendance';
import { useUnsavedChangesGuard } from '../../../../../src/features/admin/form';
import { AdminAlert, AdminPage } from '../../../../../src/features/admin/page';
import { usePublicStudio } from '../../../../../src/features/public-catalog/studio-context';
import { formatDateTime } from '../../../../../src/i18n/format';
import { useLanguage } from '../../../../../src/preferences/language';
import { Button } from '../../../../../src/ui/button';
import { DismissibleNotice } from '../../../../../src/ui/dismissible-notice';
import { EmptyState, ErrorState, LoadingSkeleton } from '../../../../../src/ui/states';
import { Text } from '../../../../../src/ui/text';
import { useToast } from '../../../../../src/ui/toast';

/** Keeps Save in view while a long list scrolls (web); native lays it out below the list. */
const STICKY: ViewStyle | undefined =
  Platform.OS === 'web' ? ({ position: 'sticky', bottom: 0 } as unknown as ViewStyle) : undefined;

/**
 * The merged class list (feature 012): booking and payment status, check boxes while attendance
 * is open, saved presence as text otherwise, bulk actions with Undo and one Save (007 US1).
 * No automatic reload: it would throw away unsaved ticks (012 research R2).
 */
export default function ClassListScreen() {
  const { classId } = useLocalSearchParams<{ classId: string }>();
  const { t } = useTranslation();
  const language = useLanguage();
  const { timeZone } = usePublicStudio();
  const a = useAttendance(classId);
  useUnsavedChangesGuard(a.changedCount > 0);

  const klass = a.klass;
  const owner = klass !== null && klass.attendanceEditableUntil === null;
  const readOnly = klass?.readOnlyReason != null;
  const readOnlyMessage = !klass
    ? null
    : klass.readOnlyReason === 'cancelled'
      ? t('admin.attendance.readOnly.cancelled')
      : klass.readOnlyReason === 'not_started'
        ? t('admin.attendance.readOnly.notStarted', {
            start: formatDateTime(klass.attendanceOpensAt ?? klass.startsAt, language, timeZone),
          })
        : klass.readOnlyReason === 'window_closed' && klass.attendanceEditableUntil
          ? t('admin.attendance.readOnly.windowClosed', {
              end: formatDateTime(klass.attendanceEditableUntil, language, timeZone),
            })
          : null;

  const notice = a.notice;
  const toast = useToast();
  // Success results are toasts (FR-070a); skipped rows, partial failure and conflicts stay inline.
  useEffect(() => {
    if (notice?.kind === 'saved') {
      toast.show({
        tone: 'success',
        title: t('admin.attendance.saved.title'),
        description: t('admin.attendance.saved.description', {
          present: notice.present,
          absent: notice.absent,
        }),
      });
    } else if (notice?.kind === 'cleared') {
      toast.show({ tone: 'success', title: t('admin.attendance.clearedToast') });
    }
  }, [notice]);
  const alertMessage =
    notice?.kind === 'error'
      ? notice.message
      : notice?.kind === 'partial'
        ? t('admin.attendance.partialFailure', {
            recorded: notice.recorded,
            remaining: notice.remaining,
          })
        : null;

  return (
    <AdminPage title={t('admin.classList.title')} nested>
      {a.state.status === 'loading' ? (
        <LoadingSkeleton rows={3} />
      ) : a.state.status === 'error' ? (
        <ErrorState
          error={a.state.error}
          onRetry={a.reload}
          messageKey="admin.attendance.loadError"
        />
      ) : (
        <>
          {readOnlyMessage ? (
            <Text role="status" className="font-sans-semibold">
              {readOnlyMessage}
            </Text>
          ) : null}
          <AdminAlert message={alertMessage} />
          {notice?.kind === 'conflict' ? (
            <View role="alert" className="gap-2">
              <Text className="text-danger">{t('admin.attendance.conflict.message')}</Text>
              <Button variant="outline" className="self-start" onPress={a.reload}>
                <Text>{t('admin.attendance.conflict.reload')}</Text>
              </Button>
            </View>
          ) : null}
          {notice?.kind === 'skipped' ? (
            <DismissibleNotice
              title={t('admin.attendance.skipped.title', {
                recorded: notice.recorded,
                skipped: notice.items.length,
              })}
              lines={notice.items.map((item) =>
                t('admin.attendance.skipped.row', {
                  name: item.name,
                  reason: t(`admin.attendance.skipped.reason.${item.reason}`),
                }),
              )}
              closeLabel={t('admin.attendance.skipped.dismiss')}
              onClose={a.dismissNotice}
            />
          ) : null}
          {a.rows.length === 0 ? (
            <EmptyState title={t('admin.attendance.empty')} />
          ) : (
            <>
              <View className="flex-row flex-wrap items-center gap-2">
                {readOnly ? null : (
                  <>
                    <Text role="status" className="font-sans-semibold">
                      {t('admin.attendance.counter', { present: a.present, total: a.total })}
                    </Text>
                    <Button variant="outline" onPress={a.tickAll}>
                      <Text>{t('admin.attendance.tickAll')}</Text>
                    </Button>
                    <Button variant="outline" onPress={a.clearAll}>
                      <Text>{t('admin.attendance.clearAll')}</Text>
                    </Button>
                    {a.canUndo ? (
                      <Button variant="link" onPress={a.undo}>
                        <Text>{t('admin.attendance.undo')}</Text>
                      </Button>
                    ) : null}
                  </>
                )}
                <Button variant="outline" onPress={() => void a.reload()}>
                  <Text>{t('admin.attendance.reload')}</Text>
                </Button>
              </View>
              <AttendanceList
                classId={classId}
                rows={a.rows}
                readOnly={readOnly}
                canClear={owner && !readOnly}
                onToggle={a.toggle}
                onClear={a.clearMark}
              />
              {readOnly ? null : (
                <View style={STICKY} className="bg-surface border-divider border-t py-3">
                  <Button
                    className="self-start"
                    disabled={a.saving || a.changedCount === 0}
                    onPress={a.save}
                  >
                    <Text>
                      {a.saving ? t('admin.attendance.saving') : t('admin.attendance.save')}
                    </Text>
                  </Button>
                </View>
              )}
            </>
          )}
        </>
      )}
    </AdminPage>
  );
}
