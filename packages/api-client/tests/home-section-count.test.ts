import { describe, expect, it } from '@jest/globals';

import {
  DEFAULT_HOME_CLASS_COUNT,
  HOME_SECTION_KEYS,
  MAX_HOME_CLASS_COUNT,
  type HomeSection,
} from '../src';

// Feature 010 T099: `count` is optional, only meaningful on `upcoming_classes`.
describe('home section count', () => {
  it('is optional and defaults to 5, at most 12', () => {
    const plain: HomeSection = { key: 'upcoming_classes', visible: true };
    const counted: HomeSection = { key: 'upcoming_classes', visible: true, count: 12 };
    expect(plain.count).toBeUndefined();
    expect(counted.count).toBe(MAX_HOME_CLASS_COUNT);
    expect(DEFAULT_HOME_CLASS_COUNT).toBe(5);
  });
});

// Feature 010 T183: `next_class` is the first home-section key and carries no `count`.
describe('next_class home section key', () => {
  it('is listed first in HOME_SECTION_KEYS', () => {
    expect(HOME_SECTION_KEYS[0]).toBe('next_class');
    expect(HOME_SECTION_KEYS).toHaveLength(6);
    const section: HomeSection = { key: 'next_class', visible: false };
    expect(section.count).toBeUndefined();
  });
});
