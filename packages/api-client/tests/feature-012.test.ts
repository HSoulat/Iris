import { describe, expect, it } from '@jest/globals';

import { createTeacherClient } from '../src';

// Feature 012 (T005): the roster carries `attendanceOpensAt`, and `getMyCurrentClass` reads
// GET /api/v1/me/teaching/current-class.
const cookie = { kind: 'cookie', getCsrfToken: async () => 'csrf' } as const;

function harness(response: unknown) {
  const sent: Array<{ method: string; url: URL }> = [];
  const fetcher = (async (input: URL | string, init: RequestInit = {}) => {
    sent.push({ method: init.method ?? 'GET', url: new URL(String(input)) });
    return new Response(JSON.stringify(response), { status: 200 });
  }) as unknown as typeof fetch;
  return { teacher: createTeacherClient('https://iris.test', cookie, fetcher), sent };
}

describe('feature 012 teacher client', () => {
  it('getRoster passes class.attendanceOpensAt through', async () => {
    const { teacher } = harness({
      classId: 'c1',
      class: {
        id: 'c1',
        title: { fr: 'Flow' },
        startsAt: '2026-10-14T16:00:00Z',
        endsAt: '2026-10-14T17:00:00Z',
        status: 'scheduled',
        attendanceEditableUntil: null,
        attendanceOpensAt: '2026-10-14T15:30:00Z',
        readOnlyReason: null,
      },
      attendees: [],
      page: { nextCursor: null },
    });
    const roster = await teacher.getRoster('c1');
    expect(roster.class.attendanceOpensAt).toBe('2026-10-14T15:30:00Z');
  });

  it('getMyCurrentClass calls GET /me/teaching/current-class and returns the body', async () => {
    const body = {
      outcome: 'in_progress',
      class: {
        id: 'c1',
        title: { fr: 'Flow' },
        startsAt: '2026-10-14T16:00:00Z',
        endsAt: '2026-10-14T17:00:00Z',
      },
    };
    const { teacher, sent } = harness(body);
    await expect(teacher.getMyCurrentClass()).resolves.toEqual(body);
    expect(sent[0].method).toBe('GET');
    expect(sent[0].url.pathname).toBe('/api/v1/me/teaching/current-class');
  });
});
