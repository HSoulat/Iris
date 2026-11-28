/**
 * The admin area after access ended (feature 002, T115; spec edge case): a professor whose access
 * was revoked while they were signed in sees that it has ended on their next action, and is
 * signed out. A session that merely expired lands here too, so the message also offers to sign
 * in again.
 */
import { router } from 'expo-router';
import Lock from 'lucide-react-native/icons/lock';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { Button } from '../../ui/button';
import { Icon } from '../../ui/icon';
import { Text } from '../../ui/text';
import { clearSession } from '../auth/current-user';
import { signOut } from '../auth/session';

export function AccessEnded() {
  const { t } = useTranslation();
  useEffect(() => {
    // Sign out on the server too (best effort), then forget the session here.
    void signOut().finally(clearSession);
  }, []);
  return (
    <View
      className="bg-card border-divider mx-auto w-full max-w-xl items-center gap-4 rounded-card border p-8"
      role="alert"
    >
      <Icon as={Lock} className="text-muted size-8" />
      <Text variant="h3" className="text-center">
        {t('admin.access.endedTitle')}
      </Text>
      <Text className="text-muted text-center">{t('admin.access.endedBody')}</Text>
      <View className="flex-row flex-wrap justify-center gap-3">
        <Button onPress={() => router.replace('/sign-in')}>
          <Text>{t('admin.access.signInAgain')}</Text>
        </Button>
        <Button variant="outline" onPress={() => router.replace('/')}>
          <Text>{t('admin.access.endedHome')}</Text>
        </Button>
      </View>
    </View>
  );
}
