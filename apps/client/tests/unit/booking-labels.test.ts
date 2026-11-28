import { predictCancellationOutcome, recordedOutcomeKey } from '../../src/features/bookings/labels';

const NOW = Date.parse('2026-10-14T10:00:00Z');
const in25h = '2026-10-15T11:00:00Z';
const in23h = '2026-10-15T09:00:00Z';

describe('predictCancellationOutcome (FR-020, FR-021)', () => {
  it.each([
    [{ status: 'pending_payment', paymentStatus: 'pending' }, in25h, 1500, 'release'],
    [{ status: 'confirmed', paymentStatus: null }, in25h, 0, 'free'],
    [{ status: 'confirmed', paymentStatus: 'confirmed' }, in25h, 1500, 'refund'],
    [{ status: 'confirmed', paymentStatus: null }, in25h, 1500, 'pass'],
    [{ status: 'confirmed', paymentStatus: 'confirmed' }, in23h, 1500, 'late'],
    [{ status: 'confirmed', paymentStatus: null }, in23h, 1500, 'late'],
  ] as const)('%j starting %s at %d → %s', (booking, startsAt, priceMinor, expected) => {
    expect(predictCancellationOutcome({ booking, startsAt, priceMinor, now: NOW })).toBe(expected);
  });

  it('never exposes unknown recorded outcomes', () => {
    expect(recordedOutcomeKey('refund_requested')).toBe('outcome.refund_requested');
    expect(recordedOutcomeKey('something_else')).toBeNull();
    expect(recordedOutcomeKey(null)).toBeNull();
  });
});
