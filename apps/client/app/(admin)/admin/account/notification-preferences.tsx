/**
 * Notification preferences inside the admin My account (FR-048): the same switches and the same
 * `GET/PUT /notification-preferences` API as the student screen, without leaving the admin shell.
 * Staff always teach, so the `teaching` category is shown and its email switch stays locked on.
 */
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import type { NotificationPreference, StudentClient } from '@iris/api-client';

import { AdminCard, AdminPage } from '../../../../src/features/admin/page';
import { studentClient } from '../../../../src/features/bookings/api';
import { useStudentResource } from '../../../../src/features/bookings/use-bookings';
import { ErrorState, LoadingSkeleton } from '../../../../src/ui/states';
import { Switch } from '../../../../src/ui/switch';
import { Text } from '../../../../src/ui/text';

const CATEGORIES = ['bookings', 'waitlist', 'payments', 'teaching'];
const CHANNELS: NotificationPreference['channel'][] = ['email', 'push'];

function isMandatory(category: string, channel: NotificationPreference['channel']): boolean {
  return category === 'teaching' && channel === 'email';
}

/** `nested`: embedded in My account (h2); otherwise the standalone route with its own h1. */
export function AdminNotificationPreferences({ nested = false }: { nested?: boolean }) {
  const { t } = useTranslation();
  const load = useCallback(
    async (client: StudentClient, signal: AbortSignal) =>
      (await client.getNotificationPreferences(signal)).preferences,
    [],
  );
  const { state, reload } = useStudentResource(load);
  const [saved, setSaved] = useState<NotificationPreference[] | null>(null);
  const [failed, setFailed] = useState(false);
  const preferences = saved ?? (state.status === 'success' ? state.data : []);

  const toggle = async (
    category: string,
    channel: NotificationPreference['channel'],
    enabled: boolean,
  ) => {
    setFailed(false);
    try {
      const next = await studentClient().updateNotificationPreferences([
        { category, channel, enabled },
      ]);
      setSaved(next.preferences);
    } catch (error) {
      console.warn('[iris] notification preference not saved', error);
      setFailed(true);
    }
  };

  return (
    <AdminPage title={t('account.staff.notifications.title')} nested={nested}>
      <AdminCard>
        <Text variant="muted">{t('account.staff.notifications.intro')}</Text>
        {failed ? (
          <Text role="alert" className="text-danger">
            {t('notificationPrefs.failed')}
          </Text>
        ) : null}
        {state.status === 'loading' ? (
          <LoadingSkeleton count={3} shape="row" />
        ) : state.status === 'error' ? (
          <ErrorState error={state.error} onRetry={reload} />
        ) : (
          CATEGORIES.map((category) => (
            <View key={category} className="gap-2">
              <Text variant="h4">{t(`notificationPrefs.category.${category}`)}</Text>
              {CHANNELS.map((channel) => {
                const mandatory = isMandatory(category, channel);
                const enabled =
                  mandatory ||
                  (preferences.find((p) => p.category === category && p.channel === channel)
                    ?.enabled ??
                    true);
                const label = t(`notificationPrefs.channel.${channel}`);
                return (
                  <View key={channel} className="flex-row items-center justify-between gap-4">
                    <View className="flex-1">
                      <Text>{label}</Text>
                      {mandatory ? (
                        <Text className="text-muted">{t('notificationPrefs.mandatory')}</Text>
                      ) : null}
                    </View>
                    <Switch
                      checked={enabled}
                      disabled={mandatory}
                      onCheckedChange={(value) => toggle(category, channel, value)}
                      accessibilityLabel={t('notificationPrefs.switchLabel', {
                        category: t(`notificationPrefs.category.${category}`),
                        channel: label,
                      })}
                    />
                  </View>
                );
              })}
            </View>
          ))
        )}
      </AdminCard>
    </AdminPage>
  );
}

export default function AdminNotificationPreferencesRoute() {
  return <AdminNotificationPreferences />;
}
