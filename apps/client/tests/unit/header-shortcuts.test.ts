import { describe, expect, it } from '@jest/globals';

import { headerShortcuts } from '../../src/features/public-catalog/header-shortcuts';

// Feature 015 T012: the header-shortcut truth table.
const signedIn = (...roles: string[]) => ({ status: 'signed-in' as const, user: { roles } });
const out = { status: 'signed-out' as const };

describe('headerShortcuts', () => {
  it('shows Buy a pass and Sign in to a visitor when an offer is published', () => {
    expect(headerShortcuts(out, true)).toEqual(['buyPass', 'signIn']);
  });

  it('shows only Sign in to a visitor when no offer is published', () => {
    expect(headerShortcuts(out, false)).toEqual(['signIn']);
  });

  it('shows a student Buy a pass, My pass and the personal menu', () => {
    expect(headerShortcuts(signedIn('student'), true)).toEqual([
      'buyPass',
      'myPass',
      'personalMenu',
    ]);
  });

  it('hides Buy a pass from a student when no offer is published', () => {
    expect(headerShortcuts(signedIn('student'), false)).toEqual(['myPass', 'personalMenu']);
  });

  it('orders My class first for a professor who is also a student', () => {
    expect(headerShortcuts(signedIn('professor', 'student'), true)).toEqual([
      'myClass',
      'buyPass',
      'myPass',
      'personalMenu',
    ]);
  });

  it('shows a professor only My class and the personal menu', () => {
    expect(headerShortcuts(signedIn('professor'), true)).toEqual(['myClass', 'personalMenu']);
  });

  it('shows an owner only the personal menu', () => {
    expect(headerShortcuts(signedIn('owner'), true)).toEqual(['personalMenu']);
  });

  it('returns nothing while the session or the offer state is unknown', () => {
    expect(headerShortcuts({ status: 'unknown' }, true)).toEqual([]);
    expect(headerShortcuts(out, 'unknown')).toEqual([]);
    expect(headerShortcuts(signedIn('student'), 'unknown')).toEqual([]);
  });
});
