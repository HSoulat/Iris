/**
 * Light / Dark / Automatic (FR-036 to FR-038, research §2). Stored as `iris.appearance` on the
 * device only, never with the account; absent means Automatic. Switching calls
 * `Uniwind.setTheme`, which restyles in place without remounting, so form input and scroll
 * position survive. On web the `<html>` class mirrors `public/theme-boot.js`: Light/Dark set that class, and
 * Automatic sets the resolved device theme, as Uniwind's web runtime does, so it never flips later.
 */
import { useSyncExternalStore } from 'react';
import { Uniwind } from 'uniwind';

import {
  createPreferenceStore,
  deviceStorage,
  type KeyValueStorage,
  readPreference,
  writePreference,
} from './storage';

export type Appearance = 'light' | 'dark' | 'system';

export const APPEARANCES: readonly Appearance[] = ['light', 'dark', 'system'];

const KEY = 'iris.appearance';
const store = createPreferenceStore<Appearance>('system');

function parse(value: string | null): Appearance {
  return value === 'light' || value === 'dark' ? value : 'system';
}

function apply(appearance: Appearance) {
  Uniwind.setTheme(appearance);
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.classList.remove('light', 'dark');
  if (appearance === 'system') {
    root.classList.add(Uniwind.currentTheme === 'dark' ? 'dark' : 'light');
    root.style.colorScheme = 'light dark';
  } else {
    root.classList.add(appearance);
    root.style.colorScheme = appearance;
  }
}

export async function loadAppearance(storage: KeyValueStorage = deviceStorage()): Promise<Appearance> {
  const appearance = parse(await readPreference(storage, KEY));
  store.set(appearance);
  apply(appearance);
  return appearance;
}

export function setAppearance(appearance: Appearance, storage: KeyValueStorage = deviceStorage()): void {
  store.set(appearance);
  apply(appearance);
  writePreference(storage, KEY, appearance);
}

export function getAppearance(): Appearance {
  return store.get();
}

export function useAppearance(): Appearance {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}
