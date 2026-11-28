import { describe, expect, it } from '@jest/globals';

import { createFinanceClient } from '../src/finance';
import { createTeacherClient } from '../src/teacher';

// Feature 002 T110 (FR-028): admin list methods send q, status and cursor filters and keep
// the old call shapes (a bare AbortSignal) working.
const cookie = { kind: 'cookie', getCsrfToken: async () => 'csrf' } as const;

function harness(responses: unknown[]) {
  const urls: URL[] = [];
  const signals: unknown[] = [];
  const fetcher = (async (input: URL | string, init: RequestInit = {}) => {
    urls.push(new URL(String(input)));
    signals.push(init.signal);
    return new Response(JSON.stringify(responses.shift() ?? {}), { status: 200 });
  }) as unknown as typeof fetch;
  return {
    teacher: createTeacherClient('https://iris.test', cookie, fetcher),
    finance: createFinanceClient('https://iris.test', cookie, fetcher),
    urls,
    signals,
  };
}

describe('admin lists', () => {
  it('sends search, status and cursor to the content and offer lists', async () => {
    const h = harness([{}, {}, {}, {}]);
    await h.teacher.listPages({ q: 'yin', status: 'draft', cursor: 'abc', limit: 20 });
    await h.teacher.listNews({ q: 'retreat' });
    await h.teacher.listAdminPassOffers({ status: 'published' });
    await h.teacher.listVouchers({ status: 'inactive', cursor: 'c' });
    expect(h.urls.map((u) => u.pathname)).toEqual([
      '/api/v1/admin/pages',
      '/api/v1/admin/news',
      '/api/v1/admin/pass-offers',
      '/api/v1/vouchers',
    ]);
    expect(Object.fromEntries(h.urls[0].searchParams)).toEqual({
      q: 'yin',
      status: 'draft',
      cursor: 'abc',
      limit: '20',
    });
    expect(Object.fromEntries(h.urls[1].searchParams)).toEqual({ q: 'retreat' });
    expect(Object.fromEntries(h.urls[2].searchParams)).toEqual({ status: 'published' });
    expect(Object.fromEntries(h.urls[3].searchParams)).toEqual({
      status: 'inactive',
      cursor: 'c',
    });
  });

  it('still accepts a bare AbortSignal as the first argument', async () => {
    const h = harness([{}, {}]);
    const controller = new AbortController();
    await h.teacher.listPages(controller.signal);
    await h.teacher.listInvitations(controller.signal);
    expect(h.signals).toEqual([controller.signal, controller.signal]);
    expect(h.urls[0].search).toBe('');
  });

  it('filters invitations, audit events and the roster', async () => {
    const h = harness([{}, {}, {}]);
    await h.teacher.listInvitations({ q: 'anna' });
    await h.teacher.listAuditEvents({
      eventType: 'support.',
      actorId: 'a1',
      subjectId: 's1',
      from: '2026-10-01T00:00:00Z',
      to: '2026-10-02T00:00:00Z',
      cursor: 'k',
    });
    await h.teacher.getRoster('c 1', { status: 'attended', cursor: 'r' });
    expect(Object.fromEntries(h.urls[0].searchParams)).toEqual({ q: 'anna' });
    expect(Object.fromEntries(h.urls[1].searchParams)).toEqual({
      eventType: 'support.',
      actorId: 'a1',
      subjectId: 's1',
      from: '2026-10-01T00:00:00Z',
      to: '2026-10-02T00:00:00Z',
      cursor: 'k',
    });
    expect(h.urls[2].pathname).toBe('/api/v1/classes/c%201/roster');
    expect(Object.fromEntries(h.urls[2].searchParams)).toEqual({ status: 'attended', cursor: 'r' });
  });

  it('sends q and status to the planning list', async () => {
    const h = harness([{}]);
    await h.teacher.listPlanningClasses({
      from: 'a',
      to: 'b',
      q: 'yin',
      status: 'cancelled',
    });
    expect(h.urls[0].searchParams.get('q')).toBe('yin');
    expect(h.urls[0].searchParams.get('status')).toBe('cancelled');
  });

  it('returns one adjustments page, and the legacy call follows every cursor', async () => {
    const period = { fromDate: '2026-10-01', toDate: '2026-10-31' };
    const h = harness([
      { items: [{ reference: 'A2' }], page: { nextCursor: 'next' } },
      { items: [{ reference: 'A2' }], page: { nextCursor: 'next' } },
      { items: [{ reference: 'A1' }], page: { nextCursor: null } },
    ]);
    const page = await h.finance.listFinanceAdjustmentsPage(period, { q: 'adj', cursor: 'c0' });
    expect(page.page.nextCursor).toBe('next');
    expect(h.urls[0].searchParams.get('q')).toBe('adj');
    expect(h.urls[0].searchParams.get('cursor')).toBe('c0');
    expect(h.urls[0].searchParams.get('fromDate')).toBe('2026-10-01');
    const all = await h.finance.listFinanceAdjustments(period);
    expect(all.map((a) => a.reference)).toEqual(['A2', 'A1']);
    expect(h.urls[2].searchParams.get('cursor')).toBe('next');
  });
});
