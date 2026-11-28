import { describe, expect, it } from '@jest/globals';

import { createPublicCatalogClient } from '../src/public-catalog';

// Feature 010 (T055): the pricing page lists pass offers while signed out, so the call sends
// no credentials and no CSRF pair.
describe('PublicCatalogClient.listPassOffers', () => {
  it('GETs /api/v1/pass-offers without Authorization or CSRF and parses items', async () => {
    const calls: { url: URL; init: RequestInit }[] = [];
    const offer = {
      id: 'o1',
      name: '10 classes',
      sessionCount: 10,
      validityDays: 90,
      priceMinor: 12000,
      currency: 'EUR',
      status: 'published',
    };
    const fetcher = (async (input: URL | string, init: RequestInit = {}) => {
      calls.push({ url: new URL(String(input)), init });
      return new Response(JSON.stringify({ items: [offer] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch;

    const client = createPublicCatalogClient('https://iris.example', fetcher);
    const result = await client.listPassOffers();

    expect(result.items).toEqual([offer]);
    expect(calls).toHaveLength(1);
    expect(calls[0].url.pathname).toBe('/api/v1/pass-offers');
    expect(calls[0].init.method ?? 'GET').toBe('GET');
    const headers = Object.fromEntries(
      Object.entries((calls[0].init.headers ?? {}) as Record<string, string>).map(([k, v]) => [
        k.toLowerCase(),
        v,
      ]),
    );
    expect(headers.authorization).toBeUndefined();
    expect(headers['x-csrf-token']).toBeUndefined();
    expect(calls[0].init.credentials).toBeUndefined();
  });
});
