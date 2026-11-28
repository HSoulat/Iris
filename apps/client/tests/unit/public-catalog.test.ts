import { describe, expect, it } from '@jest/globals';
import { ApiError, createPublicCatalogClient } from '@iris/api-client';

describe('public catalog REST client', () => {
  it('requests versioned public routes and encodes path parameters', async () => {
    const requestedUrls: string[] = [];
    const fetcher: typeof fetch = async (input) => {
      requestedUrls.push(String(input));
      return new Response(JSON.stringify({ id: 'page-id', slug: 'studio/about' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };
    const client = createPublicCatalogClient('https://api.example.test', fetcher);

    await client.getPage('studio/about');

    expect(requestedUrls).toEqual(['https://api.example.test/api/v1/pages/studio%2Fabout']);
  });

  it('preserves API problem details and status codes', async () => {
    const fetcher: typeof fetch = async () =>
      new Response(JSON.stringify({ detail: 'Page not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    const client = createPublicCatalogClient('https://api.example.test', fetcher);

    await expect(client.getPage('missing')).rejects.toBeInstanceOf(ApiError);
    await expect(client.getPage('missing')).rejects.toMatchObject({
      message: 'Page not found',
      status: 404,
    });
  });

  it('reports invalid API base URLs before making a request', () => {
    expect(() => createPublicCatalogClient('/relative')).toThrow('must be an absolute URL');
    expect(() => createPublicCatalogClient('file:///tmp/api')).toThrow('must use HTTP or HTTPS');
  });
});
