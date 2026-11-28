import { describe, expect, it } from '@jest/globals';

import { PRIVACY_PROBLEM_CODES, createPrivacyClient, dataExportUrl } from '../src/privacy';
import { ApiError } from '../src/public-catalog';

// Feature 002 (T141): routes and payloads of services/identity/src/identity/api/{me,agreement}.py.
const cookie = { kind: 'cookie', getCsrfToken: async () => 'csrf' } as const;

interface Sent {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body: unknown;
  signal?: AbortSignal | null;
}

function harness(
  response: unknown,
  status = 200,
  extra: { headers?: Record<string, string>; problem?: Record<string, unknown> } = {},
) {
  const sent: Sent[] = [];
  const fetcher = (async (input: URL | string, init: RequestInit = {}) => {
    const raw = init.body;
    sent.push({
      method: init.method ?? 'GET',
      url: new URL(String(input)),
      headers: (init.headers ?? {}) as Record<string, string>,
      body: typeof raw === 'string' ? JSON.parse(raw) : raw,
      signal: init.signal,
    });
    const body =
      status === 204 || status === 202 ? null : JSON.stringify(extra.problem ?? response);
    return new Response(body, { status, headers: extra.headers });
  }) as unknown as typeof fetch;
  return { client: createPrivacyClient('https://iris.test', cookie, fetcher), sent };
}

const agreement = {
  version: 2,
  state: 'draft',
  terms: { fr: 'CGU', en: null },
  privacy: { fr: 'Vie privée', en: 'Privacy' },
  publishedAt: null,
};

describe('privacy client', () => {
  it('builds the data export URL with the format', () => {
    const url = new URL(dataExportUrl('https://iris.test/', 'pdf'));
    expect(url.pathname).toBe('/api/v1/me/data-export');
    expect(url.searchParams.get('format')).toBe('pdf');
    expect(new URL(dataExportUrl('https://iris.test/app', 'json')).pathname).toBe(
      '/app/api/v1/me/data-export',
    );
  });

  it('posts the confirmation phrase to start deletion', async () => {
    const { client, sent } = harness(null, 202);
    await client.deleteMyAccount('SUPPRIMER');
    expect(sent[0].method).toBe('POST');
    expect(sent[0].url.pathname).toBe('/api/v1/me/deletion');
    expect(sent[0].body).toEqual({ confirmationPhrase: 'SUPPRIMER' });
    expect(sent[0].headers['X-CSRF-Token']).toBe('csrf');
  });

  it('lists the stable problem codes the identity routes send', () => {
    expect([...PRIVACY_PROBLEM_CODES].sort()).toEqual([
      'agreement.acceptance_required',
      'agreement.draft_missing',
      'agreement.draft_stale',
      'agreement.not_latest',
      'agreement.not_published',
      'agreement.texts_missing',
      'privacy.deletion_phrase_invalid',
      'privacy.deletion_role_conflict',
      'privacy.export_format_invalid',
      'privacy.export_rate_limited',
      'privacy.export_unavailable',
    ]);
  });

  it('surfaces a refused deletion as an ApiError', async () => {
    const { client } = harness(null, 409, {
      problem: { detail: 'no', code: 'privacy.deletion_role_conflict' },
    });
    await expect(client.deleteMyAccount('DELETE')).rejects.toMatchObject({
      status: 409,
      code: 'privacy.deletion_role_conflict',
    });
    await expect(client.deleteMyAccount('DELETE')).rejects.toBeInstanceOf(ApiError);
  });

  it('reads the current agreement and passes the abort signal', async () => {
    const { client, sent } = harness({ ...agreement, state: 'published' });
    const controller = new AbortController();
    expect((await client.getCurrentAgreement(controller.signal)).state).toBe('published');
    expect(sent[0].url.pathname).toBe('/api/v1/agreement/current');
    expect(sent[0].signal).toBe(controller.signal);
  });

  it('accepts a version', async () => {
    const { client, sent } = harness(null, 204);
    await client.acceptAgreement(2);
    expect(sent[0].url.pathname).toBe('/api/v1/me/agreement-acceptances');
    expect(sent[0].body).toEqual({ version: 2 });
  });

  it('reads the draft with its ETag', async () => {
    const { client, sent } = harness(agreement, 200, { headers: { ETag: '"abc"' } });
    const read = await client.getAgreementDraft();
    expect(sent[0].url.pathname).toBe('/api/v1/admin/agreement/draft');
    expect(read.etag).toBe('"abc"');
    expect(read.draft.version).toBe(2);
  });

  it('saves with If-Match and returns the new ETag', async () => {
    const { client, sent } = harness(agreement, 200, { headers: { ETag: '"def"' } });
    const read = await client.saveAgreementDraft({ terms: { fr: 'Nouveau' } }, '"abc"');
    expect(sent[0].method).toBe('PUT');
    expect(sent[0].headers['If-Match']).toBe('"abc"');
    expect(sent[0].body).toEqual({ terms: { fr: 'Nouveau' } });
    expect(read.etag).toBe('"def"');
  });

  it('reports a stale draft as 412', async () => {
    const { client } = harness(null, 412, { problem: { detail: 'changed' } });
    await expect(client.saveAgreementDraft({}, '"old"')).rejects.toMatchObject({ status: 412 });
  });

  it('publishes the draft', async () => {
    const { client, sent } = harness({ ...agreement, state: 'published' });
    expect((await client.publishAgreement()).state).toBe('published');
    expect(sent[0].method).toBe('POST');
    expect(sent[0].url.pathname).toBe('/api/v1/admin/agreement/publish');
  });
});
