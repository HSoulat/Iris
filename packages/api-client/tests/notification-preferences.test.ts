import { describe, expect, it } from '@jest/globals';

import { createStudentClient } from '../src/student';

// Notification preferences (FR-016) through `getNotificationPreferences` and
// `updateNotificationPreferences` of the merged contract.
const cookie = { kind: 'cookie', getCsrfToken: async () => 'csrf' } as const;
const current = {
  preferences: [
    { category: 'bookings', channel: 'email', enabled: false },
    { category: 'bookings', channel: 'push', enabled: true },
  ],
};

function recording() {
  const calls: Array<{ method: string; url: string; body: unknown; csrf: string | null }> = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    calls.push({
      method: init?.method ?? 'GET',
      url: String(input),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      csrf: headers.get('X-CSRF-Token'),
    });
    return new Response(JSON.stringify(current), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as unknown as typeof fetch;
  return { calls, client: createStudentClient('https://iris.test', cookie, fetcher) };
}

describe('notification preferences', () => {
  it('reads the current switches', async () => {
    const { calls, client } = recording();
    await expect(client.getNotificationPreferences()).resolves.toEqual(current);
    expect(calls).toEqual([
      expect.objectContaining({ method: 'GET', url: 'https://iris.test/api/v1/notification-preferences' }),
    ]);
  });

  it('puts only the changed switches, with the CSRF token', async () => {
    const { calls, client } = recording();
    const changed = [{ category: 'bookings', channel: 'email' as const, enabled: true }];
    await expect(client.updateNotificationPreferences(changed)).resolves.toEqual(current);
    expect(calls).toEqual([
      {
        method: 'PUT',
        url: 'https://iris.test/api/v1/notification-preferences',
        body: { preferences: changed },
        csrf: 'csrf',
      },
    ]);
  });
});
