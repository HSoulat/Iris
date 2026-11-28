import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, render, screen } from '@testing-library/react-native';
import { AppState, Platform, Text } from 'react-native';

import type { KeyValueStorage } from '../../src/preferences/storage';

// Feature 007 (T053, US11, FR-059, FR-075, FR-080): the settings store is filled once per page
// load, refetched only when an Android app returns to the foreground, never while navigating;
// the 3 s budget falls back to the Iris palette and French, a late answer is ignored, and the
// fonts fall back to the system font.
jest.mock('uniwind', () => ({ Uniwind: { updateCSSVariables: jest.fn(), setTheme: jest.fn() } }));

import { waitForFonts } from '../../src/features/appearance/boot-fonts';
import {
  getPublishedAppearanceState,
  loadPublishedAppearance,
  resetPublishedAppearanceForTests,
  usePublishedAppearance,
  watchForeground,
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
const published = (version: number, studioName = 'Studio Lune') => ({
  isDefault: false,
  version,
  tokens: { light: TOKENS, dark: TOKENS },
  menu: [],
  homeSections: [],
  logo: null,
  hasIcon: false,
  studioName,
  secondaryLanguageEnabled: true,
});

const storage: KeyValueStorage = { getItem: async () => null, setItem: async () => undefined };
const globals = globalThis as unknown as Record<string, unknown>;
const originalOs = Platform.OS;
const originalFetch = globalThis.fetch;

function useFetch(factory: () => Promise<Response>) {
  const fetcher = jest.fn(factory);
  globalThis.fetch = fetcher as unknown as typeof fetch;
  return fetcher;
}
const answer = (version: number) => async () =>
  new Response(JSON.stringify(published(version)), { status: 200 });

describe('boot gate', () => {
  beforeEach(() => {
    process.env.EXPO_PUBLIC_API_BASE_URL = 'https://iris.test';
    resetPublishedAppearanceForTests();
    delete globals.__IRIS_BOOT__;
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.useRealTimers();
    Object.defineProperty(Platform, 'OS', { value: originalOs });
    globalThis.fetch = originalFetch;
    delete globals.document;
    jest.restoreAllMocks();
  });

  it('does not refetch on the web: no foreground listener, so navigation never reloads', async () => {
    Object.defineProperty(Platform, 'OS', { value: 'web' });
    const listen = jest.spyOn(AppState, 'addEventListener');
    const fetcher = useFetch(answer(4));
    await loadPublishedAppearance({ storage });
    watchForeground();
    expect(listen).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(getPublishedAppearanceState()).toMatchObject({
      settled: true,
      studioName: 'Studio Lune',
    });
  });

  it('seeds from the boot block and reports the name while loading', async () => {
    Object.defineProperty(Platform, 'OS', { value: 'web' });
    globals.__IRIS_BOOT__ = {
      studioName: 'Studio Lune',
      secondaryLanguageEnabled: false,
      version: 7,
    };
    useFetch(async () => new Promise<Response>(() => undefined));
    jest.useFakeTimers();
    const loading = loadPublishedAppearance({ storage });
    expect(getPublishedAppearanceState()).toMatchObject({
      studioName: 'Studio Lune',
      secondaryLanguageEnabled: false,
      settled: false,
    });
    await act(async () => {
      jest.advanceTimersByTime(3000);
      await loading;
    });
    expect(getPublishedAppearanceState().studioName).toBe('Studio Lune');
  });

  it('exposes no studio name while loading', async () => {
    function Probe() {
      const state = usePublishedAppearance();
      return <Text testID="name">{state.studioName ?? ''}</Text>;
    }
    await render(<Probe />);
    expect(screen.getByTestId('name').props.children).toBe('');
  });

  it('refetches when an Android app returns to the foreground', async () => {
    Object.defineProperty(Platform, 'OS', { value: 'android' });
    let handler: (state: string) => void = () => undefined;
    jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, fn: never) => {
      handler = fn;
      return { remove: jest.fn() };
    }) as never);
    const fetcher = useFetch(answer(4));
    await loadPublishedAppearance({ storage });
    watchForeground();
    handler('background');
    expect(fetcher).toHaveBeenCalledTimes(1);
    await act(async () => {
      handler('active');
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('falls back to the Iris palette and French after 3 s, and ignores a late answer', async () => {
    Object.defineProperty(Platform, 'OS', { value: 'web' });
    jest.useFakeTimers();
    let release: (response: Response) => void = () => undefined;
    useFetch(() => new Promise<Response>((resolve) => (release = resolve)));
    const loading = loadPublishedAppearance({ storage });
    await act(async () => {
      jest.advanceTimersByTime(2000);
    });
    expect(getPublishedAppearanceState().settled).toBe(false);
    await act(async () => {
      jest.advanceTimersByTime(1000);
      await loading;
    });
    expect(getPublishedAppearanceState()).toMatchObject({
      appearance: null,
      settled: true,
      timedOut: true,
      secondaryLanguageEnabled: null,
    });
    await act(async () => {
      release(new Response(JSON.stringify(published(9)), { status: 200 }));
    });
    expect(getPublishedAppearanceState().appearance).toBeNull();
    expect(getPublishedAppearanceState().studioName).toBeNull();
  });

  it('switches to the system font when the fonts time out, and stays there', async () => {
    Object.defineProperty(Platform, 'OS', { value: 'web' });
    jest.useFakeTimers();
    const add = jest.fn();
    let finish: () => void = () => undefined;
    const load = jest.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    globals.document = { fonts: { load }, documentElement: { classList: { add } } };
    const waiting = waitForFonts();
    expect(load).toHaveBeenCalledTimes(3);
    await act(async () => {
      jest.advanceTimersByTime(3000);
    });
    expect(await waiting).toBe(false);
    expect(add).toHaveBeenCalledWith('iris-system-font');
    finish();
    expect(add).toHaveBeenCalledTimes(1);
  });

  it('keeps the page font when the fonts arrive in time', async () => {
    Object.defineProperty(Platform, 'OS', { value: 'web' });
    const add = jest.fn();
    globals.document = {
      fonts: { load: async () => [] },
      documentElement: { classList: { add } },
    };
    expect(await waitForFonts()).toBe(true);
    expect(add).not.toHaveBeenCalled();
  });
});
