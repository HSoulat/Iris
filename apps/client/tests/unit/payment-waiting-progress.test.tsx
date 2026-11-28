import { beforeAll, describe, expect, it, jest } from '@jest/globals';
import { render, screen } from '@testing-library/react-native';

// Feature 007 (US10 follow-up): the wait-for-payment progress bar has an accessible name.
jest.mock('expo-router', () => ({ router: { replace: jest.fn() } }));
jest.mock('../../src/features/bookings/api', () => ({
  studentClient: () => ({ getBooking: () => new Promise(() => undefined) }),
}));
jest.mock('../../src/features/notifications/use-live-updates', () => ({
  useLiveUpdates: () => undefined,
}));

import { PaymentWaiting } from '../../src/features/booking-flow/payment-waiting';
import { initI18n } from '../../src/i18n';

beforeAll(async () => {
  await initI18n('en');
});

describe('PaymentWaiting', () => {
  it('names its progress bar', async () => {
    await render(<PaymentWaiting bookingId="b1" classId="c1" />);
    expect(
      screen.getByRole('progressbar', { name: /waiting for your payment to be confirmed/i }),
    ).toBeTruthy();
  });
});
