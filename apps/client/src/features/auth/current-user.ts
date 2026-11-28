/**
 * Who is signed in, for the public header's sign-in action or personal menu (FR-007, FR-016).
 * The answer is shared by every screen and refreshed only on sign-in or sign-out, so the
 * header does not refetch `/me` on each navigation. A 401, a missing API origin, or a network
 * failure all mean "signed out" for display purposes; protected screens still rely on the API.
 */
import { useSyncExternalStore } from 'react';
import type { CurrentUser } from '@iris/api-client';

import { applyAccountLanguage, setAccountLanguageSaver } from '../../preferences/language';
import { studentClient } from '../bookings/api';
import { setAgreementRequiredHandler } from '../privacy/agreement-gate';
import { flushPendingAcceptance } from './pending-acceptance';

type SessionState =
  | { status: 'unknown' }
  | { status: 'signed-out' }
  | { status: 'signed-in'; user: CurrentUser };

let state: SessionState = { status: 'unknown' };
let pending: Promise<void> | null = null;
const listeners = new Set<() => void>();

function set(next: SessionState) {
  state = next;
  if (next.status === 'signed-in') {
    setAccountLanguageSaver((language) =>
      studentClient().updateMyPreferences({ preferredLanguage: language }),
    );
    void applyAccountLanguage(next.user.preferredLanguage);
  } else {
    setAccountLanguageSaver(null);
  }
  for (const listener of listeners) listener();
}

/** Ask the API once who is signed in; later calls reuse the answer until `refreshSession`. */
export function loadSession(): Promise<void> {
  pending ??= (async () => {
    try {
      const user = await studentClient().getCurrentUser();
      set({ status: 'signed-in', user });
      // Web registration: post the agreement accepted before the redirect (retried next load).
      void flushPendingAcceptance().then((posted) => {
        if (posted) void refreshSession();
      });
    } catch {
      set({ status: 'signed-out' });
    }
  })();
  return pending;
}

/** The signed-in user when already known, without a request. */
export function getCurrentSession(): CurrentUser | null {
  return state.status === 'signed-in' ? state.user : null;
}

export function refreshSession(): Promise<void> {
  pending = null;
  return loadSession();
}

/** A 428 from any service: the student must accept the agreement before anything else. */
export function markAgreementRequired() {
  if (state.status === 'signed-in' && !state.user.agreementAcceptanceRequired) {
    set({ status: 'signed-in', user: { ...state.user, agreementAcceptanceRequired: true } });
  }
}
setAgreementRequiredHandler(markAgreementRequired);

export function clearSession() {
  pending = Promise.resolve();
  set({ status: 'signed-out' });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  void loadSession();
  return () => listeners.delete(listener);
}

export function useSession(): SessionState {
  return useSyncExternalStore(
    subscribe,
    () => state,
    () => state,
  );
}

/** The role-appropriate home: the admin area for owners and professors, bookings otherwise. */
export function homeFor(user: CurrentUser): string {
  return user.roles.includes('owner') || user.roles.includes('professor') ? '/admin' : '/bookings';
}
