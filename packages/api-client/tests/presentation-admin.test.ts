import { describe, expect, it } from '@jest/globals';

import { createPresentationClient } from '../src/presentation';
import { ApiError } from '../src/public-catalog';

// Feature 002 (T124): the owner's presentation calls send the method, path, headers, and body
// of contracts/openapi.yaml.
const cookie = { kind: 'cookie', getCsrfToken: async () => 'csrf' } as const;

interface Sent {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body: unknown;
}

function harness(response: unknown, status = 200, problem?: Record<string, unknown>) {
  const sent: Sent[] = [];
  const fetcher = (async (input: URL | string, init: RequestInit = {}) => {
    const raw = init.body;
    sent.push({
      method: init.method ?? 'GET',
      url: new URL(String(input)),
      headers: (init.headers ?? {}) as Record<string, string>,
      body: typeof raw === 'string' ? JSON.parse(raw) : raw,
    });
    return new Response(JSON.stringify(problem ?? response), { status });
  }) as unknown as typeof fetch;
  return { client: createPresentationClient('https://iris.test', cookie, fetcher), sent };
}

describe('presentation client', () => {
  it('reads the draft', async () => {
    const { client, sent } = harness({ state: 'draft', version: 3 });
    expect((await client.getDraftPresentation()).version).toBe(3);
    expect(sent[0].method).toBe('GET');
    expect(sent[0].url.pathname).toBe('/api/v1/admin/presentation');
  });

  it('saves with If-Match and a partial body', async () => {
    const { client, sent } = harness({ state: 'draft', version: 4 });
    await client.saveDraftPresentation({ tagline: { fr: 'Bonjour' } }, 3);
    expect(sent[0].method).toBe('PUT');
    expect(sent[0].headers['If-Match']).toBe('"3"');
    expect(sent[0].headers['X-CSRF-Token']).toBe('csrf');
    expect(sent[0].body).toEqual({ tagline: { fr: 'Bonjour' } });
  });

  it('exposes the stale-version and missing-alt-text problem codes', async () => {
    const stale = harness({}, 412, { detail: 'stale', code: 'content_version_conflict' });
    const error = await stale.client
      .saveDraftPresentation({ tagline: { fr: 'x' } }, 1)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(412);
    expect((error as ApiError).code).toBe('content_version_conflict');

    const alt = harness({}, 422, { detail: 'alt', code: 'presentation.hero_alt_required' });
    const refused = await alt.client.publishPresentation().catch((e: unknown) => e);
    expect((refused as ApiError).code).toBe('presentation.hero_alt_required');
    expect(alt.sent[0].method).toBe('POST');
    expect(alt.sent[0].url.pathname).toBe('/api/v1/admin/presentation/publish');
  });

  it('saves a teacher profile at the teacher path', async () => {
    const { client, sent } = harness({ teacherId: 't 1' });
    await client.saveTeacherProfile('t 1', { bio: 'Hi', bioEn: null, published: true });
    expect(sent[0].method).toBe('PUT');
    expect(sent[0].url.pathname).toBe('/api/v1/admin/teachers/t%201/profile');
    expect(sent[0].body).toEqual({ bio: 'Hi', bioEn: null, published: true });
  });

  it('uploads multipart form data without a manual content type', async () => {
    const { client, sent } = harness({ id: 'm1' }, 201);
    const file = new Blob(['x'], { type: 'image/png' });
    await client.uploadMedia({ file, altText: 'Salle', altTextEn: 'Room', fileName: 'a.png' });
    const form = sent[0].body as FormData;
    expect(sent[0].method).toBe('POST');
    expect(sent[0].url.pathname).toBe('/api/v1/admin/media');
    expect(sent[0].headers['Content-Type']).toBeUndefined();
    expect(form.get('altText')).toBe('Salle');
    expect(form.get('altTextEn')).toBe('Room');
    expect((form.get('file') as File).name).toBe('a.png');
  });

  it('omits empty English alt text and reports upload problems', async () => {
    const { client, sent } = harness({}, 413, { detail: 'big', code: 'media.too_large' });
    const error = await client
      .uploadMedia({ file: new Blob(['x']), altText: 'Salle' })
      .catch((e: unknown) => e);
    expect((error as ApiError).status).toBe(413);
    expect((error as ApiError).code).toBe('media.too_large');
    expect((sent[0].body as FormData).has('altTextEn')).toBe(false);
  });
});
