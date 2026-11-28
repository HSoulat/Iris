import { describe, expect, it } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

// Runs public/theme-boot.js against a minimal document to pin what it sets before first paint
// (FR-039, FR-047). Playwright checks the real first frame (T117).

const source = readFileSync(join(__dirname, '../../public/theme-boot.js'), 'utf8');

type Sandbox = { __IRIS_BOOT__?: unknown; [key: string]: unknown };

function boot(
  stored: Record<string, string> | 'blocked',
  initialClasses: string[] = [],
  block?: string | null,
  prefersDark = false,
) {
  const classes = new Set(initialClasses);
  const root = {
    lang: '',
    style: { colorScheme: '' },
    classList: {
      add: (...names: string[]) => names.forEach((n) => classes.add(n)),
      remove: (...names: string[]) => names.forEach((n) => classes.delete(n)),
    },
  };
  const localStorage = {
    getItem(key: string) {
      if (stored === 'blocked') throw new Error('SecurityError');
      return stored[key] ?? null;
    },
  };
  const document = {
    title: 'Iris',
    documentElement: root,
    getElementById: (id: string) =>
      id === 'iris-boot' && block != null ? { textContent: block } : null,
  };
  const matchMedia = (query: string) => ({ matches: prefersDark && query.includes('dark') });
  const sandbox: Sandbox = { document, localStorage, matchMedia };
  runInNewContext(source, sandbox);
  return {
    classes: [...classes],
    colorScheme: root.style.colorScheme,
    lang: root.lang,
    data: sandbox.__IRIS_BOOT__,
    title: document.title,
  };
}

const data = (flag: boolean) =>
  JSON.stringify({
    studioName: 'Studio \u003c1\u003e',
    secondaryLanguageEnabled: flag,
    version: 'v3',
  });

describe('theme boot', () => {
  it('defaults to Automatic and French with nothing stored', () => {
    expect(boot({})).toMatchObject({ classes: ['light'], colorScheme: 'light dark', lang: 'fr' });
  });

  it('applies an explicit dark choice and English', () => {
    expect(boot({ 'iris.appearance': 'dark', 'iris.language': 'en' })).toMatchObject({
      classes: ['dark'],
      colorScheme: 'dark',
      lang: 'en',
    });
  });

  it('replaces a stale class with an explicit light choice', () => {
    expect(boot({ 'iris.appearance': 'light' }, ['dark']).classes).toEqual(['light']);
  });

  it('puts the resolved device theme on <html> in Automatic', () => {
    expect(boot({}, [], null, true).classes).toEqual(['dark']);
    expect(boot({}, ['dark'], null, false).classes).toEqual(['light']);
  });

  it('falls back to light in Automatic when matchMedia is missing', () => {
    const classes = new Set<string>();
    const root = {
      lang: '',
      style: { colorScheme: '' },
      classList: { add: (n: string) => classes.add(n), remove: () => undefined },
    };
    runInNewContext(source, {
      document: { documentElement: root, getElementById: () => null },
      localStorage: { getItem: () => null },
    });
    expect([...classes]).toEqual(['light']);
  });

  it('falls back to defaults when storage is blocked (private mode)', () => {
    expect(boot('blocked')).toMatchObject({ classes: ['light'], colorScheme: 'light dark', lang: 'fr' });
  });

  it('ignores unknown stored values', () => {
    expect(boot({ 'iris.appearance': 'sepia', 'iris.language': 'de' })).toMatchObject({
      classes: ['light'],
      colorScheme: 'light dark',
      lang: 'fr',
    });
  });

  describe('#iris-boot data block', () => {
    it('forces French while English is off, even if English is stored', () => {
      const r = boot({ 'iris.language': 'en' }, [], data(false));
      expect(r.lang).toBe('fr');
    });

    it('keeps the stored language while English is on', () => {
      expect(boot({ 'iris.language': 'en' }, [], data(true)).lang).toBe('en');
      expect(boot({}, [], data(true)).lang).toBe('fr');
    });

    it('exposes the parsed block as window.__IRIS_BOOT__ for the settings store', () => {
      expect(boot({}, [], data(false)).data).toEqual({
        studioName: 'Studio <1>',
        secondaryLanguageEnabled: false,
        version: 'v3',
      });
    });

    it('applies the stored appearance, and resolves Automatic from prefers-color-scheme', () => {
      expect(boot({ 'iris.appearance': 'dark' }, [], data(false)).classes).toEqual(['dark']);
      // Automatic sets the resolved class (as Uniwind does) and `color-scheme: light dark`.
      for (const prefersDark of [true, false]) {
        const auto = boot({}, [], data(false), prefersDark);
        expect(auto.classes).toEqual([prefersDark ? 'dark' : 'light']);
        expect(auto.colorScheme).toBe('light dark');
      }
    });

    it('sets the document title to the studio name before the bundle runs', () => {
      expect(boot({}, [], data(true)).title).toBe('Studio <1>');
    });

    it.each([
      ['missing', null],
      ['empty name', '{"studioName":"","secondaryLanguageEnabled":true}'],
      ['no name', '{"secondaryLanguageEnabled":true}'],
      ['non-string name', '{"studioName":5,"secondaryLanguageEnabled":true}'],
      ['invalid JSON', '{"studioName":'],
    ])('leaves the title unchanged when the block is %s', (_label, block) => {
      expect(boot({}, [], block).title).toBe('Iris');
    });

    it.each([
      ['missing', null],
      ['empty', ''],
      ['malformed', '{"studioName":'],
      ['not an object', '42'],
      ['wrong types', '{"studioName":1,"secondaryLanguageEnabled":"yes"}'],
    ])('falls back without throwing when the block is %s', (_label, block) => {
      const r = boot({ 'iris.language': 'en' }, [], block);
      expect(r.data).toBeUndefined();
      expect(r.lang).toBe('en');
      expect(r.classes).toEqual(['light']);
      expect(r.colorScheme).toBe('light dark');
    });
  });
});
