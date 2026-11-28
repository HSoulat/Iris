import { Slot } from 'expo-router';

import { PublicShell } from '../../src/features/public-catalog/public-shell';

/** Sign-in and registration keep the public header and footer. */
export default function AuthLayout() {
  return (
    <PublicShell>
      <Slot />
    </PublicShell>
  );
}
