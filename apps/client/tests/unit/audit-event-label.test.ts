import { beforeAll, describe, expect, it } from '@jest/globals';

import { auditEventLabel } from '../../src/features/admin/audit-event-label';
import { i18n, initI18n } from '../../src/i18n';

// Feature 007 (US10): the security log never shows a raw dotted event name.
beforeAll(async () => {
  await initI18n('en');
});

const label = (eventType: string) =>
  auditEventLabel(eventType, i18n.t.bind(i18n), (key) => i18n.exists(key));

describe('auditEventLabel', () => {
  it.each([
    ['auth.test_signin.succeeded', 'Test sign-in succeeded'],
    ['auth.test_signin.rejected', 'Test sign-in rejected'],
    ['auth.test_signin.signed_out', 'Test sign-in signed out'],
    ['auth.test_signin.reverified', 'Test sign-in re-verified'],
    ['auth.test_signin.switched', 'Test account switched'],
    ['appearance.published', 'Website appearance published'],
  ])('translates %s', (type, expected) => {
    expect(label(type)).toBe(expected);
  });

  it('falls back to a generic translated label for an unknown event type', async () => {
    expect(label('something.new.happened')).toBe('Security event');
    await i18n.changeLanguage('fr');
    expect(label('something.new.happened')).toBe('Événement de sécurité');
    await i18n.changeLanguage('en');
  });
});
