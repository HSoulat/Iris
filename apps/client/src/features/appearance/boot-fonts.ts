/**
 * Wait for the bundled fonts within the page-load budget (FR-075). On web the families are
 * requested through `document.fonts.load()`; on timeout `html.iris-system-font` switches the
 * page to the system font stack for the rest of the visit, and a late arrival changes nothing.
 */
import { Platform } from 'react-native';

import { remainingBootBudget } from './boot-budget';

/** Family names declared by `@font-face` and `--font-*` in global.css. */
export const FONT_FAMILIES = [
  'CormorantGaramond-SemiBold',
  'SourceSans3-Regular',
  'SourceSans3-SemiBold',
] as const;

export const SYSTEM_FONT_CLASS = 'iris-system-font';

/**
 * Resolves `true` when every font is ready, `false` when the budget ran out first.
 * `load` replaces the web loader (native passes `expo-font`'s `loadAsync`).
 */
export async function waitForFonts(load?: () => Promise<unknown>): Promise<boolean> {
  const loader = load ?? webLoader();
  if (!loader) return true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), remainingBootBudget());
  });
  try {
    const loaded = loader().then(
      () => true as const,
      () => false as const,
    );
    const ready = await Promise.race([loaded, timeout]);
    if (!ready && Platform.OS === 'web' && typeof document !== 'undefined') {
      document.documentElement.classList.add(SYSTEM_FONT_CLASS);
    }
    return ready;
  } finally {
    clearTimeout(timer);
  }
}

function webLoader(): (() => Promise<unknown>) | null {
  if (Platform.OS !== 'web' || typeof document === 'undefined' || !document.fonts) return null;
  const fonts = document.fonts;
  return () => Promise.all(FONT_FAMILIES.map((family) => fonts.load(`1em "${family}"`)));
}
