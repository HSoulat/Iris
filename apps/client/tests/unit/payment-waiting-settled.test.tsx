import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { act, render, screen, waitFor } from '@testing-library/react-native';

// Feature 010 (T032): optional onSettled callback for the confirmed outcome.
const mockReplace = jest.fn();
const mockGetBooking = jest.fn<() => Promise<unknown>>();
let liveHandler: ((event: { aggregateId?: string } | null) => void) | undefined;

jest.mock('expo-router', () => ({ router: { replace: (...a: unknown[]) => mockReplace(...a) } }));
jest.mock('../../src/features/bookings/api', () => ({
  studentClient: () => ({ getBooking: () => mockGetBooking() }),
}));
jest.mock('../../src/features/notifications/use-live-updates', () => ({
  useLiveUpdates: (h: (event: { aggregateId?: string } | null) => void) => {
    liveHandler = h;
  },
}));

import { PaymentWaiting } from '../../src/features/booking-flow/payment-waiting';
import { initI18n } from '../../src/i18n';

const confirmed = { id: 'b1', status: 'confirmed', paymentStatus: 'paid' };
const failed = { id: 'b1', status: 'expired', paymentStatus: 'failed' };

beforeAll(async () => {
  await initI18n('en');
});

beforeEach(() => {
  mockReplace.mockClear();
  mockGetBooking.mockReset();
  liveHandler = undefined;
});

describe('PaymentWaiting onSettled', () => {
  it('calls onSettled once with the confirmed booking and does not route', async () => {
    mockGetBooking.mockResolvedValue(confirmed);
    const onSettled = jest.fn();
    await render(<PaymentWaiting bookingId="b1" classId="c1" onSettled={onSettled} />);
    await waitFor(() => expect(onSettled).toHaveBeenCalledTimes(1));
    expect(onSettled).toHaveBeenCalledWith(confirmed);
    // Repeated live updates with the same confirmed state do not call it again.
    await act(async () => {
      liveHandler?.({ aggregateId: 'b1' });
      liveHandler?.(null);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('routes to the booking detail when no onSettled is given', async () => {
    mockGetBooking.mockResolvedValue(confirmed);
    await render(<PaymentWaiting bookingId="b1" classId="c1" />);
    const button = await screen.findByRole('button', { name: /see my booking|booking/i });
    await act(async () => {
      button.props.onClick?.();
      button.props.onPress?.();
    });
    expect(mockReplace).toHaveBeenCalledWith({
      pathname: '/bookings/[bookingId]',
      params: { bookingId: 'b1' },
    });
  });

  it('keeps the failed branch routing even with onSettled', async () => {
    mockGetBooking.mockResolvedValue(failed);
    const onSettled = jest.fn();
    await render(<PaymentWaiting bookingId="b1" classId="c1" onSettled={onSettled} />);
    const button = await screen.findByRole('button', { name: /book again/i });
    await act(async () => {
      button.props.onClick?.();
      button.props.onPress?.();
    });
    expect(mockReplace).toHaveBeenCalledWith({
      pathname: '/classes/[classId]',
      params: { classId: 'c1' },
    });
    expect(onSettled).not.toHaveBeenCalled();
  });
});
