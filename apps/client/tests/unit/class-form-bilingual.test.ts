import { describe, expect, it } from '@jest/globals';
import type { AdminClass } from '@iris/api-client';

import {
  changedFields,
  initialValues,
  toClassInput,
  valuesFromClass,
} from '../../src/features/planning/class-form-model';

// Feature 002 (T126, FR-051): the class editor carries the English title and description.
const CONTEXT = { timeZone: 'Europe/Paris', currency: 'EUR' };

const item = {
  id: 'c1',
  title: { fr: 'Vinyasa', en: 'Vinyasa flow' },
  description: { fr: 'Fluide', en: 'Flowing' },
  startsAt: '2026-10-06T16:00:00Z',
  endsAt: '2026-10-06T17:00:00Z',
  teacherId: 't1',
  level: null,
  locationId: null,
  capacity: 10,
  priceMinor: 1500,
} as unknown as AdminClass;

describe('class form, English fields', () => {
  it('fills both languages when editing, and empty English when there is none', () => {
    expect(valuesFromClass(item, CONTEXT)).toMatchObject({
      titleEn: 'Vinyasa flow',
      descriptionEn: 'Flowing',
    });
    const noEnglish = {
      ...item,
      title: { fr: 'Vinyasa', en: null },
      description: { fr: 'Fluide', en: null },
    };
    expect(valuesFromClass(noEnglish as AdminClass, CONTEXT)).toMatchObject({
      titleEn: '',
      descriptionEn: '',
    });
  });

  it('sends the English description only when it is filled', () => {
    const base = { ...valuesFromClass(item, CONTEXT), date: '2026-10-06', time: '18:00' };
    expect(toClassInput(base, CONTEXT)).toMatchObject({ descriptionEn: 'Flowing' });
    const cleared = toClassInput({ ...base, descriptionEn: ' ' }, CONTEXT);
    expect(cleared).not.toHaveProperty('descriptionEn');
    expect(initialValues('t1').descriptionEn).toBe('');
  });

  it('sends an emptied English description as an empty string to clear it', () => {
    const base = { ...valuesFromClass(item, CONTEXT), date: '2026-10-06', time: '18:00' };
    const before = toClassInput(base, CONTEXT);
    const after = toClassInput({ ...base, descriptionEn: '' }, CONTEXT);
    expect(changedFields(before, after)).toEqual({ descriptionEn: '' });
  });
});
