/**
 * My account (FR-016): profile, interface preferences (appearance on this device, language
 * saved to the account for emails, FR-048), and sign-out. Privacy tools (download my data,
 * delete my account, not offered to owners and professors) link from here (FR-059, FR-060, FR-062).
 */
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { StudentPage, StudentStack } from '../../../src/features/account/student-page';
import { clearSession, useSession } from '../../../src/features/auth/current-user';
import { signOut } from '../../../src/features/auth/session';
import { AppearanceControl, LanguageSwitch } from '../../../src/preferences/controls';
import { Button } from '../../../src/ui/button';
import { Text } from '../../../src/ui/text';
import { usePublicPageLoading } from '../../../src/features/public-catalog/page-loading';

export default function AccountScreen() {
  usePublicPageLoading(false);
  const { t } = useTranslation();
  const session = useSession();
  if (session.status !== 'signed-in') return null;
  const { user } = session;
  const isStaff = user.roles.includes('owner') || user.roles.includes('professor');
  return (
    <StudentPage title={t('account.title')}>
      <StudentStack>
        <View className="bg-card border-divider gap-1 rounded-card border p-4 md:p-6">
          <Text className="font-sans-semibold text-lg">{user.displayName}</Text>
          <Text className="text-muted">{user.email}</Text>
          <Button
            variant="outline"
            size="touch"
            className="mt-2 self-start"
            onPress={() => router.push('/account/profile')}
          >
            <Text>{t('profile.editLink')}</Text>
          </Button>
        </View>
        <View className="bg-card border-divider gap-4 rounded-card border p-4 md:p-6">
          <Text variant="h3">{t('account.preferences')}</Text>
          <View className="flex-row flex-wrap items-center gap-3">
            <Text className="w-32">{t('appearance.label')}</Text>
            <AppearanceControl />
          </View>
          <View className="flex-row flex-wrap items-center gap-3">
            <Text className="w-32">{t('language.label')}</Text>
            <LanguageSwitch />
          </View>
          <Text variant="muted" className="max-w-prose">
            {t('account.languageNote')}
          </Text>
        </View>
        <View className="bg-card border-divider gap-3 rounded-card border p-4 md:p-6">
          <Text variant="h3">{t('privacy.account.heading')}</Text>
          <View className="flex-row flex-wrap gap-3">
            <Button variant="outline" onPress={() => router.push('/account/notifications')}>
              <Text>{t('admin.account.openNotifications')}</Text>
            </Button>
            <Button variant="outline" onPress={() => router.push('/account/data')}>
              <Text>{t('privacy.account.data')}</Text>
            </Button>
            {isStaff ? null : (
              <Button variant="outline" onPress={() => router.push('/account/delete')}>
                <Text>{t('privacy.account.delete')}</Text>
              </Button>
            )}
          </View>
          {isStaff ? <Text variant="muted">{t('privacy.delete.staff')}</Text> : null}
        </View>
      </StudentStack>
      <Button
        variant="outline"
        className="self-start"
        onPress={async () => {
          await signOut();
          clearSession();
          router.replace('/');
        }}
      >
        <Text>{t('menu.signOut')}</Text>
      </Button>
    </StudentPage>
  );
}
