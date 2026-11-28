/**
 * "Mon profil de professeur" (FR-029, T113): a professor edits only their own teacher
 * profile. The owner edits every profile under the team list instead; the server enforces
 * the same limit (T115).
 */
import { router, type Href } from 'expo-router';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { Button } from '../../ui/button';
import { Text } from '../../ui/text';
import { AdminPage } from '../admin/page';
import { useSession } from '../auth/current-user';
import { TeacherProfiles } from './teacher-profiles';

export function OwnProfileScreen() {
  const { t } = useTranslation();
  const session = useSession();
  const user = session.status === 'signed-in' ? session.user : null;
  const own = useMemo(() => (user ? { id: user.id, name: user.displayName } : null), [user]);
  if (!own) return null;
  return (
    <AdminPage title={t('admin.menu.teacherProfile')}>
      <Text variant="muted">{t('profile.identity.publicNameElsewhere')}</Text>
      <Button
        variant="link"
        size="touch"
        className="self-start"
        onPress={() => router.push('/admin/account/profile' as Href)}
      >
        <Text>{t('profile.identity.publicNameLink')}</Text>
      </Button>
      <TeacherProfiles own={own} />
    </AdminPage>
  );
}
