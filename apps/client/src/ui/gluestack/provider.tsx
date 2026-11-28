/**
 * Provider for the gluestack overlay hooks (used by the action sheet). The CLI template also sets
 * the colour scheme through NativeWind's `useColorScheme`; Iris does not: the theme is driven by
 * Uniwind and `src/preferences/appearance.ts`. The gluestack toast provider was removed in T146
 * together with the toast; `src/ui/toast.tsx` is the toast.
 */
import { OverlayProvider } from '@gluestack-ui/core/overlay/creator';
import type { ReactNode } from 'react';

export function GluestackProvider({ children }: { children?: ReactNode }) {
  return <OverlayProvider>{children}</OverlayProvider>;
}
