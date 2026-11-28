import { Redirect, type Href } from 'expo-router';

import { adminRoleOf } from '../../../../src/features/admin/menu';
import { useSession } from '../../../../src/features/auth/current-user';

/** Old address of the studio profile (T113): owners now edit it in Content, professors in their own profile. */
export default function StudioProfileRedirect() {
  const session = useSession();
  if (session.status !== 'signed-in') return null;
  const target = adminRoleOf(session.user.roles) === 'owner' ? '/admin/content' : '/admin/profile';
  return <Redirect href={target as Href} />;
}
