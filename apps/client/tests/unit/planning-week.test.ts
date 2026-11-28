import { describe, expect, it } from '@jest/globals';
import { startOfStudioDay, type AdminClass } from '@iris/api-client';

import { daySlots, placeClasses, visibleWeek } from '../../src/features/planning/week';

// Feature 004 (US2, T043): the Planning week in studio wall time (contracts/ui-contract.md).
const PARIS = 'Europe/Paris';

function klass(id: string, startsAt: string, minutes = 60): AdminClass {
  return {
    id,
    title: { fr: id },
    teacherId: 't',
    teacherName: 'T',
    startsAt,
    endsAt: new Date(Date.parse(startsAt) + minutes * 60_000).toISOString(),
    capacity: 10,
    bookedCount: 0,
    availableCount: 10,
    status: 'scheduled',
    version: 1,
    locationId: null,
    seriesId: null,
    seriesPosition: null,
    seriesSize: null,
    seriesCustomized: false,
    teacherActive: true,
  };
}

describe('visibleWeek', () => {
  it('shows Monday 19 to Sunday 25 October for Wednesday 21 October 2026', () => {
    const week = visibleWeek('2026-10-21', PARIS);
    expect(week.days).toEqual([
      '2026-10-19',
      '2026-10-20',
      '2026-10-21',
      '2026-10-22',
      '2026-10-23',
      '2026-10-24',
      '2026-10-25',
    ]);
  });

  it('asks the API for local midnight Monday to local midnight next Monday', () => {
    const week = visibleWeek('2026-10-19', PARIS);
    expect(week.from).toBe(startOfStudioDay('2026-10-19', PARIS).toISOString());
    expect(week.to).toBe(startOfStudioDay('2026-10-26', PARIS).toISOString());
    // The DST change on 25 October makes this week 169 hours long.
    expect(Date.parse(week.to) - Date.parse(week.from)).toBe(169 * 3_600_000);
  });
});

describe('daySlots', () => {
  it('has 68 wall-clock slots from 06:00 to 22:45 on every day, DST included', () => {
    const slots = daySlots();
    expect(slots).toHaveLength(68);
    expect(slots[0]).toBe('06:00');
    expect(slots.at(-1)).toBe('22:45');
    expect(new Set(slots).size).toBe(68);
  });
});

describe('placeClasses', () => {
  it('puts three overlapping classes side by side and the fourth into "+1"', () => {
    const day = '2026-10-20';
    const classes = ['a', 'b', 'c', 'd'].map((id, index) =>
      klass(id, `2026-10-20T16:${String(index * 10).padStart(2, '0')}:00Z`),
    );
    const placement = placeClasses(day, classes, PARIS);
    expect(placement.placed.map((placed) => [placed.item.id, placed.lane, placed.lanes])).toEqual([
      ['a', 0, 3],
      ['b', 1, 3],
      ['c', 2, 3],
    ]);
    expect(placement.overflow.map((item) => item.id)).toEqual(['d']);
  });

  it('reuses a lane once a class has ended', () => {
    const classes = [klass('a', '2026-10-20T16:00:00Z'), klass('b', '2026-10-20T17:00:00Z')];
    const placement = placeClasses('2026-10-20', classes, PARIS);
    expect(placement.placed.map((placed) => [placed.item.id, placed.lane, placed.lanes])).toEqual([
      ['a', 0, 1],
      ['b', 0, 1],
    ]);
  });

  it('sends classes before 06:00 or from 23:00 to the edge markers', () => {
    const classes = [
      klass('dawn', '2026-10-20T03:30:00Z'), // 05:30 in Paris
      klass('night', '2026-10-20T21:00:00Z'), // 23:00 in Paris
      klass('evening', '2026-10-20T16:00:00Z'),
    ];
    const placement = placeClasses('2026-10-20', classes, PARIS);
    expect(placement.before.map((item) => item.id)).toEqual(['dawn']);
    expect(placement.after.map((item) => item.id)).toEqual(['night']);
    expect(placement.placed.map((placed) => placed.item.id)).toEqual(['evening']);
  });

  it('places a class on the DST day by its wall-clock time', () => {
    // 18:00 on Sunday 25 October 2026 is 17:00 UTC (winter time).
    const placement = placeClasses('2026-10-25', [klass('sunday', '2026-10-25T17:00:00Z')], PARIS);
    expect(placement.placed[0]).toMatchObject({ start: 18 * 60, end: 19 * 60 });
  });
});
