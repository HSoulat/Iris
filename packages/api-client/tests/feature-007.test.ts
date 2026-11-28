import { describe, expect, it } from '@jest/globals';

import {
  ApiError,
  FEATURE_007_PROBLEM_CODES,
  createAppearanceClient,
  createPresentationClient,
  createTeacherClient,
  getPublishedAppearance,
  ROLE_NAMES,
} from '../src';

// Feature 007 (T011): the new and changed api-client methods send the method, path, query,
// If-Match and body of contracts/openapi.yaml, read ETag, and parse
// the extended problem members.
const cookie = { kind: 'cookie', getCsrfToken: async () => 'csrf' } as const;

interface Sent {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body: unknown;
}

function harness(response: unknown = {}, status = 200, headers: Record<string, string> = {}) {
  const sent: Sent[] = [];
  const fetcher = (async (input: URL | string, init: RequestInit = {}) => {
    const raw = init.body;
    sent.push({
      method: init.method ?? 'GET',
      url: new URL(String(input)),
      headers: (init.headers ?? {}) as Record<string, string>,
      body: typeof raw === 'string' ? JSON.parse(raw) : raw,
    });
    return new Response(status === 204 ? null : JSON.stringify(response), { status, headers });
  }) as unknown as typeof fetch;
  return {
    teacher: createTeacherClient('https://iris.test', cookie, fetcher),
    appearance: createAppearanceClient('https://iris.test', cookie, fetcher),
    presentation: createPresentationClient('https://iris.test', cookie, fetcher),
    fetcher,
    sent,
  };
}

const ROSTER = {
  classId: 'c1',
  class: {
    id: 'c1',
    title: { fr: 'Flow' },
    startsAt: '2026-10-14T16:00:00Z',
    endsAt: '2026-10-14T17:00:00Z',
    status: 'completed',
    attendanceEditableUntil: null,
    readOnlyReason: null,
  },
  attendees: [
    {
      bookingId: 'b1',
      name: 'Ada',
      email: null,
      deletedStudent: true,
      attendanceStatus: null,
      bookingStatus: 'confirmed',
      paymentStatus: 'paid',
    },
  ],
  page: { nextCursor: null },
};

describe('roster and attendance', () => {
  it('getRoster returns the class header, attendees, page, and the ETag', async () => {
    const { teacher, sent } = harness(ROSTER, 200, { ETag: '"7"' });
    const roster = await teacher.getRoster('c1', { status: 'confirmed', cursor: 'x', limit: 50 });
    expect(sent[0].method).toBe('GET');
    expect(sent[0].url.pathname).toBe('/api/v1/classes/c1/roster');
    expect(sent[0].url.searchParams.get('status')).toBe('confirmed');
    expect(sent[0].url.searchParams.get('limit')).toBe('50');
    expect(roster.class.readOnlyReason).toBeNull();
    expect(roster.attendees[0].email).toBeNull();
    expect(roster.attendees[0].attendanceStatus).toBeNull();
    expect(roster.page.nextCursor).toBeNull();
    expect(roster.etag).toBe('"7"');
  });

  it('getRoster gives a null etag when the header is missing', async () => {
    const { teacher } = harness(ROSTER);
    expect((await teacher.getRoster('c1')).etag).toBeNull();
  });

  it('recordAttendance sends If-Match when given and returns counts, skipped, and etag', async () => {
    const { teacher, sent } = harness(
      {
        classId: 'c1',
        records: [],
        attended: 1,
        absent: 0,
        cleared: 1,
        skipped: [{ bookingId: 'b2', reason: 'cancelled' }],
      },
      200,
      { ETag: '"8"' },
    );
    const result = await teacher.recordAttendance(
      'c1',
      [
        { bookingId: 'b1', status: 'attended' },
        { bookingId: 'b3', status: 'not_marked' },
      ],
      { ifMatch: '"7"' },
    );
    expect(sent[0].method).toBe('PUT');
    expect(sent[0].url.pathname).toBe('/api/v1/classes/c1/attendance');
    expect(sent[0].headers['If-Match']).toBe('"7"');
    expect((sent[0].body as { records: unknown[] }).records).toHaveLength(2);
    expect(result).toMatchObject({ attended: 1, absent: 0, cleared: 1, etag: '"8"' });
    expect(result.skipped).toEqual([{ bookingId: 'b2', reason: 'cancelled' }]);
  });

  it('recordAttendance sends no If-Match by default', async () => {
    const { teacher, sent } = harness({ classId: 'c1', records: [] });
    await teacher.recordAttendance('c1', [{ bookingId: 'b1', status: 'absent' }]);
    expect(sent[0].headers['If-Match']).toBeUndefined();
  });

  it('a 412 attendance conflict exposes the code', async () => {
    const { teacher } = harness({ code: 'attendance_version_conflict' }, 412, { ETag: '"9"' });
    await expect(
      teacher.recordAttendance('c1', [{ bookingId: 'b1', status: 'absent' }], { ifMatch: '"7"' }),
    ).rejects.toMatchObject({ status: 412, code: 'attendance_version_conflict' });
  });
});

describe('vouchers', () => {
  it('listVouchers sends q, status, displayStatus, cursor, and limit', async () => {
    const { teacher, sent } = harness({ items: [], page: { nextCursor: null } });
    await teacher.listVouchers({
      q: 'spring',
      status: 'active',
      displayStatus: 'used_up',
      cursor: 'c',
      limit: 10,
    });
    expect(sent[0].method).toBe('GET');
    expect(sent[0].url.pathname).toBe('/api/v1/vouchers');
    expect(Object.fromEntries(sent[0].url.searchParams)).toEqual({
      q: 'spring',
      status: 'active',
      displayStatus: 'used_up',
      cursor: 'c',
      limit: '10',
    });
  });

  it('createVoucher and updateVoucher return the new display fields', async () => {
    const voucher = {
      id: 'v1',
      code: 'SPRING',
      discountType: 'percentage',
      discountValue: 1000,
      currency: null,
      status: 'active',
      displayStatus: 'active',
      redemptionCount: 2,
      remainingRedemptions: 3,
    };
    const { teacher, sent } = harness(voucher, 201);
    const created = await teacher.createVoucher({
      code: 'SPRING',
      discountType: 'percentage',
      discountValue: 1000,
      validFrom: '2026-10-01T00:00:00Z',
      redemptionLimit: 5,
    });
    expect(sent[0].method).toBe('POST');
    expect(sent[0].url.pathname).toBe('/api/v1/vouchers');
    expect(created.code).toBe('SPRING');
    expect(created.displayStatus).toBe('active');
    expect(created.remainingRedemptions).toBe(3);

    const updated = await teacher.updateVoucher('v1', { status: 'inactive' });
    expect(sent[1].method).toBe('PATCH');
    expect(sent[1].url.pathname).toBe('/api/v1/vouchers/v1');
    expect(updated.redemptionCount).toBe(2);
  });

  it('deletePassOffer and deleteVoucher send DELETE and parse the in-use problems', async () => {
    const { teacher, sent } = harness({}, 204);
    await teacher.deletePassOffer('o1');
    await teacher.deleteVoucher('v1');
    expect(sent.map((call) => [call.method, call.url.pathname])).toEqual([
      ['DELETE', '/api/v1/pass-offers/o1'],
      ['DELETE', '/api/v1/vouchers/v1'],
    ]);
    const refused = harness({ code: 'pass_offer_in_use' }, 409);
    await expect(refused.teacher.deletePassOffer('o1')).rejects.toMatchObject({
      status: 409,
      code: 'pass_offer_in_use',
    });
    const voucher = harness({ code: 'voucher_in_use' }, 409);
    await expect(voucher.teacher.deleteVoucher('v1')).rejects.toMatchObject({
      code: 'voucher_in_use',
    });
  });

  it('parses the voucher problem codes', async () => {
    const { teacher } = harness({ code: 'voucher_code_taken', field: 'code' }, 409);
    await expect(
      teacher.createVoucher({
        code: 'A',
        discountType: 'percentage',
        discountValue: 1,
        validFrom: '2026-10-01T00:00:00Z',
        redemptionLimit: 1,
      }),
    ).rejects.toMatchObject({ code: 'voucher_code_taken', field: 'code' });
  });
});

describe('locations and studio', () => {
  it('deleteLocation sends DELETE without If-Match', async () => {
    const { teacher, sent } = harness({}, 204);
    await teacher.deleteLocation('l1');
    expect(sent[0].method).toBe('DELETE');
    expect(sent[0].url.pathname).toBe('/api/v1/admin/locations/l1');
    expect(sent[0].headers['If-Match']).toBeUndefined();
  });

  it('a 409 location_in_use exposes classCount and seriesCount', async () => {
    const { teacher } = harness({ code: 'location_in_use', classCount: 3, seriesCount: 1 }, 409);
    const error = (await teacher.deleteLocation('l1').catch((e: unknown) => e)) as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.code).toBe('location_in_use');
    expect(error.classCount).toBe(3);
    expect(error.seriesCount).toBe(1);
  });

  it('updateStudio sends secondaryLanguageEnabled', async () => {
    const { teacher, sent } = harness({ id: 's', secondaryLanguageEnabled: false });
    const studio = await teacher.updateStudio({ secondaryLanguageEnabled: false });
    expect(sent[0].method).toBe('PATCH');
    expect(sent[0].url.pathname).toBe('/api/v1/admin/studio');
    expect(sent[0].body).toEqual({ secondaryLanguageEnabled: false });
    expect(studio.secondaryLanguageEnabled).toBe(false);
  });
});

describe('appearance', () => {
  it('getPublishedAppearance exposes the 007 fields', async () => {
    const { fetcher } = harness({
      isDefault: false,
      version: 3,
      studioName: 'Studio',
      secondaryLanguageEnabled: true,
      secondaryColor: null,
      colorIntensity: 'balanced',
      headerColor: 'neutral',
      footerColor: 'main',
      announcement: { text: { fr: 'Fermé' }, url: null, startsOn: null, endsOn: null },
      footer: { columns: [], social: [], showAddress: true },
      menu: [
        {
          kind: 'external',
          id: 'e1',
          visible: true,
          locked: false,
          url: 'https://x.test',
          label: null,
        },
      ],
    });
    const body = await getPublishedAppearance('https://iris.test', undefined, fetcher);
    expect(body.studioName).toBe('Studio');
    expect(body.colorIntensity).toBe('balanced');
    expect(body.footerColor).toBe('main');
    expect(body.announcement?.text.fr).toBe('Fermé');
    expect(body.menu[0].kind).toBe('external');
    expect(body.menu[0].url).toBe('https://x.test');
  });

  it('saveAppearanceDraft sends colour, menu, announcement, and footer with If-Match', async () => {
    const { appearance, sent } = harness({ draft: { version: 5 } }, 200, { ETag: '"5"' });
    const result = await appearance.saveAppearanceDraft(
      {
        palette: { kind: 'preset', presetId: 'iris' },
        menu: [
          { kind: 'route', id: 'home', visible: true },
          { kind: 'page', id: 'p1', visible: false },
          {
            kind: 'external',
            id: 'e1',
            visible: true,
            url: 'https://x.test',
            label: { fr: 'Blog', en: null },
          },
        ],
        homeSections: [],
        secondaryColor: null,
        colorIntensity: 'vivid',
        headerColor: 'accent',
        footerColor: 'secondary',
        announcement: { text: { fr: 'Salut' }, url: '/news', startsOn: null, endsOn: null },
        footer: {
          text: { fr: '<p>Hi</p>' },
          columns: [
            {
              title: { fr: 'Liens' },
              links: [
                { kind: 'page', pageId: 'p1' },
                { kind: 'route', route: 'news' },
                { kind: 'external', url: 'mailto:a@b.test', label: { fr: 'Mail' } },
              ],
            },
          ],
          social: [{ network: 'instagram', url: 'https://i.test' }],
          showAddress: true,
          showContact: false,
          showHours: false,
        },
      },
      4,
    );
    expect(sent[0].method).toBe('PUT');
    expect(sent[0].url.pathname).toBe('/api/v1/admin/appearance/draft');
    expect(sent[0].headers['If-Match']).toBe('"4"');
    expect(sent[0].body).toMatchObject({ colorIntensity: 'vivid', secondaryColor: null });
    expect(result.version).toBe(5);
  });

  it('publishAppearance posts with If-Match', async () => {
    const { appearance, sent } = harness({ draft: { version: 6 } }, 200, { ETag: '"6"' });
    await appearance.publishAppearance(6);
    expect(sent[0].method).toBe('POST');
    expect(sent[0].url.pathname).toBe('/api/v1/admin/appearance/publish');
    expect(sent[0].headers['If-Match']).toBe('"6"');
  });

  it('palette-preview sends the colour settings with the palette', async () => {
    const { appearance, sent } = harness({ passes: true, suggestions: {} });
    await appearance.previewAppearancePalette(
      { kind: 'custom', main: '#3f6b55', accent: '#ad5337' },
      {
        secondaryColor: null,
        colorIntensity: 'vivid',
        headerColor: 'main',
        footerColor: 'secondary',
      },
    );
    expect(sent[0].url.pathname).toBe('/api/v1/admin/appearance/palette-preview');
    expect(sent[0].body).toEqual({
      kind: 'custom',
      main: '#3f6b55',
      accent: '#ad5337',
      secondaryColor: null,
      colorIntensity: 'vivid',
      headerColor: 'main',
      footerColor: 'secondary',
    });
  });

  it('role names mirror the studio service', () => {
    expect(ROLE_NAMES).toHaveLength(21);
    expect(ROLE_NAMES.slice(0, 2)).toEqual(['secondary', 'on-secondary']);
    expect(ROLE_NAMES).not.toContain('surface');
  });

  it('a contrast_failed 422 exposes items and suggestions', async () => {
    const { appearance } = harness(
      {
        code: 'appearance.contrast_failed',
        items: [{ id: 'light.header_ink.on_header_bg' }],
        suggestions: { main: '#2f5a45', secondary: '#557799', bogus: 1 },
      },
      422,
    );
    const error = (await appearance.publishAppearance(1).catch((e: unknown) => e)) as ApiError;
    expect(error.code).toBe('appearance.contrast_failed');
    expect(error.items).toHaveLength(1);
    expect(error.suggestions).toEqual({ main: '#2f5a45', secondary: '#557799' });
  });

  it('a 412 exposes changedAt and changedBy', async () => {
    const { appearance } = harness(
      {
        code: 'appearance.version_conflict',
        changedAt: '2026-10-22T10:00:00Z',
        changedBy: { userId: 'u1', displayName: null },
      },
      412,
    );
    const error = (await appearance.publishAppearance(1).catch((e: unknown) => e)) as ApiError;
    expect(error.status).toBe(412);
    expect(error.changedAt).toBe('2026-10-22T10:00:00Z');
    expect(error.changedBy).toEqual({ userId: 'u1', displayName: null });
  });
});

describe('presentation and media', () => {
  it('saveDraftPresentation sends homeTitle and homeTitleEn with If-Match', async () => {
    const { presentation, sent } = harness({ version: 3, homeTitle: 'Bonjour', homeTitleEn: null });
    const result = await presentation.saveDraftPresentation(
      { homeTitle: 'Bonjour', homeTitleEn: null },
      2,
    );
    expect(sent[0].method).toBe('PUT');
    expect(sent[0].url.pathname).toBe('/api/v1/admin/presentation');
    expect(sent[0].headers['If-Match']).toBe('"2"');
    expect(sent[0].body).toEqual({ homeTitle: 'Bonjour', homeTitleEn: null });
    expect(result.homeTitle).toBe('Bonjour');
  });

  it('publishPresentation posts to /publish', async () => {
    const { presentation, sent } = harness({ version: 3, state: 'published', homeTitle: null });
    const result = await presentation.publishPresentation();
    expect(sent[0].method).toBe('POST');
    expect(sent[0].url.pathname).toBe('/api/v1/admin/presentation/publish');
    expect(result.homeTitle).toBeNull();
  });

  it('a 412 content_version_conflict exposes changedAt and changedBy', async () => {
    const { presentation } = harness(
      {
        code: 'content_version_conflict',
        changedAt: '2026-10-22T10:00:00Z',
        changedBy: { userId: 'u1', displayName: 'Ana' },
      },
      412,
    );
    await expect(presentation.saveDraftPresentation({ homeTitle: 'x' }, 1)).rejects.toMatchObject({
      status: 412,
      code: 'content_version_conflict',
      changedAt: '2026-10-22T10:00:00Z',
      changedBy: { userId: 'u1', displayName: 'Ana' },
    });
  });

  it('uploadMedia posts multipart form data to /admin/media', async () => {
    const { presentation, sent } = harness({ id: 'm1', width: 10, height: 10, altText: {} }, 201);
    const media = await presentation.uploadMedia({
      file: new Blob(['x'], { type: 'image/png' }),
      altText: 'Salle',
      fileName: 'a.png',
    });
    expect(sent[0].method).toBe('POST');
    expect(sent[0].url.pathname).toBe('/api/v1/admin/media');
    expect(sent[0].body).toBeInstanceOf(FormData);
    expect(media.id).toBe('m1');
  });

  it('listUnusedMedia sends cursor and limit', async () => {
    const { presentation, sent } = harness({
      items: [{ id: 'm1', width: 1, height: 1, sizeBytes: 10, createdAt: '2026-10-01T00:00:00Z' }],
      page: { nextCursor: null },
    });
    const page = await presentation.listUnusedMedia({ cursor: 'c', limit: 20 });
    expect(sent[0].method).toBe('GET');
    expect(sent[0].url.pathname).toBe('/api/v1/admin/media/unused');
    expect(sent[0].url.searchParams.get('cursor')).toBe('c');
    expect(sent[0].url.searchParams.get('limit')).toBe('20');
    expect(page.items[0].sizeBytes).toBe(10);
  });

  it('deleteMedia deletes and a 409 media_in_use exposes usageCount', async () => {
    const ok = harness({}, 204);
    await ok.presentation.deleteMedia('m1');
    expect(ok.sent[0].method).toBe('DELETE');
    expect(ok.sent[0].url.pathname).toBe('/api/v1/admin/media/m1');

    const busy = harness({ code: 'media_in_use', usageCount: 4 }, 409);
    await expect(busy.presentation.deleteMedia('m1')).rejects.toMatchObject({
      code: 'media_in_use',
      usageCount: 4,
    });
  });
});

describe('feature 007 problem codes', () => {
  it('lists the codes the client translates', () => {
    for (const code of [
      'attendance_window_closed',
      'attendance_not_started',
      'attendance_class_not_markable',
      'attendance_clear_owner_only',
      'attendance_booking_not_in_class',
      'attendance_version_conflict',
      'location_in_use',
      'voucher_code_taken',
      'voucher_percentage_too_high',
      'voucher_dates_invalid',
      'voucher_currency_mismatch',
      'media_not_allowed',
      'media_in_use',
      'link_scheme_not_allowed',
      'label_too_long',
      'locked_entry',
      'too_many_items',
      'announcement_dates_invalid',
      'content_version_conflict',
    ]) {
      expect(FEATURE_007_PROBLEM_CODES).toContain(code);
    }
  });
});
