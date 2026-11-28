/**
 * The settings store (feature 005 research §2, feature 007 research R9): published colours,
 * menu, home sections, logo, plus the studio name and the English flag. Filled once per page
 * load, before the first render, and never refetched while navigating (FR-059: only the root
 * layout and the native foreground listener call the loader).
 *
 * - **Web**: colours already reach the page through the inline tokens of the served page; this
 *   module never touches CSS variables (that would flash). The name and the flag are seeded
 *   from the `#iris-boot` block (`globalThis.__IRIS_BOOT__`, set by `public/theme-boot.js`)
 *   when present, and `/api/v1/appearance` fills the rest.
 * - **Native**: the tokens are applied with `Uniwind.updateCSSVariables` before the first
 *   render. The last applied appearance is kept on the device (`iris.publishedAppearance`)
 *   and used when the request fails or the 3 s budget runs out; without one, the bundled Iris
 *   tokens stay (FR-019). Returning to the foreground refetches and re-applies only when the
 *   published version changed.
 * - **Budget**: 3 s from navigation start. After it the Iris palette and French apply for the
 *   rest of the visit (`timedOut`), and the late answer is ignored.
 */
import { useSyncExternalStore } from 'react';
import { AppState, Platform } from 'react-native';
import { Uniwind } from 'uniwind';
import {
  getPublishedAppearance,
  ROLE_NAMES,
  TOKEN_NAMES,
  type PublishedAppearance,
  type ThemeTokens,
} from '@iris/api-client';

import { apiBaseUrl } from '../../config/api-base-url';
import { BOOT_BUDGET_MS, remainingBootBudget } from './boot-budget';
import {
  createPreferenceStore,
  deviceStorage,
  type KeyValueStorage,
  readPreference,
  writePreference,
} from '../../preferences/storage';

const KEY = 'iris.publishedAppearance';
export const LOAD_TIMEOUT_MS = BOOT_BUDGET_MS;

export interface PublishedAppearanceState {
  appearance: PublishedAppearance | null;
  /** The request finished (loaded, cached copy used, or failed): menus may render now. */
  settled: boolean;
  /** The studio's name; `null` until known (never a placeholder). */
  studioName: string | null;
  /** The English flag; `null` while unknown. */
  secondaryLanguageEnabled: boolean | null;
  /** The first load ran out of its budget: Iris palette and French for this visit. */
  timedOut: boolean;
}

const INITIAL: PublishedAppearanceState = {
  appearance: null,
  settled: false,
  studioName: null,
  secondaryLanguageEnabled: null,
  timedOut: false,
};
const store = createPreferenceStore<PublishedAppearanceState>(INITIAL);

interface BootData {
  studioName?: unknown;
  secondaryLanguageEnabled?: unknown;
}

/** Take the name and flag from the `#iris-boot` block read by `theme-boot.js`, when present. */
function seedFromBoot(): void {
  const boot = (globalThis as { __IRIS_BOOT__?: BootData }).__IRIS_BOOT__;
  if (!boot || typeof boot !== 'object') return;
  const current = store.get();
  const studioName = typeof boot.studioName === 'string' ? boot.studioName : current.studioName;
  const flag =
    typeof boot.secondaryLanguageEnabled === 'boolean'
      ? boot.secondaryLanguageEnabled
      : current.secondaryLanguageEnabled;
  store.set({ ...current, studioName, secondaryLanguageEnabled: flag });
}
seedFromBoot();
let appliedVersion: number | null = null;

/** `{"--color-surface": "#…", …}` for one theme, as Uniwind and `ScopedVariables` expect. */
export function cssVariables(tokens: ThemeTokens, theme: 'light' | 'dark'): Record<string, string> {
  const values: Record<string, string | undefined> = tokens[theme];
  // Feature 007 role tokens; an appearance published before 007 has none, so global.css stays.
  return Object.fromEntries(
    [...TOKEN_NAMES, ...ROLE_NAMES]
      .filter((name) => values[name] !== undefined || (TOKEN_NAMES as readonly string[]).includes(name))
      .map((name) => [`--color-${name}`, values[name] as string]),
  );
}

function applyNative(appearance: PublishedAppearance): void {
  if (Platform.OS === 'web' || appliedVersion === appearance.version) return;
  Uniwind.updateCSSVariables('light', cssVariables(appearance.tokens, 'light'));
  Uniwind.updateCSSVariables('dark', cssVariables(appearance.tokens, 'dark'));
  appliedVersion = appearance.version;
}

function parseCached(value: string | null): PublishedAppearance | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as PublishedAppearance;
    return parsed && typeof parsed.version === 'number' && parsed.tokens ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Load and apply the published appearance; resolves even on failure. The first call per page
 * load fills the store within what is left of the 3 s budget from navigation start; `refresh`
 * (foreground return on native) gets a fresh budget and keeps the current state on failure.
 */
export async function loadPublishedAppearance(
  options: { storage?: KeyValueStorage; fetcher?: typeof fetch; refresh?: boolean } = {},
): Promise<PublishedAppearance | null> {
  const refresh = options.refresh === true;
  seedFromBoot();
  const storage = options.storage ?? deviceStorage();
  const baseUrl = apiBaseUrl();
  let appearance: PublishedAppearance | null = null;
  let timedOut = false;
  if (baseUrl) {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<null>((resolve) => {
      timer = setTimeout(
        () => {
          timedOut = true;
          controller.abort();
          resolve(null);
        },
        refresh ? LOAD_TIMEOUT_MS : remainingBootBudget(),
      );
    });
    const request = getPublishedAppearance(baseUrl, controller.signal, options.fetcher ?? fetch)
      .then((answer) => answer as PublishedAppearance | null)
      .catch((error: unknown) => {
        if (!timedOut) console.warn('[iris] published appearance unavailable', error);
        return null;
      });
    try {
      // The loser of the race is dropped: an answer after the deadline is never applied.
      appearance = await Promise.race([request, deadline]);
    } finally {
      clearTimeout(timer);
    }
    if (appearance && Platform.OS !== 'web')
      writePreference(storage, KEY, JSON.stringify(appearance));
  }
  if (!appearance && Platform.OS !== 'web') {
    appearance = parseCached(await readPreference(storage, KEY));
  }
  const current = store.get();
  if (refresh && !appearance) return current.appearance;
  if (appearance) applyNative(appearance);
  store.set({
    appearance: appearance ?? (refresh ? current.appearance : null),
    settled: true,
    studioName: appearance?.studioName ?? current.studioName,
    secondaryLanguageEnabled:
      appearance?.secondaryLanguageEnabled ?? current.secondaryLanguageEnabled,
    timedOut: refresh ? current.timedOut : timedOut,
  });
  return appearance;
}

let foregroundListener: { remove(): void } | null = null;

/** Refetch when the app comes back to the foreground (native only; web reloads pages). */
export function watchForeground(): void {
  if (Platform.OS === 'web' || foregroundListener) return;
  foregroundListener = AppState.addEventListener('change', (state) => {
    if (state === 'active') void loadPublishedAppearance({ refresh: true });
  });
}

export function getPublishedAppearanceState(): PublishedAppearanceState {
  return store.get();
}

/** Run `listener` whenever the published appearance changes (the language rule follows it). */
export function subscribePublishedAppearance(listener: () => void): () => void {
  return store.subscribe(listener);
}

export function usePublishedAppearance(): PublishedAppearanceState {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

/** Test hook: forget what was applied and loaded. */
export function resetPublishedAppearanceForTests(): void {
  appliedVersion = null;
  store.set(INITIAL);
  foregroundListener?.remove();
  foregroundListener = null;
}

/**
 * The studio's name for headers, footers, and page titles: the settings store's name, else
 * `fallback` (the public studio query's name), else `''` while unknown. Never a placeholder.
 */
export function useStudioName(fallback?: string | null): string {
  const { studioName } = usePublishedAppearance();
  return studioName || fallback || '';
}
