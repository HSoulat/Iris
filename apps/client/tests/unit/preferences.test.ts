import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Uniwind } from 'uniwind';

import { i18n, initI18n } from '../../src/i18n';
import {
  getAppearance,
  loadAppearance,
  setAppearance,
} from '../../src/preferences/appearance';
import {
  applyAccountLanguage,
  getDeviceLanguageChoice,
  getLanguage,
  loadLanguage,
  setAccountLanguageSaver,
  setLanguage,
} from '../../src/preferences/language';
import type { KeyValueStorage } from '../../src/preferences/storage';

jest.mock('uniwind', () => ({ Uniwind: { setTheme: jest.fn(), currentTheme: 'light' } }));

function memoryStorage(initial: Record<string, string> = {}): KeyValueStorage & {
  data: Record<string, string>;
} {
  const data = { ...initial };
  return {
    data,
    getItem: async (key) => data[key] ?? null,
    setItem: async (key, value) => {
      data[key] = value;
    },
  };
}

const blockedStorage: KeyValueStorage = {
  getItem: () => {
    throw new Error('SecurityError');
  },
  setItem: () => {
    throw new Error('SecurityError');
  },
};

function fakeDocument() {
  const classes = new Set<string>();
  const root = {
    lang: 'fr',
    style: { colorScheme: '' },
    classList: {
      add: (...n: string[]) => n.forEach((c) => classes.add(c)),
      remove: (...n: string[]) => n.forEach((c) => classes.delete(c)),
      contains: (c: string) => classes.has(c),
    },
  };
  Object.defineProperty(globalThis, 'document', { value: { documentElement: root }, configurable: true });
  return { root, classes };
}

beforeEach(async () => {
  await initI18n('fr');
  jest.mocked(Uniwind.setTheme).mockClear();
});

afterEach(() => {
  // @ts-expect-error test cleanup of the fake DOM
  delete globalThis.document;
});

describe('appearance preference (FR-036 to FR-038)', () => {
  it('defaults to Automatic when nothing is stored', async () => {
    await loadAppearance(memoryStorage());
    expect(getAppearance()).toBe('system');
    expect(Uniwind.setTheme).toHaveBeenLastCalledWith('system');
  });

  it('reads the stored choice', async () => {
    await loadAppearance(memoryStorage({ 'iris.appearance': 'dark' }));
    expect(getAppearance()).toBe('dark');
    expect(Uniwind.setTheme).toHaveBeenLastCalledWith('dark');
  });

  it('ignores an unknown stored value', async () => {
    await loadAppearance(memoryStorage({ 'iris.appearance': 'sepia' }));
    expect(getAppearance()).toBe('system');
  });

  it('applies and stores an explicit choice, and mirrors it on <html>', async () => {
    const storage = memoryStorage();
    const { root, classes } = fakeDocument();
    setAppearance('dark', storage);
    expect(Uniwind.setTheme).toHaveBeenLastCalledWith('dark');
    expect(storage.data['iris.appearance']).toBe('dark');
    expect([...classes]).toEqual(['dark']);
    expect(root.style.colorScheme).toBe('dark');

    setAppearance('system', storage);
    expect([...classes]).toEqual(['light']);
    expect(root.style.colorScheme).toBe('light dark');
  });

  it('puts the resolved device theme on <html> in Automatic, as Uniwind does', async () => {
    const { root, classes } = fakeDocument();
    (Uniwind as { currentTheme: string }).currentTheme = 'dark';
    try {
      setAppearance('system', memoryStorage());
      expect([...classes]).toEqual(['dark']);
      expect(root.style.colorScheme).toBe('light dark');
    } finally {
      (Uniwind as { currentTheme: string }).currentTheme = 'light';
    }
  });

  it('still applies a choice for the page lifetime when storage is blocked (private mode)', async () => {
    await loadAppearance(blockedStorage);
    expect(getAppearance()).toBe('system');
    expect(() => setAppearance('light', blockedStorage)).not.toThrow();
    expect(getAppearance()).toBe('light');
    expect(Uniwind.setTheme).toHaveBeenLastCalledWith('light');
  });
});

describe('language preference (FR-047, FR-048)', () => {
  it('defaults to French with no device choice', async () => {
    await loadLanguage(memoryStorage());
    expect(getLanguage()).toBe('fr');
    expect(getDeviceLanguageChoice()).toBeNull();
    expect(i18n.language).toBe('fr');
  });

  it('reads a stored English choice and records it as the device choice', async () => {
    await loadLanguage(memoryStorage({ 'iris.language': 'en' }));
    expect(getLanguage()).toBe('en');
    expect(getDeviceLanguageChoice()).toBe('en');
    expect(i18n.language).toBe('en');
  });

  it('switches i18n, stores the choice, and updates <html lang>', async () => {
    const storage = memoryStorage();
    const { root } = fakeDocument();
    await loadLanguage(storage);
    await setLanguage('en', storage);
    expect(i18n.language).toBe('en');
    expect(storage.data['iris.language']).toBe('en');
    expect(root.lang).toBe('en');
    expect(getDeviceLanguageChoice()).toBe('en');
  });

  it('still switches when storage is blocked', async () => {
    await loadLanguage(blockedStorage);
    await expect(setLanguage('en', blockedStorage)).resolves.toBeUndefined();
    expect(getLanguage()).toBe('en');
  });

  it('saves the choice to the signed-in account (FR-048)', async () => {
    const storage = memoryStorage();
    const saver = jest.fn(async () => undefined);
    await loadLanguage(storage);
    setAccountLanguageSaver(saver);
    await setLanguage('en', storage);
    expect(saver).toHaveBeenCalledWith('en');
    setAccountLanguageSaver(null);
  });

  it('applies the account language at sign-in only without a device choice (research §12)', async () => {
    await loadLanguage(memoryStorage());
    await applyAccountLanguage('en');
    expect(getLanguage()).toBe('en');
    expect(getDeviceLanguageChoice()).toBeNull();

    await loadLanguage(memoryStorage({ 'iris.language': 'fr' }));
    await applyAccountLanguage('en');
    expect(getLanguage()).toBe('fr');
  });
});
