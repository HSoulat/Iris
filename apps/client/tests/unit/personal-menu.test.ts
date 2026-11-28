import { describe, expect, it, jest } from '@jest/globals';

import en from '../../src/i18n/en.json';
import fr from '../../src/i18n/fr.json';
import { STUDENT_ITEMS, personalMenuItems } from '../../src/features/auth/personal-menu';

jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));

// FR-016: My bookings, My waitlist, Buy a pass, Notification preferences, My profile, Account (then Sign out).
describe('student personal menu', () => {
  it('lists the FR-016 entries in order', () => {
    expect(STUDENT_ITEMS.map((item) => [item.key, item.href])).toEqual([
      ['bookings', '/bookings'],
      ['waitlist', '/waitlist'],
      ['passes', '/passes'],
      ['notifications', '/account/notifications'],
      ['profile', '/account/profile'],
      ['account', '/account'],
    ]);
  });

  it('labels every entry in both languages', () => {
    for (const { key } of STUDENT_ITEMS) {
      expect((en.menu as Record<string, string>)[key]).toBeTruthy();
      expect((fr.menu as Record<string, string>)[key]).toBeTruthy();
    }
  });

  // T111: the pass entry is "Acheter une carte"; the unused menu.myPass key is gone.
  it('labels the pass entry "Buy a pass" and has no menu.myPass key', () => {
    expect(en.menu.passes).toBe('Buy a pass');
    expect(fr.menu.passes).toBe('Acheter une carte');
    expect('myPass' in en.menu).toBe(false);
    expect('myPass' in fr.menu).toBe(false);
    expect(en.passes.title).toBe('Buy a pass');
    expect(fr.passes.myTitle).toBe('Mes cartes');
  });
});

// 007 ui-contract personal menu table (T044, FR-019): each entry appears once.
describe('personalMenuItems', () => {
  const keys = (roles: string[]) => personalMenuItems(roles).map((i) => [i.key, i.href]);

  it('gives a student the FR-016 entries', () => {
    expect(keys(['student'])).toEqual(STUDENT_ITEMS.map((i) => [i.key, i.href]));
  });

  it.each(['owner', 'professor'])('gives %s Administration and staff My account', (role) => {
    expect(keys([role])).toEqual([
      ['admin', '/admin'],
      ['profile', '/admin/account/profile'],
      ['account', '/admin/account'],
    ]);
  });

  it.each(['owner', 'professor'])('adds student entries for %s who is also a student', (role) => {
    expect(keys([role, 'student'])).toEqual([
      ['admin', '/admin'],
      ['profile', '/admin/account/profile'],
      ['account', '/admin/account'],
      ['bookings', '/bookings'],
      ['waitlist', '/waitlist'],
      ['passes', '/passes'],
    ]);
  });

  it('never lists an entry twice', () => {
    const all = personalMenuItems(['owner', 'professor', 'student']).map((i) => i.key);
    expect(new Set(all).size).toBe(all.length);
  });

  it('labels every entry in both languages', () => {
    for (const { key } of personalMenuItems(['owner', 'student'])) {
      expect((en.menu as Record<string, string>)[key]).toBeTruthy();
      expect((fr.menu as Record<string, string>)[key]).toBeTruthy();
    }
  });
});
