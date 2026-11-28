/**
 * A tiny request channel so the personal menu can open the "My pass" panel (feature 010 T048).
 * The menu entry calls `requestMyPass()`; `MyPassHost` (mounted once in the public shell, outside
 * the header menu so closing the menu does not close the panel) listens and opens it.
 */
import { useSyncExternalStore } from 'react';

let requested = false;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

/** Asks the host to open the "My pass" panel. */
export function requestMyPass(): void {
  requested = true;
  emit();
}

/** Clears the request (the host calls it once the panel is closed). */
export function clearMyPassRequest(): void {
  requested = false;
  emit();
}

/** True while the personal menu's request to show the panel is pending. */
export function useMyPassRequested(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => requested,
    () => false,
  );
}
