/**
 * The visitor's choice to load the embedded OpenStreetMap map (feature 011, FR-025/FR-026).
 * Stored as `iris.mapsConsent` on the device only: `"granted"`, or anything else (absent or
 * `"withdrawn"`) for "ask before loading". Nothing about the choice goes to the studio. Where
 * storage is unavailable the choice lasts for the visit, in memory.
 */
import { useSyncExternalStore } from 'react';
import { Platform } from 'react-native';

import {
  createPreferenceStore,
  deviceStorage,
  type KeyValueStorage,
  readPreference,
  writePreference,
} from './storage';

const KEY = 'iris.mapsConsent';

/** On the web `localStorage` is synchronous, so a granted device never flashes the placeholder. */
function initialConsent(): boolean {
  if (Platform.OS !== 'web') return false;
  try {
    return globalThis.localStorage?.getItem(KEY) === 'granted';
  } catch {
    return false;
  }
}

const store = createPreferenceStore<boolean>(initialConsent());

/** Read the stored choice; a missing or unreadable value leaves the current one untouched. */
export async function loadMapsConsent(
  storage: KeyValueStorage = deviceStorage(),
): Promise<boolean> {
  if ((await readPreference(storage, KEY)) === 'granted') store.set(true);
  return store.get();
}

export function getMapsConsent(): boolean {
  return store.get();
}

export function grantMapsConsent(storage: KeyValueStorage = deviceStorage()): void {
  store.set(true);
  writePreference(storage, KEY, 'granted');
}

/** Pages already open react through the store (US5-3). */
export function withdrawMapsConsent(storage: KeyValueStorage = deviceStorage()): void {
  store.set(false);
  writePreference(storage, KEY, 'withdrawn');
}

/** Subscribe to the choice outside React. */
export const subscribeMapsConsent = store.subscribe;

export function useMapsConsent(): boolean {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}
