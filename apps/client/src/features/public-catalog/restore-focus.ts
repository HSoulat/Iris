/**
 * Return focus to a row's booking action once the pop-up closes (FR-036). After a booking the
 * week reloads and its rows unmount while loading, so focus is requested at close and applied
 * once the list is ready again (`ready` true), not on a node that is about to disappear.
 */
import { useCallback, useEffect, useRef } from 'react';
import { Platform } from 'react-native';

function focusByTestId(testId: string) {
  if (Platform.OS !== 'web' || typeof document === 'undefined') return;
  document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)?.focus();
}

/**
 * `request(testId, waitForReload)` focuses at once (next tick) or, with `waitForReload`, on the
 * next time `ready` turns true after the list has gone through a reload.
 */
export function useRestoreFocus(ready: boolean, focus: (testId: string) => void = focusByTestId) {
  const pending = useRef<string | null>(null);
  const reloading = useRef(false);

  useEffect(() => {
    if (!pending.current) return;
    if (!ready) {
      reloading.current = true;
      return;
    }
    if (!reloading.current) return;
    const testId = pending.current;
    pending.current = null;
    reloading.current = false;
    const timer = setTimeout(() => focus(testId), 0);
    return () => clearTimeout(timer);
  }, [ready, focus]);

  return useCallback(
    (testId: string, waitForReload: boolean) => {
      if (waitForReload) {
        pending.current = testId;
        reloading.current = false;
      } else {
        setTimeout(() => focus(testId), 0);
      }
    },
    [focus],
  );
}
