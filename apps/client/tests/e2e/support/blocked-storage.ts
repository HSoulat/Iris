import type { BrowserContext } from '@playwright/test';

/**
 * Make `localStorage` unusable in every page of the context, the way a private window or blocked
 * site data does: reading the property throws a `SecurityError` (feature 007, FR-002).
 * Call it before the first navigation.
 */
export async function blockLocalStorage(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('The operation is insecure.', 'SecurityError');
      },
    });
  });
}
