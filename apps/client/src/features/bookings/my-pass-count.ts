/**
 * The sessions left across the student's active passes, shown on the "My pass" button
 * (feature 010 T108). One module-level store feeds every mounted button (header and footer), so a
 * page load reads the passes once, however many buttons it renders; re-renders never refetch.
 * It refreshes only on an explicit `refreshMyPassCount()` (live update) or when the panel, which
 * reads the passes anyway, publishes its fresh total with `setMyPassCount()`.
 */
import { useEffect, useSyncExternalStore } from 'react';
import type { StudentPass } from '@iris/api-client';

import { studentClient } from './api';

/** Sum of `remainingSessions` over active passes with sessions left. */
export function totalRemainingSessions(passes: StudentPass[]): number {
  return passes
    .filter((pass) => pass.status === 'active' && pass.remainingSessions > 0)
    .reduce((sum, pass) => sum + pass.remainingSessions, 0);
}

let count = 0;
let loaded = false;
let inFlight = false;
let generation = 0;
let owner: string | null | undefined;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

/** Publishes a total the caller already knows (the open panel's own read). */
export function setMyPassCount(next: number): void {
  count = next;
  loaded = true;
  emit();
}

/** Reads the passes now (one request at a time); a failure leaves the previous count. */
export function refreshMyPassCount(): void {
  if (inFlight) return;
  inFlight = true;
  const mine = generation;
  let request: Promise<{ items: StudentPass[] }>;
  try {
    request = studentClient().listPasses();
  } catch {
    inFlight = false;
    loaded = true;
    return;
  }
  request.then(
    (passes) => {
      inFlight = false;
      if (mine === generation) setMyPassCount(totalRemainingSessions(passes.items));
    },
    () => {
      inFlight = false;
      // No retry loop: the button falls back to its label alone until the next explicit refresh.
      if (mine === generation) loaded = true;
    },
  );
}

/** Forgets the count (sign-out, tests). */
export function resetMyPassCount(): void {
  count = 0;
  loaded = false;
  inFlight = false;
  generation += 1;
  owner = undefined;
  emit();
}

/**
 * The count for a button of the given signed-in student (`null`: none). The store belongs to one
 * user at a time: a change of user, sign-out included, drops the count and cancels a pending read.
 * The first enabled mount of a user triggers the single initial read.
 */
export function useMyPassCount(userId: string | null): number {
  useEffect(() => {
    if (owner !== userId) {
      resetMyPassCount();
      owner = userId;
    }
    if (userId !== null && !loaded && !inFlight) refreshMyPassCount();
  }, [userId]);
  const value = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => count,
    () => 0,
  );
  return owner === userId ? value : 0;
}
