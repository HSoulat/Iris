/**
 * Notification preferences (FR-016): one email and one push switch per category. Each switch
 * saves on its own; the professor booking email (`teaching`/`email`) is mandatory and stays on.
 * Students see only the categories that concern them.
 */
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import type { NotificationPreference, StudentClient } from '@iris/api-client';

import { StudentPage, StudentStack } from '../../../src/features/account/student-page';
import { useSession } from '../../../src/features/auth/current-user';
import { studentClient } from '../../../src/features/bookings/api';
import { useStudentResource } from '../../../src/features/bookings/use-bookings';
import { ErrorState, LoadingSkeleton } from '../../../src/ui/states';
import { Switch } from '../../../src/ui/switch';
import { Text } from '../../../src/ui/text';
import { usePublicPageLoading } from '../../../src/features/public-catalog/page-loading';

const STUDENT_CATEGORIES = ['bookings', 'waitlist', 'payments'];
const CHANNELS: NotificationPreference['channel'][] = ['email', 'push'];

function isMandatory(category: string, channel: NotificationPreference['channel']): boolean {
  return category === 'teaching' && channel === 'email';
}

export default function NotificationPreferencesScreen() {
  const { t } = useTranslation();
  const session = useSession();
  const teaches =
    session.status === 'signed-in' &&
    (session.user.roles.includes('owner') || session.user.roles.includes('professor'));
  const categories = teaches ? [...STUDENT_CATEGORIES, 'teaching'] : STUDENT_CATEGORIES;
  const load = useCallback(
    async (client: StudentClient, signal: AbortSignal) =>
      (await client.getNotificationPreferences(signal)).preferences,
    [],
  );
  const { state, reload } = useStudentResource(load);
  usePublicPageLoading(state.status === 'loading');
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
    <StudentPage title={t('notificationPrefs.title')} description={t('notificationPrefs.intro')}>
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
        <StudentStack>
          {categories.map((category) => (
            <View
              key={category}
              className="bg-card border-divider gap-3 rounded-card border p-4 md:p-6"
            >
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
          ))}
        </StudentStack>
      )}
    </StudentPage>
  );
}
