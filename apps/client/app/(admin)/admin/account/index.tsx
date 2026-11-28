import { router, type Href } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { AdminCard, AdminPage } from '../../../../src/features/admin/page';
import { clearSession, useSession } from '../../../../src/features/auth/current-user';
import { signOut } from '../../../../src/features/auth/session';
import { AppearanceControl, LanguageSwitch } from '../../../../src/preferences/controls';
import { Button } from '../../../../src/ui/button';
import { Text } from '../../../../src/ui/text';
import { AdminNotificationPreferences } from './notification-preferences';

/**
 * Admin My account (FR-016, FR-037): profile, notification preferences, the appearance
 * (Light / Dark / Automatic) and language controls, and sign-out. These are personal
 * preferences for this device and account; no admin screen offers colour, font, or theme
 * customisation (FR-045), which the owner edits through the studio appearance settings only.
 */
export default function AdminAccountScreen() {
  const { t } = useTranslation();
  const session = useSession();
  if (session.status !== 'signed-in') return null;
  const { user } = session;
  const role = user.roles.includes('owner') ? 'owner' : 'professor';
  return (
    <AdminPage title={t('admin.menu.account')}>
      <AdminCard title={t('admin.account.profile')}>
        <Text className="font-sans-semibold text-lg">{user.displayName}</Text>
        <Text className="text-muted">{user.email}</Text>
        <Text variant="muted">
          {t('admin.account.roleLine', { role: t(`admin.account.${role}`) })}
        </Text>
        <Button
          variant="outline"
          size="touch"
          className="mt-2 self-start"
          onPress={() => router.push('/admin/account/profile' as Href)}
        >
          <Text>{t('profile.editLink')}</Text>
        </Button>
      </AdminCard>
      <AdminNotificationPreferences nested />
      <AdminCard title={t('account.preferences')}>
        <View className="flex-row flex-wrap items-center gap-3">
          <Text className="w-32">{t('appearance.label')}</Text>
          <AppearanceControl />
        </View>
        <View className="flex-row flex-wrap items-center gap-3">
          <Text className="w-32">{t('language.label')}</Text>
          <LanguageSwitch />
        </View>
        <Text variant="muted">{t('account.languageNote')}</Text>
      </AdminCard>
      <Button
        variant="outline"
        className="self-start"
        onPress={async () => {
          await signOut();
          // Leave first: the admin layout reads a vanished session as "access ended".
          router.replace('/');
          clearSession();
        }}
      >
        <Text>{t('menu.signOut')}</Text>
      </Button>
    </AdminPage>
  );
}
