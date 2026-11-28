/**
 * The signed-in student's next booked classes for the home "Your next class" band (feature 010,
 * FR-024a, T137): the same bookings read and "upcoming" rule as the My pass panel (not
 * cancelled or expired, class not started, soonest first, at most three), as public classes so
 * they render as class rows. It loads only when signed in and refreshes on live updates.
 *
 * `status` is `idle` (not signed in: nothing to wait for), `loading` (the read is pending),
 * `ready` (`items` holds the bookings, possibly none) or `failed` (the host falls back to the
 * public class). A failed class lookup leaves that booking out, as in the panel.
 */
import { useCallback, useRef } from 'react';
import type { ClassSession, StudentClient } from '@iris/api-client';

import { useSession } from '../auth/current-user';
import { useLiveUpdates } from '../notifications/use-live-updates';
import { classesById } from './class-lookup';
import { myPassSummary } from './my-pass-panel';
import { useStudentResource } from './use-bookings';

export type MyBookedClasses =
  | { status: 'idle' | 'loading' | 'failed'; items: ClassSession[] }
  | { status: 'ready'; items: ClassSession[] };

const NONE: ClassSession[] = [];

export function useMyBookedClasses(): MyBookedClasses {
  const signedIn = useSession().status === 'signed-in';
  const load = useCallback(
    async (client: StudentClient, signal: AbortSignal): Promise<ClassSession[]> => {
      if (!signedIn) return NONE;
      const bookings = await client.listBookings(signal);
      const classes = new Map<string, ClassSession | null>();
      await Promise.all(
        [...new Set(bookings.items.map((b) => b.classId))].map(async (id) => {
          try {
            classes.set(id, (await classesById([id], signal)).get(id) ?? null);
          } catch {
            classes.set(id, null);
          }
        }),
      );
      const { upcoming } = myPassSummary({
        passes: [],
        bookings: bookings.items,
        classes,
        now: Date.now(),
      });
      return upcoming.flatMap((entry) => classes.get(entry.classId) ?? []);
    },
    [signedIn],
  );
  const { state, reload } = useStudentResource(load);
  useLiveUpdates(() => reload(), { authenticated: signedIn });
  // A live-update reload keeps showing the last bookings instead of blanking the band.
  const last = useRef<ClassSession[] | null>(null);
  if (!signedIn) {
    last.current = null;
    return { status: 'idle', items: NONE };
  }
  if (state.status === 'success') last.current = state.data;
  if (state.status === 'loading')
    return last.current
      ? { status: 'ready', items: last.current }
      : { status: 'loading', items: NONE };
  if (state.status === 'error') return { status: 'failed', items: NONE };
  return { status: 'ready', items: last.current ?? NONE };
}
