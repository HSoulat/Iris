import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, renderHook, waitFor } from '@testing-library/react-native';

// Feature 010 (US3, R4): the booking flow hook shared by the booking page and the pop-up.
const mockClient = {
  listPasses: jest.fn<(...a: unknown[]) => Promise<unknown>>(),
  listBookings: jest.fn<(...a: unknown[]) => Promise<unknown>>(),
  requestBooking: jest.fn<(...a: unknown[]) => Promise<unknown>>(),
  applyPass: jest.fn<(...a: unknown[]) => Promise<unknown>>(),
  startCheckout: jest.fn<(...a: unknown[]) => Promise<unknown>>(),
  validateVoucher: jest.fn<(...a: unknown[]) => Promise<unknown>>(),
};
const mockCatalog = { getClass: jest.fn<(...a: unknown[]) => Promise<unknown>>() };

jest.mock('expo-linking', () => ({ createURL: (path: string) => `iris://${path}` }));
jest.mock('../../src/features/bookings/api', () => ({ studentClient: () => mockClient }));
jest.mock('../../src/features/public-catalog/use-catalog-resource', () => ({
  publicCatalogClient: () => mockCatalog,
}));

import { useBookingFlow } from '../../src/features/booking-flow/use-booking-flow';
import { initI18n } from '../../src/i18n';

const klass = (over: Record<string, unknown> = {}) => ({
  id: 'c1',
  title: { fr: 'Hatha', en: 'Hatha' },
  availableCount: 5,
  priceMinor: 1800,
  ...over,
});
const pass = {
  id: 'p1',
  status: 'active',
  remainingSessions: 4,
  expiresAt: '2026-12-01T00:00:00Z',
};
const booking = (over: Record<string, unknown> = {}) => ({
  id: 'b1',
  classId: 'c1',
  status: 'pending_payment',
  paymentStatus: 'pending',
  ...over,
});

beforeAll(async () => {
  await initI18n('en');
});

beforeEach(() => {
  jest.resetAllMocks();
  mockCatalog.getClass.mockResolvedValue(klass());
  mockClient.listPasses.mockResolvedValue({ items: [pass] });
  mockClient.listBookings.mockResolvedValue({ items: [] });
});

async function loaded(options?: Parameters<typeof useBookingFlow>[1]) {
  const hook = await renderHook(() => useBookingFlow('c1', options));
  await waitFor(() => expect(hook.result.current.state.status).toBe('success'));
  return hook;
}

describe('useBookingFlow pass choice', () => {
  // The API lists the newest purchase first: p-new expires later than p-old.
  const older = {
    id: 'p-old',
    status: 'active',
    remainingSessions: 2,
    expiresAt: '2026-12-01T00:00:00Z',
  };
  const newer = {
    id: 'p-new',
    status: 'active',
    remainingSessions: 9,
    expiresAt: '2027-03-01T00:00:00Z',
  };

  async function confirmWith(setId?: string) {
    const confirmed = booking({ status: 'confirmed', paymentStatus: 'confirmed' });
    mockClient.requestBooking.mockResolvedValue({ kind: 'booking', booking: booking() });
    mockClient.applyPass.mockResolvedValue({ settled: true, booking: confirmed });
    mockClient.listPasses.mockResolvedValue({ items: [newer, older] });
    const { result } = await loaded();
    expect(result.current.passes.map((p: { id: string }) => p.id)).toEqual(['p-old', 'p-new']);
    if (setId) await act(async () => result.current.setPassId(setId));
    await act(async () => {
      await result.current.confirm();
    });
    return result;
  }

  it('applies the pass expiring first by default, whatever order the API gives', async () => {
    const result = await confirmWith();
    expect(result.current.passId).toBe('p-old');
    expect(mockClient.applyPass).toHaveBeenCalledWith(
      'b1',
      'p-old',
      expect.stringMatching(/-pass$/),
    );
  });

  it('applies the pass the student picked', async () => {
    await confirmWith('p-new');
    expect(mockClient.applyPass).toHaveBeenCalledWith(
      'b1',
      'p-new',
      expect.stringMatching(/-pass$/),
    );
  });

  it('uses a new pass-application key when another pass is picked after a failure', async () => {
    mockClient.requestBooking.mockResolvedValue({ kind: 'booking', booking: booking() });
    mockClient.applyPass.mockRejectedValueOnce(new Error('boom'));
    mockClient.applyPass.mockResolvedValue({ settled: false, booking: booking() });
    mockClient.listPasses.mockResolvedValue({ items: [newer, older] });
    const { result } = await loaded();
    await act(async () => {
      await result.current.confirm();
    });
    await act(async () => result.current.setPassId('p-new'));
    await act(async () => {
      await result.current.confirm();
    });
    const [first, second] = mockClient.applyPass.mock.calls;
    expect(first[2]).not.toEqual(second[2]);
  });
});

describe('useBookingFlow', () => {
  it('preselects the pass when one is eligible', async () => {
    const { result } = await loaded();
    expect(result.current.choice).toBe('pass');
    expect(result.current.passes).toHaveLength(1);
  });

  it('preselects online payment without an eligible pass', async () => {
    mockClient.listPasses.mockResolvedValue({
      items: [
        { ...pass, remainingSessions: 0 },
        { ...pass, id: 'p2', status: 'expired' },
      ],
    });
    const { result } = await loaded();
    expect(result.current.choice).toBe('online');
  });

  it('blocks confirmation until a required voucher is accepted', async () => {
    const { result } = await loaded();
    await act(async () => result.current.setChoice('voucher'));
    expect(result.current.canConfirm).toBe(false);
    await act(async () => result.current.setVoucher('WELCOME'));
    mockClient.validateVoucher.mockResolvedValue({ accepted: false });
    await act(async () => result.current.checkVoucher());
    expect(result.current.canConfirm).toBe(false);
    mockClient.validateVoucher.mockResolvedValue({
      accepted: true,
      totalAmountMinor: 900,
      currency: 'EUR',
    });
    await act(async () => result.current.checkVoucher());
    expect(result.current.canConfirm).toBe(true);
    expect(mockClient.validateVoucher).toHaveBeenLastCalledWith({
      code: 'WELCOME',
      purchaseType: 'class_booking',
      purchaseReference: 'c1',
    });
  });

  it('returns waitlisted for a full class', async () => {
    mockCatalog.getClass.mockResolvedValue(klass({ availableCount: 0 }));
    mockClient.requestBooking.mockResolvedValue({ kind: 'waitlist', entry: { id: 'w1' } });
    const { result } = await loaded();
    expect(result.current.full).toBe(true);
    expect(result.current.canConfirm).toBe(true);
    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.confirm();
    });
    expect(outcome).toEqual({ kind: 'waitlisted', entry: { id: 'w1' } });
  });

  it.each(['pending_payment', 'confirmed'])('reports an existing %s booking', async (status) => {
    mockClient.listBookings.mockResolvedValue({
      items: [booking({ id: 'x', classId: 'other' }), booking({ status })],
    });
    const { result } = await loaded();
    expect(result.current.alreadyBooked?.id).toBe('b1');
  });

  it('ignores cancelled bookings for the class', async () => {
    mockClient.listBookings.mockResolvedValue({ items: [booking({ status: 'cancelled' })] });
    const { result } = await loaded();
    expect(result.current.alreadyBooked).toBeNull();
  });

  it('gives confirmed, not navigation, for a settled pass booking', async () => {
    const confirmed = booking({ status: 'confirmed', paymentStatus: 'confirmed' });
    mockClient.requestBooking.mockResolvedValue({ kind: 'booking', booking: booking() });
    mockClient.applyPass.mockResolvedValue({ settled: true, booking: confirmed });
    const { result } = await loaded();
    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.confirm();
    });
    expect(outcome).toEqual({ kind: 'confirmed', booking: confirmed });
    expect(mockClient.applyPass).toHaveBeenCalledWith('b1', 'p1', expect.stringMatching(/-pass$/));
  });

  it('waits when the pass application is not settled yet', async () => {
    mockClient.requestBooking.mockResolvedValue({ kind: 'booking', booking: booking() });
    mockClient.applyPass.mockResolvedValue({ settled: false, booking: booking() });
    const { result } = await loaded();
    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.confirm();
    });
    expect(outcome).toEqual({
      kind: 'waiting',
      bookingId: 'b1',
      returnPath: '/book/c1/return?bookingId=b1',
    });
  });

  it('redirects to the provider for online payment, with the default return URL', async () => {
    mockClient.listPasses.mockResolvedValue({ items: [] });
    mockClient.requestBooking.mockResolvedValue({ kind: 'booking', booking: booking() });
    mockClient.startCheckout.mockResolvedValue({ providerRedirectUrl: 'https://pay.example/x' });
    const { result } = await loaded();
    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.confirm();
    });
    expect(outcome).toEqual({ kind: 'redirect', url: 'https://pay.example/x', bookingId: 'b1' });
    expect(mockClient.startCheckout).toHaveBeenCalledWith(
      expect.objectContaining({
        purchaseReference: 'b1',
        returnUrl: 'iris:///book/c1/return?bookingId=b1',
      }),
      expect.stringMatching(/-checkout$/),
    );
  });

  it('confirms a free checkout at once, without a redirect', async () => {
    mockClient.listPasses.mockResolvedValue({ items: [] });
    mockClient.requestBooking.mockResolvedValue({ kind: 'booking', booking: booking() });
    mockClient.startCheckout.mockResolvedValue({ status: 'confirmed', providerRedirectUrl: null });
    const { result } = await loaded();
    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.confirm();
    });
    expect(outcome).toMatchObject({
      kind: 'confirmed',
      booking: { id: 'b1', status: 'confirmed' },
    });
  });

  it('builds a schedule return path for the provider', async () => {
    mockClient.listPasses.mockResolvedValue({ items: [] });
    mockClient.requestBooking.mockResolvedValue({ kind: 'booking', booking: booking() });
    mockClient.startCheckout.mockResolvedValue({ providerRedirectUrl: 'https://pay.example/x' });
    const { result } = await loaded({
      returnPath: (id) => `/schedule?week=2026-11-02&day=2026-11-04&book=c1&booking=${id}`,
    });
    await act(async () => {
      await result.current.confirm();
    });
    expect(mockClient.startCheckout).toHaveBeenCalledWith(
      expect.objectContaining({
        returnUrl: 'iris:///schedule?week=2026-11-02&day=2026-11-04&book=c1&booking=b1',
      }),
      expect.any(String),
    );
  });

  it('keeps one idempotency key per intent', async () => {
    mockClient.listPasses.mockResolvedValue({ items: [] });
    mockClient.requestBooking
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValue({ kind: 'booking', booking: booking({ status: 'confirmed' }) });
    const { result } = await loaded();
    let outcome: unknown;
    await act(async () => {
      outcome = await result.current.confirm();
    });
    expect(outcome).toMatchObject({ kind: 'error' });
    await act(async () => {
      await result.current.confirm();
    });
    await act(async () => {
      await result.current.confirm();
    });
    const keys = mockClient.requestBooking.mock.calls.map((call) => call[1]);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[1]);
  });
  // T035: the services send no stable `code` for these booking failures (free-text `detail`
  // only), so the flow reports the translated generic message, never the server's text.
  describe('translated problems (T035)', () => {
    it('reports a refused payment (checkout failure) as a translated error', async () => {
      mockClient.listPasses.mockResolvedValue({ items: [] });
      mockClient.requestBooking.mockResolvedValue({ kind: 'booking', booking: booking() });
      mockClient.startCheckout.mockRejectedValue(new Error('Payment provider refused the card'));
      const { result } = await loaded();
      let outcome: unknown;
      await act(async () => {
        outcome = await result.current.confirm();
      });
      expect(outcome).toEqual({
        kind: 'error',
        message: 'The booking did not go through. Please try again in a moment.',
      });
    });

    it('reports a 409 duplicate booking as the translated error, not the server text', async () => {
      mockClient.requestBooking.mockRejectedValue(
        new Error('You already have an active booking for this class'),
      );
      const { result } = await loaded();
      let outcome: unknown;
      await act(async () => {
        outcome = await result.current.confirm();
      });
      expect(outcome).toMatchObject({
        kind: 'error',
        message: 'The booking did not go through. Please try again in a moment.',
      });
    });

    it('translates a voucher check failure', async () => {
      const { result } = await loaded();
      await act(async () => result.current.setChoice('voucher'));
      await act(async () => result.current.setVoucher('WELCOME'));
      jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      mockClient.validateVoucher.mockRejectedValue(new Error('boom'));
      await act(async () => result.current.checkVoucher());
      expect(result.current.problem).toBe('The voucher could not be checked. Please try again.');
    });
  });
});
