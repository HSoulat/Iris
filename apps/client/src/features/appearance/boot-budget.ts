/**
 * The page-load budget (FR-080, research R9): the studio settings and the fonts get 3 s from
 * navigation start. After that the page is shown in the Iris palette, in French, and in the
 * system font for the rest of the visit, and a late answer is ignored.
 */
import { Platform } from 'react-native';

export const BOOT_BUDGET_MS = 3000;

const moduleStart = Date.now();

/** Milliseconds since navigation start (web) or since the bundle started (native). */
export function elapsedSinceStart(): number {
  if (
    Platform.OS === 'web' &&
    typeof performance !== 'undefined' &&
    typeof performance.getEntriesByType === 'function' &&
    performance.getEntriesByType('navigation').length > 0
  ) {
    return performance.now();
  }
  return Date.now() - moduleStart;
}

/** What is left of the budget; never negative. */
export function remainingBootBudget(): number {
  return Math.max(0, BOOT_BUDGET_MS - elapsedSinceStart());
}
