/**
 * Plain-language contrast messages (feature 005, FR-006; ui-contract § Colours tab).
 *
 * Check ids come from the studio service: `{theme}.{token}.on_{background}` for 4.5:1 text
 * checks and `{theme}.{token}.boundary_on_{background}` for 3:1 boundary checks, with `-` in
 * token names written `_` (for example `light.on_primary.on_primary`; feature 007 adds role
 * pairs such as `light.header_ink.on_header_bg`). Each message names the
 * theme and the background, so the owner knows which combination to fix.
 */
import type { ContrastCheck } from '@iris/api-client';
import type { TFunction } from 'i18next';

const PARTS = /^(light|dark)\.([a-z_]+)\.(on|boundary_on)_([a-z_]+)$/;

/** The `branding.contrast.*` message key for one check id, or null if the id is unknown. */
export function contrastKey(id: string): string | null {
  const match = PARTS.exec(id);
  if (!match) return null;
  const [, , token, relation] = match;
  // Feature 007 role pairs (header, footer, badges, menu icon); `ink` on a tint is plain text.
  if (token === 'header_ink') return 'branding.contrast.headerText';
  if (token === 'footer_ink') return 'branding.contrast.footerText';
  if (/^badge_[a-z]+_ink$/.test(token ?? '')) return 'branding.contrast.badgeText';
  if (token === 'menu_icon') return 'branding.contrast.menuIcon';
  if (token === 'on_primary') return 'branding.contrast.buttonText';
  if (token === 'ring') return 'branding.contrast.focusRing';
  if (token === 'input_border') return 'branding.contrast.inputBorder';
  if (token === 'primary') {
    return relation === 'on' ? 'branding.contrast.primaryText' : 'branding.contrast.primaryBoundary';
  }
  if (token === 'accent') return 'branding.contrast.accentText';
  if (token === 'ink' || token === 'muted') return 'branding.contrast.text';
  if (token === 'success' || token === 'warning' || token === 'danger') return 'branding.contrast.status';
  return null;
}

/** One translated message per failing check, naming the theme and the background. */
export function contrastMessage(check: ContrastCheck, t: TFunction): string {
  const match = PARTS.exec(check.id);
  const background = match?.[4] ?? 'surface';
  return t(contrastKey(check.id) ?? 'branding.contrast.generic', {
    theme: t(`branding.contrast.theme.${check.theme}`),
    background: t(`branding.contrast.background.${background}`),
  });
}
