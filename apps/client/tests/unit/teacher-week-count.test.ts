import { describe, expect, it } from '@jest/globals';

import {
  classesThisWeekByTeacher,
  studioWeekWindow,
} from '../../src/features/public-catalog/teacher-week-count';

// FR-039: the count is of the scheduled classes of the current studio week (Monday to Sunday,
// Europe/Paris), grouped by teacher.
const PARIS = 'Europe/Paris';
const NOW = new Date('2026-10-15T10:00:00+02:00'); // a Thursday; the week is 12-18 October

function cls(teacherId: string, startsAt: string, status = 'scheduled') {
  return { teacherId, startsAt, status };
}

describe('studioWeekWindow', () => {
  it('runs from Monday 00:00 studio time to the next Monday, exclusive', () => {
    expect(studioWeekWindow(NOW, PARIS)).toEqual({
      from: '2026-10-11T22:00:00.000Z',
      to: '2026-10-18T22:00:00.000Z',
    });
  });
});

describe('classesThisWeekByTeacher', () => {
  it('counts only scheduled classes, grouped by teacher', () => {
    const counts = classesThisWeekByTeacher(
      [
        cls('a', '2026-10-13T18:00:00+02:00'),
        cls('a', '2026-10-15T09:00:00+02:00'),
        cls('a', '2026-10-16T09:00:00+02:00', 'cancelled'),
        cls('b', '2026-10-17T09:00:00+02:00'),
        cls('b', '2026-10-17T10:00:00+02:00', 'completed'),
        cls('c', '2026-10-14T09:00:00+02:00', 'archived'),
      ],
      NOW,
      PARIS,
    );
    expect(counts).toEqual({ a: 2, b: 1 });
  });

  it('includes the first and last studio minute of the week and excludes the neighbours', () => {
    const counts = classesThisWeekByTeacher(
      [
        cls('a', '2026-10-11T23:59:00+02:00'), // Sunday before
        cls('a', '2026-10-12T00:00:00+02:00'), // Monday 00:00
        cls('a', '2026-10-18T23:59:00+02:00'), // Sunday last minute
        cls('a', '2026-10-19T00:00:00+02:00'), // next Monday
      ],
      NOW,
      PARIS,
    );
    expect(counts).toEqual({ a: 2 });
  });

  it('returns an empty record without classes', () => {
    expect(classesThisWeekByTeacher([], NOW, PARIS)).toEqual({});
  });
});
