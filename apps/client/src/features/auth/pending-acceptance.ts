/**
 * Web registration (feature 014, FR-008): the agreement version accepted before leaving for the
 * identity provider is kept in session storage, then posted to `/me/agreement-acceptances`
 * once the person is back and signed in. A failed post keeps it for the next load.
 */
import { privacyClient } from '../privacy/api';

const KEY = 'iris.pendingAgreementAcceptance';

function storage(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}

export function storePendingAcceptance(version: number): void {
  try {
    storage()?.setItem(KEY, String(version));
  } catch {
    // Storage blocked: the agreement gate asks again after sign-in.
  }
}

export function readPendingAcceptance(): number | null {
  try {
    const value = Number(storage()?.getItem(KEY));
    return Number.isInteger(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

export function clearPendingAcceptance(): void {
  try {
    storage()?.removeItem(KEY);
  } catch {
    // Nothing to clear.
  }
}

let flushing = false;

/** Post the stored acceptance, if any, then clear it; a failure keeps it for a retry. */
export async function flushPendingAcceptance(): Promise<boolean> {
  const version = readPendingAcceptance();
  if (version === null || flushing) return false;
  flushing = true;
  try {
    await privacyClient().acceptAgreement(version);
    clearPendingAcceptance();
    return true;
  } catch {
    return false;
  } finally {
    flushing = false;
  }
}
