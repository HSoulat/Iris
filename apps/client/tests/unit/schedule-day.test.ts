import { describe, expect, it } from '@jest/globals';

import {
  classesOnDay,
  defaultDay,
  landingDay,
  resolveDay,
  shiftWeekKeepingWeekday,
} from '../../src/features/public-catalog/schedule-day';

// FR-004, FR-005: the selected day lives in the URL next to the week, in the studio time zone.
const PARIS = 'Europe/Paris';
const MONDAY = '2026-10-12';

describe('defaultDay', () => {
  it('is today when today falls in the shown week', () => {
    expect(defaultDay(MONDAY, '2026-10-15')).toBe('2026-10-15');
    expect(defaultDay(MONDAY, '2026-10-12')).toBe('2026-10-12');
    expect(defaultDay(MONDAY, '2026-10-18')).toBe('2026-10-18');
  });

  it('is the Monday of any other week', () => {
    expect(defaultDay(MONDAY, '2026-10-19')).toBe(MONDAY);
    expect(defaultDay(MONDAY, '2026-10-11')).toBe(MONDAY);
  });
});

describe('resolveDay', () => {
  it('keeps a valid day inside the week', () => {
    expect(resolveDay('2026-10-14', MONDAY, '2026-10-15')).toBe('2026-10-14');
    expect(resolveDay('2026-10-18', MONDAY, '2026-10-30')).toBe('2026-10-18');
  });

  it('falls back to the default when the day is missing', () => {
    expect(resolveDay(undefined, MONDAY, '2026-10-15')).toBe('2026-10-15');
    expect(resolveDay('', MONDAY, '2026-10-30')).toBe(MONDAY);
  });

  it('falls back to the default when the day is not a calendar date', () => {
    expect(resolveDay('tomorrow', MONDAY, '2026-10-15')).toBe('2026-10-15');
    expect(resolveDay('2026-02-30', MONDAY, '2026-10-30')).toBe(MONDAY);
    expect(resolveDay('2026-13-01', MONDAY, '2026-10-30')).toBe(MONDAY);
  });

  it('falls back to the default when the day is outside the week (edge)', () => {
    expect(resolveDay('2026-10-11', MONDAY, '2026-10-30')).toBe(MONDAY);
    expect(resolveDay('2026-10-19', MONDAY, '2026-10-15')).toBe('2026-10-15');
  });
});

describe('shiftWeekKeepingWeekday', () => {
  it('moves a week forward or back on the same weekday', () => {
    expect(shiftWeekKeepingWeekday('2026-10-15', 7)).toBe('2026-10-22');
    expect(shiftWeekKeepingWeekday('2026-10-15', -7)).toBe('2026-10-08');
  });

  it('crosses month and year ends', () => {
    expect(shiftWeekKeepingWeekday('2026-12-30', 7)).toBe('2027-01-06');
    expect(shiftWeekKeepingWeekday('2026-03-02', -7)).toBe('2026-02-23');
  });

  it('keeps the weekday across the autumn daylight-saving change', () => {
    // Paris leaves summer time on Sunday 25 October 2026 (a 25-hour day).
    expect(shiftWeekKeepingWeekday('2026-10-25', 7)).toBe('2026-11-01');
    expect(shiftWeekKeepingWeekday('2026-10-26', -7)).toBe('2026-10-19');
    expect(new Date('2026-10-25T00:00:00Z').getUTCDay()).toBe(
      new Date(`${shiftWeekKeepingWeekday('2026-10-25', 7)}T00:00:00Z`).getUTCDay(),
    );
  });

  it('keeps the weekday across the spring daylight-saving change', () => {
    // Paris enters summer time on Sunday 29 March 2026 (a 23-hour day).
    expect(shiftWeekKeepingWeekday('2026-03-29', -7)).toBe('2026-03-22');
    expect(shiftWeekKeepingWeekday('2026-03-23', 7)).toBe('2026-03-30');
  });
});

describe('classesOnDay', () => {
  const at = (startsAt: string) => ({ startsAt });

  it('keeps only the classes starting on the studio-local day', () => {
    const items = [
      at('2026-10-14T06:00:00Z'),
      at('2026-10-15T08:00:00Z'),
      at('2026-10-16T08:00:00Z'),
    ];
    expect(classesOnDay(items, '2026-10-15', PARIS)).toEqual([items[1]]);
    expect(classesOnDay(items, '2026-10-17', PARIS)).toEqual([]);
  });

  it('uses the studio day, not UTC, near midnight (edge)', () => {
    // 22:30 UTC on the 14th is 00:30 on the 15th in Paris (summer time).
    const late = at('2026-10-14T22:30:00Z');
    expect(classesOnDay([late], '2026-10-15', PARIS)).toEqual([late]);
    expect(classesOnDay([late], '2026-10-14', PARIS)).toEqual([]);
  });

  it('puts the boundaries of the 25-hour autumn day on the right days', () => {
    // Sunday 25 October 2026 runs from 22:00Z on the 24th to 23:00Z on the 25th.
    const first = at('2026-10-24T22:00:00Z'); // 00:00 CEST on the 25th
    const lastMinute = at('2026-10-25T22:59:00Z'); // 23:59 CET on the 25th
    const next = at('2026-10-25T23:00:00Z'); // 00:00 CET on the 26th
    const before = at('2026-10-24T21:59:00Z'); // 23:59 CEST on the 24th
    const items = [before, first, lastMinute, next];
    expect(classesOnDay(items, '2026-10-25', PARIS)).toEqual([first, lastMinute]);
    expect(classesOnDay(items, '2026-10-26', PARIS)).toEqual([next]);
    expect(classesOnDay(items, '2026-10-24', PARIS)).toEqual([before]);
  });

  it('puts the boundaries of the 23-hour spring day on the right days', () => {
    // Sunday 29 March 2026 runs from 23:00Z on the 28th to 22:00Z on the 29th.
    const first = at('2026-03-28T23:00:00Z');
    const last = at('2026-03-29T21:59:00Z');
    const next = at('2026-03-29T22:00:00Z');
    expect(classesOnDay([first, last, next], '2026-03-29', PARIS)).toEqual([first, last]);
    expect(classesOnDay([first, last, next], '2026-03-30', PARIS)).toEqual([next]);
  });

  it('keeps the input order and the item type', () => {
    const a = { startsAt: '2026-10-15T07:00:00Z', id: 'a' };
    const b = { startsAt: '2026-10-15T09:00:00Z', id: 'b' };
    expect(classesOnDay([a, b], '2026-10-15', PARIS).map((item) => item.id)).toEqual(['a', 'b']);
  });
});

describe('landingDay (T141)', () => {
  const days = ['2026-10-12', '2026-10-13', '2026-10-14', '2026-10-15', '2026-10-16'];
  it('keeps a day with classes', () => {
    expect(landingDay('2026-10-14', days, new Set(['2026-10-14', '2026-10-16']))).toBe(
      '2026-10-14',
    );
  });
  it('moves an empty day to the next day with classes', () => {
    expect(landingDay('2026-10-13', days, new Set(['2026-10-12', '2026-10-15']))).toBe(
      '2026-10-15',
    );
  });
  it('falls back to the earliest day with classes when none follows', () => {
    expect(landingDay('2026-10-16', days, new Set(['2026-10-12', '2026-10-14']))).toBe(
      '2026-10-12',
    );
  });
  it('keeps the day in an empty week', () => {
    expect(landingDay('2026-10-14', days, new Set())).toBe('2026-10-14');
  });
});
