import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { PortalHost } from '@rn-primitives/portal';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

// Feature 010 (US6, FR-019): the shared cancel button and confirmation dialog.
const mockCancelBooking = jest.fn<(id: string, key: string) => Promise<unknown>>();
jest.mock('../../src/features/bookings/api', () => ({
  studentClient: () => ({
    cancelBooking: (id: string, key: string) => mockCancelBooking(id, key),
  }),
}));

import { CancelBookingDialog } from '../../src/features/bookings/cancel-booking-dialog';
import { initI18n } from '../../src/i18n';

beforeAll(async () => {
  await initI18n('en');
});
beforeEach(() => mockCancelBooking.mockReset());

async function setup() {
  const onCancelled = jest.fn();
  const onErrorChange = jest.fn();
  await render(
    <>
      <CancelBookingDialog
        bookingId="b1"
        predicted="free"
        onCancelled={onCancelled}
        onErrorChange={onErrorChange}
      />
      <PortalHost />
    </>,
  );
  await fireEvent.press(screen.getByText('Cancel booking'));
  return { onCancelled, onErrorChange };
}

describe('CancelBookingDialog', () => {
  it('cancels then calls onCancelled on confirm', async () => {
    mockCancelBooking.mockResolvedValue({});
    const { onCancelled } = await setup();
    await fireEvent.press(screen.getByText('Confirm cancellation'));
    await waitFor(() => expect(onCancelled).toHaveBeenCalledTimes(1));
    expect(mockCancelBooking).toHaveBeenCalledWith('b1', expect.any(String));
  });

  it('does not cancel when dismissed', async () => {
    const { onCancelled } = await setup();
    await fireEvent.press(screen.getByText('Keep my booking'));
    expect(mockCancelBooking).not.toHaveBeenCalled();
    expect(onCancelled).not.toHaveBeenCalled();
  });

  it('reports the failure and does not call onCancelled on error', async () => {
    mockCancelBooking.mockRejectedValue(new Error('boom'));
    const { onCancelled, onErrorChange } = await setup();
    await fireEvent.press(screen.getByText('Confirm cancellation'));
    await waitFor(() => expect(onErrorChange).toHaveBeenLastCalledWith(true));
    expect(onCancelled).not.toHaveBeenCalled();
  });
});
