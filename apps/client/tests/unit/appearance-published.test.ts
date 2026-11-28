import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { Platform } from 'react-native';
import { Uniwind } from 'uniwind';

import type { KeyValueStorage } from '../../src/preferences/storage';

// Feature 005 (T022, research §2): the published appearance is applied on native before the
// first render, falls back to the stored copy and then to the Iris tokens, and never touches
// CSS variables on web (the render-blocking stylesheet does that).
jest.mock('uniwind', () => ({ Uniwind: { updateCSSVariables: jest.fn(), setTheme: jest.fn() } }));

import {
  getPublishedAppearanceState,
  loadPublishedAppearance,
  resetPublishedAppearanceForTests,
} from '../../src/features/appearance/published-appearance';

const TOKENS = Object.fromEntries(
  [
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
  ].map((name) => [name, '#123456']),
);
const PUBLISHED = {
  isDefault: false,
  version: 3,
  tokens: { light: TOKENS, dark: { ...TOKENS, primary: '#abcdef' } },
  menu: [],
  homeSections: [],
  logo: null,
  hasIcon: false,
};

function memoryStorage(initial: Record<string, string> = {}) {
  const data = { ...initial };
  const storage: KeyValueStorage = {
    getItem: async (key) => data[key] ?? null,
    setItem: async (key, value) => {
      data[key] = value;
    },
  };
  return { storage, data };
}

const ok = (async () =>
  new Response(JSON.stringify(PUBLISHED), { status: 200 })) as unknown as typeof fetch;
const down = (async () => {
  throw new TypeError('network');
}) as unknown as typeof fetch;
const update = Uniwind.updateCSSVariables as unknown as jest.Mock;

describe('published appearance', () => {
  const originalOs = Platform.OS;
  beforeEach(() => {
    process.env.EXPO_PUBLIC_API_BASE_URL = 'https://iris.test';
    resetPublishedAppearanceForTests();
    update.mockClear();
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    Object.defineProperty(Platform, 'OS', { value: originalOs });
    jest.restoreAllMocks();
  });

  it('applies both themes on native and keeps a copy', async () => {
    Object.defineProperty(Platform, 'OS', { value: 'android' });
    const { storage, data } = memoryStorage();
    await loadPublishedAppearance({ storage, fetcher: ok });
    expect(update).toHaveBeenCalledWith(
      'light',
      expect.objectContaining({ '--color-primary': '#123456' }),
    );
    expect(update).toHaveBeenCalledWith(
      'dark',
      expect.objectContaining({ '--color-primary': '#abcdef' }),
    );
    expect(JSON.parse(data['iris.publishedAppearance']).version).toBe(3);
    expect(getPublishedAppearanceState()).toMatchObject({ appearance: PUBLISHED, settled: true });

    update.mockClear();
    await loadPublishedAppearance({ storage, fetcher: ok });
    expect(update).not.toHaveBeenCalled();
  });

  it('falls back to the stored copy, then to the Iris default', async () => {
    Object.defineProperty(Platform, 'OS', { value: 'android' });
    const cached = memoryStorage({ 'iris.publishedAppearance': JSON.stringify(PUBLISHED) });
    await loadPublishedAppearance({ storage: cached.storage, fetcher: down });
    expect(getPublishedAppearanceState().appearance?.version).toBe(3);
    expect(update).toHaveBeenCalledTimes(2);

    resetPublishedAppearanceForTests();
    update.mockClear();
    await loadPublishedAppearance({ storage: memoryStorage().storage, fetcher: down });
    expect(getPublishedAppearanceState()).toMatchObject({ appearance: null, settled: true });
    expect(update).not.toHaveBeenCalled();
  });

  it('gives up after the 3 s budget', async () => {
    Object.defineProperty(Platform, 'OS', { value: 'android' });
    jest.useFakeTimers();
    const hanging = ((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      })) as unknown as typeof fetch;
    const loading = loadPublishedAppearance({ storage: memoryStorage().storage, fetcher: hanging });
    jest.advanceTimersByTime(2999);
    expect(getPublishedAppearanceState().settled).toBe(false);
    jest.advanceTimersByTime(1);
    await loading;
    jest.useRealTimers();
    expect(getPublishedAppearanceState()).toMatchObject({ settled: true, timedOut: true });
  });

  it('never sets CSS variables on web', async () => {
    Object.defineProperty(Platform, 'OS', { value: 'web' });
    await loadPublishedAppearance({ storage: memoryStorage().storage, fetcher: ok });
    expect(update).not.toHaveBeenCalled();
    expect(getPublishedAppearanceState().appearance?.version).toBe(3);
  });
});
