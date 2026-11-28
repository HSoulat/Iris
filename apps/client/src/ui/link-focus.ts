import { Platform } from 'react-native';

/**
 * The one keyboard-focus style (T164, WCAG 2.4.7): a 2 px outline in the `ring` colour, offset by
 * 2 px. Web only: apply it through `Platform.select({ web: FOCUS_RING })` or use `focusRing()`.
 * Do not combine it with `outline-none`, which wins over it.
 */
export const FOCUS_RING =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring';

/** `FOCUS_RING` on web, nothing on native. Evaluated per call so tests can switch the platform. */
export function focusRing(): string | undefined {
  return Platform.select({ web: FOCUS_RING });
}

/** Hover and focus treatment of header, footer, and external links (web only). */
export const LINK_FOCUS = Platform.select({
  web: `rounded-md hover:text-primary ${FOCUS_RING}`,
});

/**
 * `LINK_FOCUS` for links on the footer background: the outline uses `footer-ink` because `ring`
 * equals the footer green in the light default and would be invisible there (FR-022, 3:1).
 */
export const FOOTER_LINK_FOCUS = Platform.select({
  web: 'rounded-md hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-footer-ink',
});
