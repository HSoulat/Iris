import { Navigator, Redirect, Slot, useGlobalSearchParams, usePathname } from 'expo-router';

import { useSession } from '../../src/features/auth/current-user';
import { returnToFor } from '../../src/features/auth/return-to';
import { AGREEMENT_ROUTE } from '../../src/features/privacy/agreement-gate';
import { PublicShell } from '../../src/features/public-catalog/public-shell';

/**
 * Student screens keep the public header, where the personal menu lives (FR-016). A visitor
 * who is not signed in (or whose session expired mid-booking) goes to sign-in and comes back
 * to the same screen, query included, afterwards (FR-015). A student who owes the current
 * end-user agreement is sent to `/agreement` from every route (FR-063).
 */
function StudentShell() {
  const session = useSession();
  const pathname = usePathname();
  const params = useGlobalSearchParams<Record<string, string>>();
  if (session.status === 'signed-out') {
    return (
      <Redirect
        href={{ pathname: '/sign-in', params: { returnTo: returnToFor(pathname, params) } }}
      />
    );
  }
  // FR-063: until the current agreement is accepted, every student route leads to /agreement.
  if (
    session.status === 'signed-in' &&
    session.user.agreementAcceptanceRequired &&
    pathname !== AGREEMENT_ROUTE
  ) {
    return <Redirect href={AGREEMENT_ROUTE} />;
  }
  return (
    <PublicShell>
      <Slot />
    </PublicShell>
  );
}

/**
 * The `Navigator` stays mounted whatever the shell renders: a navigator that unmounts (for a
 * redirect) loses the requested route, and the address falls back to the group's first screen
 * before the redirect has read it.
 */
export default function StudentLayout() {
  return (
    <Navigator>
      <StudentShell />
    </Navigator>
  );
}
