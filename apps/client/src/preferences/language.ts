/**
 * Interface language (FR-047, FR-048, research §12). Stored as `iris.language` on the device;
 * absent means French, whatever the browser language. Switching calls `i18n.changeLanguage`,
 * which re-renders in place, and updates `<html lang>` on web (FR-050). When signed in, the
 * choice is also saved to the account so emails use it (FR-048); at sign-in the account's
 * language applies only when this device has no explicit choice (research §12).
 *
 * While the studio has turned English off (feature 007, FR-057) French is forced everywhere,
 * but the person's choice is kept (device and account) and applies again when English is back
 * on (FR-058). `chosen` is that kept choice; the store holds what is actually shown.
 */
import { useSyncExternalStore } from 'react';

import {
  getPublishedAppearanceState,
  subscribePublishedAppearance,
} from '../features/appearance/published-appearance';
import { i18n, initI18n, type Language } from '../i18n';
import {
  createPreferenceStore,
  deviceStorage,
  type KeyValueStorage,
  readPreference,
  writePreference,
} from './storage';

const KEY = 'iris.language';
const store = createPreferenceStore<Language>('fr');
let deviceChoice: Language | null = null;
let chosen: Language = 'fr';
let secondaryEnabled = true;

/** What applies now: the kept choice, or French while English is off. */
function effective(): Language {
  return secondaryEnabled ? chosen : 'fr';
}

function followChoice() {
  const language = effective();
  if (language === store.get()) return;
  store.set(language);
  applyDocumentLang(language);
  if (i18n.isInitialized) void i18n.changeLanguage(language);
}

// The flag comes with the published appearance; absent counts as on (as for the editors).
function readFlag() {
  const state = getPublishedAppearanceState();
  const flag = state.appearance?.secondaryLanguageEnabled ?? state.secondaryLanguageEnabled;
  // Unknown after the 3 s budget counts as off (French); unknown while loading as on (FR-080).
  secondaryEnabled = flag ?? !state.timedOut;
}
subscribePublishedAppearance(() => {
  readFlag();
  followChoice();
});

function parse(value: string | null): Language | null {
  return value === 'fr' || value === 'en' ? value : null;
}

function applyDocumentLang(language: Language) {
  if (typeof document !== 'undefined') document.documentElement.lang = language;
}

export async function loadLanguage(storage: KeyValueStorage = deviceStorage()): Promise<Language> {
  deviceChoice = parse(await readPreference(storage, KEY));
  chosen = deviceChoice ?? 'fr';
  readFlag();
  const language = effective();
  await initI18n(language);
  store.set(language);
  applyDocumentLang(language);
  return language;
}

type AccountSaver = (language: Language) => Promise<void>;
let saveToAccount: AccountSaver | null = null;

/** Register (or clear) how to save the language to the signed-in account. */
export function setAccountLanguageSaver(saver: AccountSaver | null) {
  saveToAccount = saver;
}

export async function setLanguage(
  language: Language,
  storage: KeyValueStorage = deviceStorage(),
): Promise<void> {
  deviceChoice = language;
  chosen = language;
  writePreference(storage, KEY, language);
  store.set(effective());
  applyDocumentLang(effective());
  await i18n.changeLanguage(effective());
  // Best effort: the device choice already applies; the account copy is for emails only.
  saveToAccount?.(language).catch((error: unknown) =>
    console.warn('[iris] language not saved to account', error),
  );
}

/** At sign-in: adopt the account's language unless this device made its own choice. */
export async function applyAccountLanguage(accountLanguage: Language | undefined): Promise<void> {
  if (deviceChoice || !accountLanguage || accountLanguage === chosen) return;
  chosen = accountLanguage;
  store.set(effective());
  applyDocumentLang(effective());
  await i18n.changeLanguage(effective());
}

export function getLanguage(): Language {
  return store.get();
}

/** The language explicitly chosen on this device, or null (FR-048 sign-in precedence). */
export function getDeviceLanguageChoice(): Language | null {
  return deviceChoice;
}

export function useLanguage(): Language {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}
