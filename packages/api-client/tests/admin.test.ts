import { describe, expect, it, jest } from '@jest/globals';

import { createAdminClient, mergeAttention, type AttentionItem } from '../src/admin';

const item = (kind: AttentionItem['kind'], severity: AttentionItem['severity']): AttentionItem => ({
  kind,
  severity,
  count: 1,
  label: kind,
  target: '/admin',
});

describe('mergeAttention', () => {
  it('orders critical, warning, then info across lists', () => {
    const merged = mergeAttention([
      [item('invitation_pending', 'info'), item('refund_failed', 'warning')],
      [item('class_cancellation_failed', 'critical')],
      [item('account_deletion_stalled', 'critical')],
    ]);
    expect(merged.map((entry) => entry.kind)).toEqual([
      'class_cancellation_failed',
      'account_deletion_stalled',
      'refund_failed',
      'invitation_pending',
    ]);
  });

  it('keeps the input order within a severity and does not mutate its input', () => {
    const first = [item('refund_failed', 'warning'), item('pass_restoration_failed', 'warning')];
    const second = [item('offboarding_in_progress', 'warning')];
    const merged = mergeAttention([first, second]);
    expect(merged.map((entry) => entry.kind)).toEqual([
      'refund_failed',
      'pass_restoration_failed',
      'offboarding_in_progress',
    ]);
    expect(first).toHaveLength(2);
  });

  it('returns an empty list for no items', () => {
    expect(mergeAttention([[], []])).toEqual([]);
  });
});

// Feature 002 (T106): owner support actions.
describe('support actions', () => {
  const auth = { kind: 'bearer', getAccessToken: async () => 'token' } as const;
  const setup = (response: () => Response) => {
    const fetcher = jest.fn(async () => response());
    const client = createAdminClient(
      'https://iris.example',
      auth,
      fetcher as unknown as typeof fetch,
    );
    const call = () => {
      const [url, init] = fetcher.mock.calls[0] as unknown as [URL, RequestInit];
      return { url, init, body: JSON.parse(String(init.body)) as unknown };
    };
    return { client, call };
  };

  it('retries a refund and a pass restoration with a reason', async () => {
    const refund = setup(() => new Response(null, { status: 202 }));
    await refund.client.retryRefund('r-1', 'Provider back');
    expect(refund.call().url.pathname).toBe('/api/v1/admin/refunds/r-1/retry');
    expect(refund.call().body).toEqual({ reason: 'Provider back' });
    const restoration = setup(() => new Response(null, { status: 202 }));
    await restoration.client.retryPassRestoration('s-1', 'Retry');
    expect(restoration.call().url.pathname).toBe('/api/v1/admin/pass-restorations/s-1/retry');
  });

  it('cancels for a student without an override by default', async () => {
    const plain = setup(() => new Response('{}', { status: 202 }));
    await plain.client.cancelBookingForStudent('b-1', { reason: 'Ill' });
    expect(plain.call().url.pathname).toBe('/api/v1/admin/bookings/b-1/cancel');
    expect(plain.call().body).toEqual({ reason: 'Ill', refundOverride: false });
    const forced = setup(() => new Response('{}', { status: 202 }));
    await forced.client.cancelBookingForStudent('b-1', { reason: 'Ill', refundOverride: true });
    expect(forced.call().body).toEqual({ reason: 'Ill', refundOverride: true });
  });

  it('moves and offers on a waitlist entry', async () => {
    const move = setup(() => new Response(null, { status: 204 }));
    await move.client.moveWaitlistEntry('e-1', { position: 2, reason: 'Regular' });
    expect(move.call().url.pathname).toBe('/api/v1/admin/waitlist-entries/e-1/move');
    expect(move.call().body).toEqual({ position: 2, reason: 'Regular' });
    const offer = setup(() => new Response(null, { status: 202 }));
    await offer.client.offerPlaceToWaitlistEntry('e-1', 'Regular');
    expect(offer.call().url.pathname).toBe('/api/v1/admin/waitlist-entries/e-1/offer');
    expect(offer.call().body).toEqual({ reason: 'Regular' });
  });
});
