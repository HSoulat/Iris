import { describe, expect, it, jest } from '@jest/globals';

import { createFinanceClient, financeReportUrl } from '../src/finance';

const auth = { kind: 'bearer', getAccessToken: async () => 'token' } as const;

describe('financeReportUrl', () => {
  it('builds the report URL with period, format and language', () => {
    expect(
      financeReportUrl('https://iris.example/', {
        fromDate: '2026-10-01',
        toDate: '2026-10-31',
        format: 'pdf',
        lang: 'en',
      }),
    ).toBe(
      'https://iris.example/api/v1/admin/finance/report?fromDate=2026-10-01&toDate=2026-10-31&format=pdf&lang=en',
    );
  });
});

describe('finance client', () => {
  it('sends the idempotency key on a partial refund', async () => {
    const fetcher = jest.fn(async () => new Response(null, { status: 202 }));
    const client = createFinanceClient(
      'https://iris.example',
      auth,
      fetcher as unknown as typeof fetch,
    );
    await client.refundPaymentPartially('p-1', { amountMinor: 500, reason: 'Goodwill' }, 'key-1');
    const [url, init] = fetcher.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.pathname).toBe('/api/v1/admin/payments/p-1/refunds');
    expect((init.headers as Record<string, string>)['Idempotency-Key']).toBe('key-1');
    expect(init.method).toBe('POST');
  });

  it('unwraps adjustments and queries by period', async () => {
    const fetcher = jest.fn(
      async () =>
        new Response(JSON.stringify({ items: [{ reference: 'ADJ-1' }] }), { status: 200 }),
    );
    const client = createFinanceClient(
      'https://iris.example',
      auth,
      fetcher as unknown as typeof fetch,
    );
    const items = await client.listFinanceAdjustments({
      fromDate: '2026-10-01',
      toDate: '2026-10-31',
    });
    expect(items).toHaveLength(1);
    const [url] = fetcher.mock.calls[0] as unknown as [URL];
    expect(url.search).toBe('?fromDate=2026-10-01&toDate=2026-10-31');
  });
});
