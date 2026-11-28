import { describe, expect, it } from '@jest/globals';

import {
  adminAssetUrl,
  createAppearanceClient,
  getPublishedAppearance,
  publishedAssetUrl,
} from '../src/appearance';
import { ApiError } from '../src/public-catalog';

// Feature 005 (T013, T035, T055, T065): appearance calls send the method, path, headers, and
// body of the appearance contract (contracts/openapi.yaml).
const cookie = { kind: 'cookie', getCsrfToken: async () => 'csrf' } as const;

interface Sent {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body: unknown;
  init: RequestInit;
}

const EDITOR = {
  draft: { version: 4 },
  published: null,
  hasUnpublishedChanges: false,
  hasPrevious: false,
  presets: [],
};

function harness(
  response: unknown = EDITOR,
  status = 200,
  headers: Record<string, string> = { ETag: '"4"' },
) {
  const sent: Sent[] = [];
  const fetcher = (async (input: URL | string, init: RequestInit = {}) => {
    const raw = init.body;
    sent.push({
      method: init.method ?? 'GET',
      url: new URL(String(input)),
      headers: (init.headers ?? {}) as Record<string, string>,
      body: typeof raw === 'string' ? JSON.parse(raw) : raw,
      init,
    });
    return new Response(JSON.stringify(response), { status, headers });
  }) as unknown as typeof fetch;
  return { client: createAppearanceClient('https://iris.test', cookie, fetcher), sent, fetcher };
}

describe('published appearance', () => {
  it('is fetched without a session and revalidated every time', async () => {
    const { sent, fetcher } = harness({ isDefault: true, version: 0 });
    const body = await getPublishedAppearance('https://iris.test', undefined, fetcher);
    expect(body.isDefault).toBe(true);
    expect(sent[0].url.pathname).toBe('/api/v1/appearance');
    expect(sent[0].init.cache).toBe('no-cache');
    expect(sent[0].init.credentials).toBeUndefined();
  });

  it('builds published and admin asset URLs', () => {
    expect(publishedAssetUrl('https://iris.test', 'a1')).toBe(
      'https://iris.test/api/v1/appearance/assets/a1/default',
    );
    expect(adminAssetUrl('https://iris.test/', 'a1', 'small')).toBe(
      'https://iris.test/api/v1/admin/appearance/assets/a1/small',
    );
  });
});

describe('appearance editor', () => {
  it('returns the editor and the ETag version', async () => {
    const { client, sent } = harness();
    const { editor, version } = await client.getAppearanceEditor();
    expect(sent[0].url.pathname).toBe('/api/v1/admin/appearance');
    expect(editor.draft.version).toBe(4);
    expect(version).toBe(4);
  });

  it('saves the draft with If-Match and a JSON body', async () => {
    const { client, sent } = harness();
    const input = {
      palette: { kind: 'custom', main: '#1f5f7a', accent: '#b4532a' } as const,
      menu: [{ kind: 'route', id: 'home', visible: true }],
      homeSections: [{ key: 'news', visible: false } as const],
    };
    await client.saveAppearanceDraft(input, 3);
    expect(sent[0].method).toBe('PUT');
    expect(sent[0].url.pathname).toBe('/api/v1/admin/appearance/draft');
    expect(sent[0].headers['If-Match']).toBe('"3"');
    expect(sent[0].headers['X-CSRF-Token']).toBe('csrf');
    expect(sent[0].body).toEqual(input);
  });

  it.each([
    ['publishAppearance', '/api/v1/admin/appearance/publish'],
    ['discardAppearanceDraft', '/api/v1/admin/appearance/draft/discard'],
    ['restoreDefaultAppearance', '/api/v1/admin/appearance/draft/restore-default'],
    ['restorePreviousAppearance', '/api/v1/admin/appearance/draft/restore-previous'],
  ] as const)('%s posts with If-Match', async (method, path) => {
    const { client, sent } = harness();
    await client[method](7);
    expect(sent[0].method).toBe('POST');
    expect(sent[0].url.pathname).toBe(path);
    expect(sent[0].headers['If-Match']).toBe('"7"');
    expect(sent[0].body).toBeUndefined();
  });

  it('previews a palette without If-Match', async () => {
    const { client, sent } = harness({ passes: true });
    await client.previewAppearancePalette({ kind: 'preset', presetId: 'ocean' });
    expect(sent[0].url.pathname).toBe('/api/v1/admin/appearance/palette-preview');
    expect(sent[0].headers['If-Match']).toBeUndefined();
    expect(sent[0].body).toEqual({ kind: 'preset', presetId: 'ocean' });
  });

  it('uploads the raw file and removes images', async () => {
    const { client, sent } = harness();
    const file = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });
    await client.uploadBrandImage('logo', file, 2);
    expect(sent[0].method).toBe('POST');
    expect(sent[0].url.pathname).toBe('/api/v1/admin/appearance/draft/logo');
    expect(sent[0].headers['Content-Type']).toBe('image/png');
    expect(sent[0].body).toBe(file);
    await client.removeBrandImage('icon', 3);
    expect(sent[1].method).toBe('DELETE');
    expect(sent[1].url.pathname).toBe('/api/v1/admin/appearance/draft/icon');
    expect(sent[1].headers['If-Match']).toBe('"3"');
  });

  it('exposes the problem code of a refused write', async () => {
    const { client } = harness(
      { status: 412, detail: 'changed', code: 'appearance.version_conflict' },
      412,
      {},
    );
    const failure = await client.publishAppearance(1).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).status).toBe(412);
    expect((failure as ApiError).code).toBe('appearance.version_conflict');
  });
});
