import { Slot } from 'expo-router';

import { PublicShell } from '../../src/features/public-catalog/public-shell';

/** Every public screen shares the header and footer (FR-007, FR-008). */
export default function PublicLayout() {
  return (
    <PublicShell>
      <Slot />
    </PublicShell>
  );
}
