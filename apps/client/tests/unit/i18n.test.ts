import { describe, expect, it } from '@jest/globals';

import { i18n, initI18n } from '../../src/i18n';
import en from '../../src/i18n/en.json';
import fr from '../../src/i18n/fr.json';

// SC-015 (no untranslated interface text) and FR-047 (French by default, no detection).

function flatten(tree: object, prefix = ''): Record<string, unknown> {
  return Object.entries(tree).reduce<Record<string, unknown>>((acc, [key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === 'object') Object.assign(acc, flatten(value, path));
    else acc[path] = value;
    return acc;
  }, {});
}

describe('interface translations', () => {
  const frKeys = flatten(fr);
  const enKeys = flatten(en);

  it('French and English declare the same keys', () => {
    expect(Object.keys(enKeys).sort()).toEqual(Object.keys(frKeys).sort());
  });

  it.each(Object.entries({ fr: frKeys, en: enKeys }))('%s has no empty value', (_lang, keys) => {
    for (const [key, value] of Object.entries(keys)) {
      expect({ key, ok: typeof value === 'string' && value.trim().length > 0 }).toEqual({ key, ok: true });
    }
  });
});

describe('i18n initialisation', () => {
  it('starts in French even when the browser prefers English', async () => {
    Object.defineProperty(globalThis, 'navigator', {
      value: { language: 'en-US', languages: ['en-US', 'en'] },
      configurable: true,
    });
    await initI18n();
    expect(i18n.language).toBe('fr');
    expect(i18n.t('common.retry')).toBe('Réessayer');
  });

  it('starts in English only when English was chosen', async () => {
    await initI18n('en');
    expect(i18n.language).toBe('en');
    expect(i18n.t('common.retry')).toBe('Try again');
  });
});
