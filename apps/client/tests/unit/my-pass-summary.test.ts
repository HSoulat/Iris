import { describe, expect, it, jest } from '@jest/globals';
import type { Booking, ClassSession, StudentPass } from '@iris/api-client';

// The helper lives beside the panel, which imports the router.
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));

import { myPassSummary } from '../../src/features/bookings/my-pass-panel';

// Feature 010 T043 (US6, FR-018; cancelling was withdrawn, FR-019): the pure summary behind the "My pass" panel.
const NOW = Date.parse('2026-10-14T10:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const at = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

function pass(id: string, over: Partial<StudentPass> = {}): StudentPass {
  return { id, remainingSessions: 4, status: 'active', expiresAt: at(30 * DAY), ...over };
}

function booking(id: string, classId: string, over: Partial<Booking> = {}): Booking {
  return {
    id,
    classId,
    status: 'confirmed',
    paymentStatus: null,
    createdAt: at(-DAY),
    expiresAt: null,
    cancellationOutcome: null,
    ...over,
  };
}

function session(id: string, offsetMs: number, priceMinor = 1500): ClassSession {
  return {
    id,
    title: { fr: `Cours ${id}`, en: `Class ${id}` },
    startsAt: at(offsetMs),
    priceMinor,
  } as ClassSession;
}

describe('myPassSummary passes', () => {
  it('lists only active passes with credits left and sums them', () => {
    const summary = myPassSummary({
      passes: [
        pass('a', { remainingSessions: 3 }),
        pass('b', { remainingSessions: 2 }),
        pass('empty', { remainingSessions: 0 }),
        pass('old', { status: 'expired' }),
        pass('spent', { status: 'exhausted', remainingSessions: 0 }),
        pass('ref', { status: 'refunded' }),
        pass('rev', { status: 'revoked' }),
      ],
      bookings: [],
      classes: new Map(),
      now: NOW,
    });
    expect(summary.passes.map((p) => p.id)).toEqual(['a', 'b']);
    expect(summary.totalRemaining).toBe(5);
  });

  it('flags a pass expiring within 7 days, boundary included', () => {
    const summary = myPassSummary({
      passes: [
        pass('soon', { expiresAt: at(3 * DAY) }),
        pass('edge', { expiresAt: at(7 * DAY) }),
        pass('later', { expiresAt: at(7 * DAY + 1000) }),
      ],
      bookings: [],
      classes: new Map(),
      now: NOW,
    });
    expect(summary.passes.map((p) => p.expiresSoon)).toEqual([true, true, false]);
  });

  it('has no passes and a zero total when nothing is active', () => {
    const summary = myPassSummary({ passes: [], bookings: [], classes: new Map(), now: NOW });
    expect(summary).toEqual({ passes: [], totalRemaining: 0, upcoming: [] });
  });
});

describe('myPassSummary upcoming bookings', () => {
  it('keeps at most 3 upcoming bookings, sorted by start time', () => {
    const classes = new Map<string, ClassSession | null>([
      ['c1', session('c1', 5 * DAY)],
      ['c2', session('c2', 2 * DAY)],
      ['c3', session('c3', 4 * DAY)],
      ['c4', session('c4', 3 * DAY)],
    ]);
    const summary = myPassSummary({
      passes: [],
      bookings: ['c1', 'c2', 'c3', 'c4'].map((c) => booking(`b-${c}`, c)),
      classes,
      now: NOW,
    });
    expect(summary.upcoming.map((u) => u.bookingId)).toEqual(['b-c2', 'b-c4', 'b-c3']);
    expect(summary.upcoming[0]).toMatchObject({ classId: 'c2', title: { fr: 'Cours c2' } });
  });

  it('leaves out cancelled bookings, past classes and unknown or missing classes', () => {
    const classes = new Map<string, ClassSession | null>([
      ['ok', session('ok', DAY)],
      ['past', session('past', -DAY)],
      ['gone', null],
    ]);
    const summary = myPassSummary({
      passes: [],
      bookings: [
        booking('b-ok', 'ok'),
        booking('b-cancelled', 'ok', { status: 'cancelled' }),
        booking('b-past', 'past'),
        booking('b-gone', 'gone'),
        booking('b-unknown', 'never-fetched'),
      ],
      classes,
      now: NOW,
    });
    expect(summary.upcoming.map((u) => u.bookingId)).toEqual(['b-ok']);
  });
});
