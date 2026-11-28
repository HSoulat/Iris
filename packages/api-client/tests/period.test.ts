import { describe, expect, it } from '@jest/globals';

import {
  instantToStudioWallTime,
  MAX_PERIOD_DAYS,
  shiftDate,
  startOfStudioDay,
  studioLocalDate,
  studioPeriod,
  studioWallTimeToInstant,
} from '../src/period';

// Studio-local periods for finance and stats (FR-026, FR-068): ISO dates, both inclusive.
const PARIS = 'Europe/Paris';

describe('studioLocalDate', () => {
  it('uses the studio calendar day, not UTC', () => {
    // 22:30 UTC on 30 September is 00:30 on 1 October in Paris.
    expect(studioLocalDate(new Date('2026-09-30T22:30:00Z'), PARIS)).toBe('2026-10-01');
    expect(studioLocalDate(new Date('2026-09-30T22:30:00Z'), 'America/New_York')).toBe('2026-09-30');
  });
});

describe('studioPeriod("week")', () => {
  it('runs Monday to Sunday around today', () => {
    // Wednesday 14 October 2026
    expect(studioPeriod('week', new Date('2026-10-14T10:00:00Z'), PARIS)).toEqual({
      fromDate: '2026-10-12',
      toDate: '2026-10-18',
    });
  });

  it('treats Sunday as the last day and Monday as the first', () => {
    expect(studioPeriod('week', new Date('2026-10-18T12:00:00Z'), PARIS).fromDate).toBe('2026-10-12');
    expect(studioPeriod('week', new Date('2026-10-19T12:00:00Z'), PARIS).fromDate).toBe('2026-10-19');
  });

  it('is right on the DST weekends in Paris', () => {
    // Spring forward: Sunday 29 March 2026, 02:00 → 03:00.
    expect(studioPeriod('week', new Date('2026-03-29T00:30:00Z'), PARIS)).toEqual({
      fromDate: '2026-03-23',
      toDate: '2026-03-29',
    });
    // 22:30 UTC on Sunday 29 March is already Monday 30 March, 00:30 CEST.
    expect(studioPeriod('week', new Date('2026-03-29T22:30:00Z'), PARIS).fromDate).toBe('2026-03-30');
    // Fall back: Sunday 25 October 2026, 03:00 → 02:00; 22:30 UTC is 23:30 CET, still Sunday.
    expect(studioPeriod('week', new Date('2026-10-25T22:30:00Z'), PARIS)).toEqual({
      fromDate: '2026-10-19',
      toDate: '2026-10-25',
    });
  });
});

describe('studioPeriod("month")', () => {
  it.each([
    ['2026-10-14T10:00:00Z', '2026-10-01', '2026-10-31'],
    ['2026-04-30T21:59:00Z', '2026-04-01', '2026-04-30'],
    // 22:00 UTC on 30 April is 1 May in Paris.
    ['2026-04-30T22:00:00Z', '2026-05-01', '2026-05-31'],
    ['2027-02-10T10:00:00Z', '2027-02-01', '2027-02-28'],
    ['2028-02-10T10:00:00Z', '2028-02-01', '2028-02-29'],
    ['2026-12-31T22:59:00Z', '2026-12-01', '2026-12-31'],
  ])('%s → %s..%s', (now, fromDate, toDate) => {
    expect(studioPeriod('month', new Date(now), PARIS)).toEqual({ fromDate, toDate });
  });
});

describe('studioPeriod("custom")', () => {
  const today = new Date('2026-10-14T10:00:00Z');

  it('returns the chosen range', () => {
    expect(
      studioPeriod('custom', today, PARIS, { fromDate: '2026-09-01', toDate: '2026-09-30' }),
    ).toEqual({ fromDate: '2026-09-01', toDate: '2026-09-30' });
  });

  it('accepts a single day and exactly 366 days', () => {
    expect(
      studioPeriod('custom', today, PARIS, { fromDate: '2026-10-14', toDate: '2026-10-14' }),
    ).toEqual({ fromDate: '2026-10-14', toDate: '2026-10-14' });
    expect(MAX_PERIOD_DAYS).toBe(366);
    expect(() =>
      studioPeriod('custom', today, PARIS, { fromDate: '2027-01-01', toDate: '2027-12-31' }),
    ).not.toThrow();
    expect(() =>
      studioPeriod('custom', today, PARIS, { fromDate: '2028-01-01', toDate: '2028-12-31' }),
    ).not.toThrow();
  });

  it('rejects a range over 366 days, a reversed range, and malformed dates', () => {
    expect(() =>
      studioPeriod('custom', today, PARIS, { fromDate: '2027-01-01', toDate: '2028-01-02' }),
    ).toThrow(RangeError);
    expect(() =>
      studioPeriod('custom', today, PARIS, { fromDate: '2026-10-02', toDate: '2026-10-01' }),
    ).toThrow(RangeError);
    expect(() =>
      studioPeriod('custom', today, PARIS, { fromDate: '2026-02-30', toDate: '2026-03-01' }),
    ).toThrow(RangeError);
    expect(() => studioPeriod('custom', today, PARIS)).toThrow(RangeError);
  });
});

describe('shiftDate and startOfStudioDay', () => {
  it('shifts across month and year ends', () => {
    expect(shiftDate('2026-12-28', 7)).toBe('2027-01-04');
    expect(shiftDate('2024-03-01', -1)).toBe('2024-02-29');
  });

  it('returns the instant of local midnight, including DST days in Paris', () => {
    expect(startOfStudioDay('2026-10-14', 'Europe/Paris').toISOString()).toBe('2026-10-13T22:00:00.000Z');
    expect(startOfStudioDay('2026-01-14', 'Europe/Paris').toISOString()).toBe('2026-01-13T23:00:00.000Z');
    // 25 October 2026: clocks go back at 03:00; midnight is still in summer time.
    expect(startOfStudioDay('2026-10-25', 'Europe/Paris').toISOString()).toBe('2026-10-24T22:00:00.000Z');
    expect(startOfStudioDay('2026-10-26', 'Europe/Paris').toISOString()).toBe('2026-10-25T23:00:00.000Z');
    expect(startOfStudioDay('2026-03-29', 'Europe/Paris').toISOString()).toBe('2026-03-28T23:00:00.000Z');
  });
});

// Feature 004 (research §2): Planning works in studio wall time and converts at the API edge.
describe('studioWallTimeToInstant', () => {
  it('round-trips an ordinary evening time', () => {
    const result = studioWallTimeToInstant('2026-10-14', '18:00', PARIS);
    expect(result).toEqual({ instant: new Date('2026-10-14T16:00:00Z') });
    if (!('instant' in result)) throw new Error('expected an instant');
    expect(instantToStudioWallTime(result.instant, PARIS)).toEqual({ date: '2026-10-14', time: '18:00' });
  });

  it('uses the winter offset after the October change', () => {
    expect(studioWallTimeToInstant('2026-10-27', '18:00', PARIS)).toEqual({
      instant: new Date('2026-10-27T17:00:00Z'),
    });
  });

  it('reports a time skipped by the spring-forward change', () => {
    expect(studioWallTimeToInstant('2026-03-29', '02:30', PARIS)).toEqual({ error: 'nonexistent' });
  });

  it('picks the first occurrence of a time repeated in autumn', () => {
    // 02:30 happens twice on 25 October 2026; the first is still summer time (UTC+2).
    expect(studioWallTimeToInstant('2026-10-25', '02:30', PARIS)).toEqual({
      instant: new Date('2026-10-25T00:30:00Z'),
    });
  });

  it('keeps a class length real across the change', () => {
    const start = studioWallTimeToInstant('2026-10-25', '01:30', PARIS);
    if (!('instant' in start)) throw new Error('expected an instant');
    const end = new Date(start.instant.getTime() + 60 * 60_000);
    expect(instantToStudioWallTime(end, PARIS)).toEqual({ date: '2026-10-25', time: '02:30' });
    expect(end.toISOString()).toBe('2026-10-25T00:30:00.000Z');
  });

  it('rejects malformed input', () => {
    expect(() => studioWallTimeToInstant('2026-10-14', '25:00', PARIS)).toThrow(RangeError);
    expect(() => studioWallTimeToInstant('2026-02-30', '10:00', PARIS)).toThrow(RangeError);
  });
});

describe('instantToStudioWallTime', () => {
  it('reads the studio date and time, not the device ones', () => {
    expect(instantToStudioWallTime(new Date('2026-09-30T22:30:00Z'), PARIS)).toEqual({
      date: '2026-10-01',
      time: '00:30',
    });
    expect(instantToStudioWallTime('2026-09-30T22:30:00Z', 'America/New_York')).toEqual({
      date: '2026-09-30',
      time: '18:30',
    });
  });
});
