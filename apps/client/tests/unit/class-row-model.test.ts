import { describe, expect, it } from '@jest/globals';

import { classRowModel } from '../../src/features/public-catalog/class-row-model';

// FR-008, FR-010: tone, duration and teacher photo of a schedule row.
const PHOTO = { id: 'media-1', altText: { fr: 'Maya', en: null }, width: 400, height: 400 };

function session(overrides: Record<string, unknown> = {}) {
  return {
    id: 'c1',
    title: { fr: 'Vinyasa', en: 'Vinyasa' },
    level: null,
    teacherId: 't1',
    teacherName: 'Maya',
    startsAt: '2026-10-12T16:30:00Z',
    endsAt: '2026-10-12T17:30:00Z',
    capacity: 10,
    bookedCount: 0,
    availableCount: 10,
    status: 'scheduled',
    version: 1,
    ...overrides,
  } as never;
}

const NO_PHOTOS = new Map();

describe('classRowModel tone', () => {
  it('is cancelled whatever the availability', () => {
    for (const availableCount of [0, 2]) {
      const model = classRowModel(session({ status: 'cancelled', availableCount }), NO_PHOTOS);
      expect(model.tone).toBe('cancelled');
    }
  });

  it('is full at 0 spots', () => {
    expect(classRowModel(session({ availableCount: 0 }), NO_PHOTOS).tone).toBe('full');
  });

  it('is few only when nearly full for the capacity (T148)', () => {
    const tone = (capacity: number, availableCount: number) =>
      classRowModel(session({ capacity, availableCount }), NO_PHOTOS).tone;
    expect(tone(10, 1)).toBe('few');
    expect(tone(10, 2)).toBe('few');
    expect(tone(20, 4)).toBe('few');
    expect(tone(2, 1)).toBe('few');
  });

  it('is normal when many spots remain or nobody has booked', () => {
    const tone = (capacity: number, availableCount: number) =>
      classRowModel(session({ capacity, availableCount }), NO_PHOTOS).tone;
    expect(tone(10, 3)).toBe('normal');
    expect(tone(20, 5)).toBe('normal');
    expect(tone(2, 2)).toBe('normal');
    expect(tone(1, 1)).toBe('normal');
  });
});

describe('classRowModel fields', () => {
  it('computes the duration in minutes', () => {
    expect(classRowModel(session(), NO_PHOTOS).durationMinutes).toBe(60);
    expect(
      classRowModel(session({ endsAt: '2026-10-12T17:15:00Z' }), NO_PHOTOS).durationMinutes,
    ).toBe(45);
  });

  it('looks the teacher photo up by teacher id, undefined when missing', () => {
    expect(classRowModel(session(), new Map([['t1', PHOTO]])).photo).toBe(PHOTO);
    expect(classRowModel(session(), new Map([['other', PHOTO]])).photo).toBeUndefined();
    expect(classRowModel(session(), new Map([['t1', null]])).photo).toBeUndefined();
  });

  it('passes through counts, level and teacher name', () => {
    const level = { id: 'l1', name: { fr: 'Débutant', en: 'Beginner' } };
    const model = classRowModel(session({ level, availableCount: 3 }), NO_PHOTOS);
    expect(model).toMatchObject({
      available: 3,
      capacity: 10,
      level: level.name,
      teacherName: 'Maya',
      teacherId: 't1',
    });
    expect(classRowModel(session(), NO_PHOTOS).level).toBeNull();
  });
});
