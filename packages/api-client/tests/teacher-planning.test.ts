import { describe, expect, it } from '@jest/globals';

import { createTeacherClient } from '../src/teacher';

// Feature 004 (analysis D1): Planning client methods send the method, path and body the
// studio contract expects (contracts/openapi.yaml).
const cookie = { kind: 'cookie', getCsrfToken: async () => 'csrf' } as const;

interface Sent {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body: unknown;
}

function harness(response: unknown = {}, status = 200) {
  const sent: Sent[] = [];
  const fetcher = (async (input: URL | string, init: RequestInit = {}) => {
    sent.push({
      method: init.method ?? 'GET',
      url: new URL(String(input)),
      headers: init.headers as Record<string, string>,
      body: init.body === undefined ? undefined : JSON.parse(String(init.body)),
    });
    return new Response(status === 204 ? null : JSON.stringify(response), { status });
  }) as unknown as typeof fetch;
  return { client: createTeacherClient('https://iris.test', cookie, fetcher), sent };
}

describe('scheduling and conflicts', () => {
  it('creates a class with locationId and no free-text location', async () => {
    const { client, sent } = harness({ id: 'c1' }, 201);
    await client.createClass({
      title: 'Flow',
      startsAt: '2026-10-14T16:00:00.000Z',
      endsAt: '2026-10-14T17:00:00.000Z',
      locationId: 'room-1',
      capacity: 10,
    });
    expect(sent[0].method).toBe('POST');
    expect(sent[0].url.pathname).toBe('/api/v1/classes');
    expect(sent[0].body).toEqual({
      title: 'Flow',
      startsAt: '2026-10-14T16:00:00.000Z',
      endsAt: '2026-10-14T17:00:00.000Z',
      locationId: 'room-1',
      capacity: 10,
    });
    expect(sent[0].body).not.toHaveProperty('location');
  });

  it('checks conflicts with the query as the body', async () => {
    const { client, sent } = harness({ items: [{ conflicts: [] }] });
    const query = {
      intervals: [{ startsAt: '2026-10-14T16:00:00Z', endsAt: '2026-10-14T17:00:00Z' }],
      teacherId: 't1',
      locationId: 'room-1',
      excludeClassIds: ['c1'],
    };
    await expect(client.checkConflicts(query)).resolves.toEqual({ items: [{ conflicts: [] }] });
    expect(sent[0].method).toBe('POST');
    expect(sent[0].url.pathname).toBe('/api/v1/admin/classes/conflicts');
    expect(sent[0].body).toEqual(query);
  });
});

describe('locations', () => {
  it('lists teacher and owner locations', async () => {
    const { client, sent } = harness({ items: [] });
    await client.listLocations();
    await client.listAdminLocations();
    expect(sent.map((call) => [call.method, call.url.pathname])).toEqual([
      ['GET', '/api/v1/locations'],
      ['GET', '/api/v1/admin/locations'],
    ]);
  });

  it('creates, updates and reorders locations', async () => {
    const { client, sent } = harness({ id: 'room-1' });
    await client.createLocation('Salle 1');
    await client.updateLocation('room 1', { status: 'inactive' });
    expect(sent[0]).toMatchObject({
      method: 'POST',
      body: { name: 'Salle 1' },
    });
    expect(sent[0].url.pathname).toBe('/api/v1/admin/locations');
    expect(sent[1]).toMatchObject({ method: 'PATCH', body: { status: 'inactive' } });
    expect(sent[1].url.pathname).toBe('/api/v1/admin/locations/room%201');

    const reorder = harness(null, 204);
    await reorder.client.reorderLocations(['b', 'a']);
    expect(reorder.sent[0]).toMatchObject({ method: 'PUT', body: { locationIds: ['b', 'a'] } });
    expect(reorder.sent[0].url.pathname).toBe('/api/v1/admin/locations/order');
  });
});

describe('class levels', () => {
  it('lists, creates, renames, retires and reorders levels', async () => {
    const { client, sent } = harness({ items: [] });
    await client.listAdminClassLevels();
    await client.createClassLevel({ nameFr: 'Débutant', nameEn: 'Beginner' });
    await client.updateClassLevel('lvl 1', { nameFr: 'Doux' });
    await client.updateClassLevel('lvl 1', { status: 'retired' });
    expect(sent.map((call) => [call.method, call.url.pathname])).toEqual([
      ['GET', '/api/v1/admin/class-levels'],
      ['POST', '/api/v1/admin/class-levels'],
      ['PATCH', '/api/v1/admin/class-levels/lvl%201'],
      ['PATCH', '/api/v1/admin/class-levels/lvl%201'],
    ]);
    expect(sent[1].body).toEqual({ nameFr: 'Débutant', nameEn: 'Beginner' });
    expect(sent[3].body).toEqual({ status: 'retired' });

    const reorder = harness(null, 204);
    await reorder.client.reorderClassLevels(['b', 'a']);
    expect(reorder.sent[0]).toMatchObject({ method: 'PUT', body: { levelIds: ['b', 'a'] } });
    expect(reorder.sent[0].url.pathname).toBe('/api/v1/admin/class-levels/order');
  });
});

describe('planning list and detail', () => {
  it('sends the window and only the filters that are set', async () => {
    const { client, sent } = harness({ items: [], page: { nextCursor: null } });
    await client.listPlanningClasses({
      from: '2026-10-11T22:00:00.000Z',
      to: '2026-10-18T22:00:00.000Z',
      mine: true,
      teacher: undefined,
      level: 'lvl',
      includeArchived: false,
      cursor: 'abc',
    });
    expect(sent[0].method).toBe('GET');
    expect(sent[0].url.pathname).toBe('/api/v1/admin/classes');
    expect(Object.fromEntries(sent[0].url.searchParams)).toEqual({
      from: '2026-10-11T22:00:00.000Z',
      to: '2026-10-18T22:00:00.000Z',
      mine: 'true',
      level: 'lvl',
      includeArchived: 'false',
      cursor: 'abc',
    });
  });

  it('reads one class by ID', async () => {
    const { client, sent } = harness({ id: 'c 1' });
    await client.getAdminClass('c 1');
    expect(sent[0].method).toBe('GET');
    expect(sent[0].url.pathname).toBe('/api/v1/admin/classes/c%201');
  });
});

describe('class series', () => {
  const input = {
    title: 'Flow du mardi',
    firstDate: '2026-10-13',
    startTime: '18:00',
    durationMinutes: 60,
    count: 10,
    capacity: 12,
    locationId: 'room-1',
  };

  it('previews a series without an idempotency key', async () => {
    const { client, sent } = harness({ timezone: 'Europe/Paris', items: [] });
    await client.previewSeries(input);
    expect(sent[0].method).toBe('POST');
    expect(sent[0].url.pathname).toBe('/api/v1/class-series/preview');
    expect(sent[0].body).toEqual(input);
    expect(sent[0].headers['Idempotency-Key']).toBeUndefined();
  });

  it('creates a series with the form idempotency key', async () => {
    const { client, sent } = harness({ series: { id: 's1' }, classes: [] }, 201);
    await client.createSeries(input, 'key-1234567890abcdef');
    expect(sent[0].url.pathname).toBe('/api/v1/class-series');
    expect(sent[0].body).toEqual(input);
    expect(sent[0].headers['Idempotency-Key']).toBe('key-1234567890abcdef');
  });

  it('proposes a change from one class onwards', async () => {
    const { client, sent } = harness({ id: 'p1', items: [] }, 201);
    await client.proposeSeriesChange('s1', 'c4', 2, { locationId: 'room-2', startTime: '19:00' });
    expect(sent[0].url.pathname).toBe('/api/v1/class-series/s1/change-proposals');
    expect(sent[0].body).toEqual({
      fromClassId: 'c4',
      fromClassVersion: 2,
      changes: { locationId: 'room-2', startTime: '19:00' },
    });
  });

  it('proposes a cancellation with the acknowledgement and an idempotency key', async () => {
    const { client, sent } = harness({ id: 'p2', kind: 'cancel', items: [] }, 201);
    await client.proposeSeriesCancel('s1', 'c8', 1, 'Travaux', 'key-abcdef1234567890');
    expect(sent[0].url.pathname).toBe('/api/v1/class-series/s1/cancel');
    expect(sent[0].body).toEqual({
      fromClassId: 'c8',
      fromClassVersion: 1,
      reason: 'Travaux',
      acknowledgeAffectedStudents: true,
    });
    expect(sent[0].headers['Idempotency-Key']).toBe('key-abcdef1234567890');
  });

  it('confirms a proposal', async () => {
    const { client, sent } = harness({ id: 'p1', status: 'confirmed', items: [] });
    await expect(client.confirmSeriesProposal('s1', 'p1')).resolves.toMatchObject({
      status: 'confirmed',
    });
    expect(sent[0].method).toBe('POST');
    expect(sent[0].url.pathname).toBe('/api/v1/class-series/s1/change-proposals/p1/confirm');
    expect(sent[0].body).toBeUndefined();
  });
});
