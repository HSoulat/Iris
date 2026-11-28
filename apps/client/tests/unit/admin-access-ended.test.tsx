import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

// Feature 002 (T115, edge case): a professor whose access is revoked mid-session sees that
// access has ended on their next action, and is signed out.
const mockSignOut = jest.fn<() => Promise<void>>();
const mockClearSession = jest.fn();
const mockReplace = jest.fn();
jest.mock('../../src/features/auth/current-user', () => ({
  clearSession: () => mockClearSession(),
  getCurrentSession: () => null,
  refreshSession: jest.fn(),
}));
jest.mock('../../src/features/auth/session', () => ({
  signOut: () => mockSignOut(),
  getWebCsrfToken: async () => null,
  studentAuth: () => ({}),
}));
jest.mock('expo-router', () => ({ router: { replace: (href: string) => mockReplace(href) } }));

import { AccessEnded } from '../../src/features/admin/access-ended';
import { onUnauthorized } from '../../src/features/teacher/api';
import { initI18n } from '../../src/i18n';
import { setLanguage } from '../../src/preferences/language';
import type { KeyValueStorage } from '../../src/preferences/storage';

const memory: KeyValueStorage = { getItem: () => null, setItem: () => undefined };

beforeAll(async () => {
  await initI18n('fr');
  setLanguage('en', memory);
});

beforeEach(() => {
  mockSignOut.mockReset().mockResolvedValue(undefined);
  mockClearSession.mockReset();
  mockReplace.mockReset();
});

describe('access ended', () => {
  it('says access has ended and signs the person out', async () => {
    await render(<AccessEnded />);
    expect(screen.getByText('Your access has ended')).toBeTruthy();
    await waitFor(() => expect(mockSignOut).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mockClearSession).toHaveBeenCalledTimes(1));
  });

  it('leads back to the site or to sign-in', async () => {
    await render(<AccessEnded />);
    await fireEvent.press(screen.getByText('Back to the site'));
    expect(mockReplace).toHaveBeenLastCalledWith('/');
    await fireEvent.press(screen.getByText('Sign in again'));
    expect(mockReplace).toHaveBeenLastCalledWith('/sign-in');
  });
});

describe('onUnauthorized', () => {
  it('asks the session to re-check itself on a 401 and still returns the response', async () => {
    const notify = jest.fn();
    const response = new Response(null, { status: 401 });
    const wrapped = onUnauthorized(async () => response, notify);
    expect(await wrapped('https://example.test/api/v1/admin/stats')).toBe(response);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('leaves other statuses alone, including an owner-only 403', async () => {
    const notify = jest.fn();
    for (const status of [200, 403, 500]) {
      const wrapped = onUnauthorized(async () => new Response(null, { status }), notify);
      await wrapped('https://example.test/api/v1/admin/stats');
    }
    expect(notify).not.toHaveBeenCalled();
  });
});
