/**
 * Device storage for preferences: `localStorage` on web, AsyncStorage on native. Every access
 * may fail (private mode, blocked site data); callers treat failure as "nothing stored" and
 * keep the choice in memory for the page lifetime.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';

export type KeyValueStorage = {
  getItem(key: string): string | null | Promise<string | null>;
  setItem(key: string, value: string): void | Promise<void>;
};

const webStorage: KeyValueStorage = {
  getItem: (key) => globalThis.localStorage.getItem(key),
  setItem: (key, value) => globalThis.localStorage.setItem(key, value),
};

export function deviceStorage(): KeyValueStorage {
  return Platform.OS === 'web' ? webStorage : AsyncStorage;
}

export async function readPreference(storage: KeyValueStorage, key: string): Promise<string | null> {
  try {
    return await storage.getItem(key);
  } catch {
    return null;
  }
}

export function writePreference(storage: KeyValueStorage, key: string, value: string): void {
  try {
    Promise.resolve(storage.setItem(key, value)).catch(() => undefined);
  } catch {
    // Storage blocked: the choice lasts until the page is closed (spec edge case).
  }
}

/** A tiny observable value for `useSyncExternalStore`. */
export function createPreferenceStore<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next: T) {
      if (Object.is(next, value)) return;
      value = next;
      listeners.forEach((listener) => listener());
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
