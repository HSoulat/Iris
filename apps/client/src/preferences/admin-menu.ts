/**
 * Collapsed or expanded admin sidebar (FR-002). Stored as `iris.adminMenu` on the device only.
 * Where storage is unavailable (private window, blocked site data) the menu starts expanded and
 * a choice lasts for the visit, in memory.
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

const KEY = 'iris.adminMenu';

/** On the web `localStorage` is synchronous, so a collapsed device never flashes expanded. */
function initialCollapsed(): boolean {
  if (Platform.OS !== 'web') return false;
  try {
    return globalThis.localStorage?.getItem(KEY) === 'collapsed';
  } catch {
    return false;
  }
}

const store = createPreferenceStore<boolean>(initialCollapsed());

/** Read the stored choice; a missing or unreadable value leaves the current one untouched. */
export async function loadAdminMenu(storage: KeyValueStorage = deviceStorage()): Promise<boolean> {
  const stored = await readPreference(storage, KEY);
  if (stored === 'collapsed') store.set(true);
  else if (stored === 'expanded') store.set(false);
  return store.get();
}

export function setAdminMenuCollapsed(
  collapsed: boolean,
  storage: KeyValueStorage = deviceStorage(),
): void {
  store.set(collapsed);
  writePreference(storage, KEY, collapsed ? 'collapsed' : 'expanded');
}

export function useAdminMenuCollapsed(): boolean {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}
