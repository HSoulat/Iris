/**
 * The web start screen (`#iris-start` in `public/index.html`, FR-080): a fixed overlay outside
 * `#root`, so React rendering nothing while the boot gate waits doesn't replace it with a blank
 * page. Its spinner appears 1 s after navigation through a CSS delay. The gate removes it once
 * the fonts and the appearance are ready or the 3 s budget has run out.
 */
export const START_SCREEN_ID = 'iris-start';

interface StartScreenDocument {
  getElementById(id: string): { remove(): void } | null;
}

/** Remove the start screen; a no-op on native or when it's already gone. */
export function dismissStartScreen(
  doc: StartScreenDocument | undefined = typeof document === 'undefined' ? undefined : document,
): void {
  doc?.getElementById(START_SCREEN_ID)?.remove();
}
