/** Appearance problem codes map to translated messages (feature 007: `locked_entry`). */
import { APPEARANCE_PROBLEM_CODES, ApiError } from '@iris/api-client';

import { problemKey, problemMessage } from '../../src/features/appearance/problem-messages';
import { initI18n } from '../../src/i18n';

describe('appearance problem messages', () => {
  it('knows locked_entry and no longer knows the 005 code', () => {
    expect(APPEARANCE_PROBLEM_CODES).toContain('locked_entry');
    expect(APPEARANCE_PROBLEM_CODES).not.toContain('appearance.menu_entry_required');
    expect(problemKey('locked_entry')).toBe('branding.errors.locked_entry');
    expect(problemKey('appearance.menu_entry_required')).toBe('branding.errors.generic');
  });

  it('shows the translated locked_entry message', async () => {
    const error = new ApiError('locked', 422, { code: 'locked_entry', field: 'menu[0].visible' });
    const fr = await initI18n('fr');
    expect(problemMessage(error, fr.t)).toMatch(/Accueil et Planning/);
    const en = await initI18n('en');
    expect(problemMessage(error, en.t)).toMatch(/Home and Schedule/);
  });
});
