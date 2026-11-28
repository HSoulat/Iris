import { describe, expect, it, jest } from '@jest/globals';

// Feature 014, T020: a 401 on any API request moves the client to the signed-out state.
const mockGetCurrentUser = jest.fn<() => Promise<unknown>>();
jest.mock('../../src/features/bookings/api', () => ({
  studentClient: () => ({ getCurrentUser: mockGetCurrentUser, updateMyPreferences: jest.fn() }),
}));
jest.mock('../../src/preferences/language', () => ({
  applyAccountLanguage: jest.fn(),
  setAccountLanguageSaver: jest.fn(),
}));

import { getCurrentSession, refreshSession } from '../../src/features/auth/current-user';
import { onUnauthorized } from '../../src/features/teacher/api';

describe('401 handling', () => {
  it('signs the client out when a request answers 401', async () => {
    mockGetCurrentUser.mockResolvedValueOnce({ id: 'u1', roles: ['student'] });
    await refreshSession();
    expect(getCurrentSession()).not.toBeNull();

    mockGetCurrentUser.mockRejectedValueOnce(new Error('401'));
    const fetcher = onUnauthorized(
      (async () => new Response(null, { status: 401 })) as unknown as typeof fetch,
      () => void refreshSession(),
    );
    await fetcher('https://iris.test/api/v1/x');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(getCurrentSession()).toBeNull();
  });
});
