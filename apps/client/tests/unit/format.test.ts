import { describe, expect, it } from '@jest/globals';

import {
  formatDate,
  formatDateTime,
  formatDuration,
  formatMoney,
  formatShortDate,
  formatTime,
  formatTimeZoneName,
  formatWeekdayShort,
  formatWeekRange,
} from '../../src/i18n/format';

// FR-049: formats per language, always in the studio time zone. NBSP keeps "€" attached.
const PARIS = 'Europe/Paris';
const MONDAY_EVENING = '2024-10-14T16:30:00Z'; // 18:30 in Paris (summer time)

describe('formatDateTime', () => {
  it('formats French as "lundi 14 octobre, 18 h 30"', () => {
    expect(formatDateTime(MONDAY_EVENING, 'fr', PARIS)).toBe('lundi 14 octobre, 18 h 30');
  });

  it('formats English as "Monday 14 October, 6:30 pm"', () => {
    expect(formatDateTime(MONDAY_EVENING, 'en', PARIS)).toBe('Monday 14 October, 6:30 pm');
  });

  it('pads French minutes and keeps the 24-hour clock', () => {
    expect(formatTime('2024-10-14T07:05:00Z', 'fr', PARIS)).toBe('9 h 05');
    expect(formatTime('2024-10-14T07:05:00Z', 'en', PARIS)).toBe('9:05 am');
  });

  it('uses the studio day, not the visitor day, near midnight (edge case)', () => {
    // 23:30 UTC on 14 October is 01:30 on 15 October in Paris.
    expect(formatDate('2024-10-14T23:30:00Z', 'fr', PARIS)).toBe('mardi 15 octobre');
    expect(formatDateTime('2024-10-14T23:30:00Z', 'en', PARIS)).toBe('Tuesday 15 October, 1:30 am');
    expect(formatDateTime('2024-10-14T23:30:00Z', 'en', 'America/New_York')).toBe(
      'Monday 14 October, 7:30 pm',
    );
  });

  it('names the studio time zone', () => {
    expect(formatTimeZoneName(MONDAY_EVENING, 'en', PARIS)).toMatch(/Central European/);
    expect(formatTimeZoneName(MONDAY_EVENING, 'fr', PARIS)).toMatch(/Europe centrale/);
  });
});

describe('formatMoney', () => {
  it('formats minor units per language', () => {
    expect(formatMoney(1500, 'EUR', 'fr')).toBe('15,00 €');
    expect(formatMoney(1500, 'EUR', 'en')).toBe('€15.00');
  });

  it('handles negative amounts and currencies without minor units', () => {
    expect(formatMoney(-250, 'EUR', 'fr')).toBe('-2,50 €');
    expect(formatMoney(1500, 'JPY', 'en')).toBe('JP¥1,500');
  });
});

// Feature 004 (T057): Planning formats, French conventions, Monday-first weeks.
describe('Planning formats', () => {
  it('formats a short date as "mar. 14 oct." / "Tue 14 Oct"', () => {
    // 13 October 2026 is a Tuesday.
    expect(formatShortDate('2026-10-13T16:00:00Z', 'fr', PARIS)).toBe('mar. 13 oct.');
    expect(formatShortDate('2026-10-13T16:00:00Z', 'en', PARIS)).toBe('Tue 13 Oct');
  });

  it('uses the studio day for short dates, not the device day', () => {
    // 22:30 UTC on 13 October is already Wednesday 14 in Paris, still Tuesday 13 in New York.
    expect(formatShortDate('2026-10-13T22:30:00Z', 'fr', PARIS)).toBe('mer. 14 oct.');
    expect(formatShortDate('2026-10-13T22:30:00Z', 'fr', 'America/New_York')).toBe('mar. 13 oct.');
  });

  it('formats week ranges in both languages', () => {
    expect(formatWeekRange('2026-10-12', '2026-10-18', 'fr')).toBe('12 – 18 oct. 2026');
    expect(formatWeekRange('2026-10-12', '2026-10-18', 'en')).toBe('12–18 Oct 2026');
    expect(formatWeekRange('2026-10-26', '2026-11-01', 'fr')).toBe('26 oct. – 1 nov. 2026');
    expect(formatWeekRange('2026-10-26', '2026-11-01', 'en')).toBe('26 Oct – 1 Nov 2026');
    expect(formatWeekRange('2026-12-28', '2027-01-03', 'fr')).toBe('28 déc. 2026 – 3 janv. 2027');
  });

  it('formats durations as "1 h 15" / "1 h 15 min" and "45 min"', () => {
    expect(formatDuration(75, 'fr')).toBe('1 h 15');
    expect(formatDuration(75, 'en')).toBe('1 h 15 min');
    expect(formatDuration(45, 'fr')).toBe('45 min');
    expect(formatDuration(45, 'en')).toBe('45 min');
    expect(formatDuration(60, 'fr')).toBe('1 h');
  });
});

describe('formatWeekdayShort (feature 010)', () => {
  it('gives the short weekday in the studio time zone', () => {
    expect(formatWeekdayShort(MONDAY_EVENING, 'en', PARIS)).toBe('Mon');
    expect(formatWeekdayShort(MONDAY_EVENING, 'fr', PARIS)).toBe('lun.');
    // 23:30 UTC on Monday is already Tuesday in Paris.
    expect(formatWeekdayShort('2024-10-14T23:30:00Z', 'en', PARIS)).toBe('Tue');
  });
});
