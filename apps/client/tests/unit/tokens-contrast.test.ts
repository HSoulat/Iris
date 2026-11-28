import { describe, expect, it } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Recomputes WCAG 2.x contrast for every token pair from `global.css`, in both themes, so
// FR-040 holds structurally (research §2, ui-contract § Design tokens).

type Theme = 'light' | 'dark';
type Tokens = Record<string, string>;

const css = readFileSync(join(__dirname, '../../global.css'), 'utf8');

function variantBlock(theme: Theme): string {
  const start = css.indexOf(`@variant ${theme} {`);
  if (start < 0) throw new Error(`global.css has no @variant ${theme} block`);
  let depth = 0;
  for (let i = css.indexOf('{', start); i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    if (css[i] === '}') depth -= 1;
    if (depth === 0) return css.slice(start, i);
  }
  throw new Error(`Unclosed @variant ${theme} block`);
}

function tokens(theme: Theme): Tokens {
  const result: Tokens = {};
  for (const match of variantBlock(theme).matchAll(/--color-([a-z-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) {
    result[match[1]] = match[2];
  }
  return result;
}

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r, g, b] = channels.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const TEXT_TOKENS = ['ink', 'muted', 'primary', 'accent', 'success', 'warning', 'danger'];
const BOUNDARY_TOKENS = ['input-border', 'primary', 'ring'];
const ALL_TOKENS = [
  'surface',
  'card',
  'ink',
  'muted',
  'primary',
  'on-primary',
  'accent',
  'success',
  'warning',
  'danger',
  'divider',
  'input-border',
  'ring',
];

// Colour roles. Feature 010 (R11) sets the literal Iris roles: sand section/page-header/soft
// backgrounds, ochre secondary with cypress text, and a cypress footer. Roles that still follow
// a base token are listed as `{ base }`; the others carry their literal value per theme.
type RoleExpectation = { base: string } | { light: string; dark: string };
const ROLE_DEFAULTS: Record<string, RoleExpectation> = {
  secondary: { light: '#d4a373', dark: '#d4a373' },
  'on-secondary': { light: '#243329', dark: '#161d18' },
  'primary-soft': { base: 'card' },
  'accent-soft': { base: 'card' },
  'secondary-soft': { light: '#efece4', dark: '#26302a' },
  'header-bg': { base: 'surface' },
  'header-ink': { base: 'ink' },
  'footer-bg': { light: '#243329', dark: '#0f1511' },
  'footer-ink': { light: '#f7f5f0', dark: '#ede9e1' },
  'page-header-bg': { light: '#efece4', dark: '#26302a' },
  'section-bg': { light: '#efece4', dark: '#26302a' },
  'card-highlight': { base: 'card' },
  'menu-icon': { base: 'ink' },
  'badge-info-bg': { base: 'card' },
  'badge-info-ink': { base: 'primary' },
  'badge-success-bg': { base: 'card' },
  'badge-success-ink': { base: 'success' },
  'badge-warning-bg': { base: 'card' },
  'badge-warning-ink': { base: 'warning' },
  'badge-danger-bg': { base: 'card' },
  'badge-danger-ink': { base: 'danger' },
};
const TEXT_PAIRS: [string, string][] = [
  ['header-ink', 'header-bg'],
  ['footer-ink', 'footer-bg'],
  ['on-secondary', 'secondary'],
  ['menu-icon', 'page-header-bg'],
  ['ink', 'primary-soft'],
  ['ink', 'accent-soft'],
  ['ink', 'secondary-soft'],
  ['ink', 'page-header-bg'],
  ['ink', 'section-bg'],
  ['ink', 'card-highlight'],
  ['badge-info-ink', 'badge-info-bg'],
  ['badge-success-ink', 'badge-success-bg'],
  ['badge-warning-ink', 'badge-warning-bg'],
  ['badge-danger-ink', 'badge-danger-bg'],
];

describe.each<Theme>(['light', 'dark'])('%s theme tokens', (theme) => {
  const t = tokens(theme);

  it('declares every token', () => {
    expect(Object.keys(t).sort()).toEqual([...ALL_TOKENS, ...Object.keys(ROLE_DEFAULTS)].sort());
  });

  it.each(TEXT_TOKENS)('%s text reaches 4.5:1 on surface and card', (name) => {
    expect(contrast(t[name], t.surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(t[name], t.card)).toBeGreaterThanOrEqual(4.5);
  });

  it('on-primary text reaches 4.5:1 on primary', () => {
    expect(contrast(t['on-primary'], t.primary)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(BOUNDARY_TOKENS)('%s boundary reaches 3:1 on surface and card', (name) => {
    expect(contrast(t[name], t.surface)).toBeGreaterThanOrEqual(3);
    expect(contrast(t[name], t.card)).toBeGreaterThanOrEqual(3);
  });

  it.each(Object.entries(ROLE_DEFAULTS))('role %s has its Iris default', (role, expected) => {
    expect(t[role]).toBe('base' in expected ? t[expected.base] : expected[theme]);
  });

  it('terracotta (accent) is never normal text on section-bg (FR-022, 4.46:1 on sand)', () => {
    if (theme === 'light') expect(contrast(t.accent, t['section-bg'])).toBeLessThan(4.5);
    expect(TEXT_PAIRS).not.toContainEqual(['accent', 'section-bg']);
  });

  it('ochre is never the focus ring (R11)', () => {
    expect(t.ring).not.toBe(t.secondary);
    expect(contrast(t.ring, t.surface)).toBeGreaterThanOrEqual(3);
  });

  it.each(TEXT_PAIRS)('%s text reaches 4.5:1 on %s', (fg, bg) => {
    expect(contrast(t[fg], t[bg])).toBeGreaterThanOrEqual(4.5);
  });
});
