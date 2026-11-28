import { describe, expect, it } from '@jest/globals';
import { HOME_SECTION_KEYS } from '@iris/api-client';

import { homeSectionTone } from '../../src/features/public-catalog/home-section-tone';

// T168: a section's band tone follows its content (design system bands), not its position.
describe('homeSectionTone', () => {
  it('puts every section that shows cards on surface, in any order', () => {
    for (const key of HOME_SECTION_KEYS) expect(homeSectionTone(key)).toBe('surface');
  });

  it('puts the flat "no classes" empty state on section', () => {
    expect(homeSectionTone('upcoming_classes', { noClasses: true })).toBe('section');
    expect(homeSectionTone('news', { noClasses: true })).toBe('surface');
  });
});
