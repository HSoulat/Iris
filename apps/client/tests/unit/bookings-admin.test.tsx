import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { ApiError } from '@iris/api-client';
import { PortalHost } from '@rn-primitives/portal';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

// Feature 002 (T106): Bookings & waitlists. The API clients are in-memory fakes.
const mockClasses = jest.fn<(query: unknown) => Promise<unknown>>();
const mockRoster = jest.fn<(classId: string) => Promise<unknown>>();
const mockCancellation = jest.fn<(classId: string) => Promise<unknown>>();
const mockCancel = jest.fn<(id: string, input: unknown) => Promise<void>>();
const mockRetryRefund = jest.fn<(id: string, reason: string) => Promise<void>>();
const mockRetryRestoration = jest.fn<(id: string, reason: string) => Promise<void>>();
const mockOffer = jest.fn<(id: string, reason: string) => Promise<void>>();
const mockMove = jest.fn<(id: string, input: unknown) => Promise<void>>();
const mockRefund = jest.fn<(id: string, input: unknown, key: string) => Promise<void>>();

jest.mock('../../src/features/teacher/api', () => ({
  teacherClient: () => ({
    listPlanningClasses: mockClasses,
    getRoster: mockRoster,
    getCancellation: mockCancellation,
  }),
  adminClient: () => ({
    cancelBookingForStudent: mockCancel,
    retryRefund: mockRetryRefund,
    retryPassRestoration: mockRetryRestoration,
    offerPlaceToWaitlistEntry: mockOffer,
    moveWaitlistEntry: mockMove,
  }),
  financeClient: () => ({ refundPaymentPartially: mockRefund }),
  teacherTransport: () => ({ fetcher: jest.fn() }),
}));
jest.mock('expo-router', () => ({
  // The owner-only notice links back to the Overview; render the child as the real Link does.
  Link: ({ children }: { children: unknown }) => children,
  usePathname: () => '/admin/bookings',
  router: { replace: jest.fn() },
}));

import { SectionGuard } from '../../src/features/admin/guard';
import { BookingsAdminScreen } from '../../src/features/bookings-admin/bookings-screen';
import {
  CancelForStudentDialog,
  ConfirmActionDialog,
  PartialRefundDialog,
} from '../../src/features/bookings-admin/support-dialogs';
import { initI18n } from '../../src/i18n';
import { setLanguage } from '../../src/preferences/language';
import type { KeyValueStorage } from '../../src/preferences/storage';

const memory: KeyValueStorage = { getItem: () => null, setItem: () => undefined };
const NOW = Date.parse('2026-10-19T10:00:00Z');
const PAID = '2026-10-25T10:00:00Z';
const LATE = '2026-10-19T18:00:00Z';

const CLASSES = [
  {
    id: 'c-1',
    title: { fr: 'Hatha doux', en: 'Gentle Hatha' },
    teacherName: 'Awa',
    startsAt: PAID,
    capacity: 12,
    bookedCount: 9,
    status: 'scheduled',
  },
  {
    id: 'c-2',
    title: { fr: 'Vinyasa', en: null },
    teacherName: 'Léa',
    startsAt: PAID,
    status: 'cancelled',
  },
];
const ATTENDEES = [
  {
    bookingId: 'b-1',
    name: 'Camille Dupont',
    email: 'camille@example.test',
    bookingStatus: 'confirmed',
    paymentStatus: 'paid',
  },
  {
    bookingId: 'b-2',
    name: 'Noa Martin',
    email: 'noa@example.test',
    bookingStatus: 'cancelled',
    paymentStatus: 'refunded',
  },
];

const withHost = (node: React.ReactNode) => (
  <>
    {node}
    <PortalHost />
  </>
);
const noop = () => undefined;

beforeAll(async () => {
  await initI18n('fr');
  setLanguage('en', memory);
});

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  for (const mock of [
    mockCancel,
    mockRetryRefund,
    mockRetryRestoration,
    mockOffer,
    mockMove,
    mockRefund,
  ]) {
    mock.mockReset().mockResolvedValue(undefined);
  }
  mockClasses.mockReset().mockResolvedValue({ items: CLASSES });
  mockRoster.mockReset().mockResolvedValue({ classId: 'c-1', attendees: ATTENDEES });
  mockCancellation.mockReset().mockResolvedValue({
    classId: 'c-2',
    status: 'processing',
    affectedBookingCount: 3,
    refundCount: 2,
    passRestorationCount: 1,
  });
});

describe('Bookings & waitlists screen', () => {
  it('searches classes, opens a roster and searches students', async () => {
    await render(withHost(<BookingsAdminScreen />));
    await waitFor(() => expect(screen.getByText('Gentle Hatha')).toBeTruthy());
    await fireEvent.changeText(screen.getByPlaceholderText(/Search a class/), 'léa');
    expect(screen.queryByText('Gentle Hatha')).toBeNull();
    await fireEvent.changeText(screen.getByPlaceholderText(/Search a class/), '');
    await fireEvent.press(screen.getByLabelText('Open Gentle Hatha'));
    await waitFor(() => expect(screen.getAllByTestId('booking-row')).toHaveLength(2));
    await fireEvent.changeText(screen.getByPlaceholderText(/Search a student/), 'noa');
    expect(screen.getAllByTestId('booking-row')).toHaveLength(1);
  });

  it('shows booked / capacity with a fill bar on each class row', async () => {
    await render(withHost(<BookingsAdminScreen />));
    await waitFor(() => expect(screen.getByText('Gentle Hatha')).toBeTruthy());
    expect(screen.getAllByTestId('fill-meter').length).toBeGreaterThan(0);
    expect(screen.getByLabelText('9 booked of 12 places')).toBeTruthy();
    expect(screen.getByText('9 / 12')).toBeTruthy();
  });

  it('offers Cancel for student only on bookings that can still be cancelled', async () => {
    await render(withHost(<BookingsAdminScreen />));
    await waitFor(() => expect(screen.getByText('Gentle Hatha')).toBeTruthy());
    await fireEvent.press(screen.getByLabelText('Open Gentle Hatha'));
    await waitFor(() => expect(screen.getAllByTestId('booking-row')).toHaveLength(2));
    expect(screen.getAllByText('Cancel for student')).toHaveLength(1);
  });

  it('shows class-cancellation progress for a cancelled class', async () => {
    await render(withHost(<BookingsAdminScreen />));
    await waitFor(() => expect(screen.getByText('Vinyasa')).toBeTruthy());
    await fireEvent.press(screen.getByLabelText('Open Vinyasa'));
    await waitFor(() => expect(screen.getByTestId('cancellation-progress')).toBeTruthy());
    expect(
      screen.getByText(/3 bookings affected · 2 refunds · 1 pass sessions restored/),
    ).toBeTruthy();
  });

  it('mounts the partial-refund dialog from a payment ID and sends the refund', async () => {
    await render(withHost(<BookingsAdminScreen />));
    await waitFor(() => expect(screen.getByText('Open the partial refund')).toBeTruthy());
    await fireEvent.press(screen.getByText('Open the partial refund'));
    expect(screen.getByText('Enter a valid payment ID.')).toBeTruthy();
    expect(screen.queryByTestId('partial-refund-dialog')).toBeNull();
    const id = '3f1c2a52-0a47-4a8e-9f55-6f0d2c1b7e10';
    await fireEvent.changeText(screen.getByLabelText('Payment reference'), id);
    await fireEvent.press(screen.getByText('Open the partial refund'));
    expect(screen.getByTestId('partial-refund-dialog')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText(/^Amount/), '5');
    await fireEvent.changeText(screen.getByLabelText('Reason'), 'Goodwill');
    await fireEvent.press(screen.getByText('Refund this amount'));
    await waitFor(() => expect(mockRefund).toHaveBeenCalled());
    expect(mockRefund.mock.calls[0]?.[0]).toBe(id);
    await waitFor(() => expect(screen.getByText('The refund was requested.')).toBeTruthy());
  });

  it('holds the partial-refund section back until the class list has loaded (no layout shift)', async () => {
    let resolve: (value: unknown) => void = () => undefined;
    mockClasses.mockReset().mockReturnValue(new Promise((r) => (resolve = r)));
    await render(withHost(<BookingsAdminScreen />));
    await waitFor(() => expect(mockClasses).toHaveBeenCalled());
    expect(screen.queryByText('Open the partial refund')).toBeNull();
    resolve({ items: CLASSES });
    await waitFor(() => expect(screen.getByText('Open the partial refund')).toBeTruthy());
  });

  it('shows the partial-refund section after a class-list load error', async () => {
    mockClasses.mockReset().mockRejectedValue(new Error('boom'));
    await render(withHost(<BookingsAdminScreen />));
    await waitFor(() => expect(screen.getByText('Open the partial refund')).toBeTruthy());
  });

  it('makes no request for a professor: the section is reserved', async () => {
    await render(
      <SectionGuard role="professor">
        <BookingsAdminScreen />
      </SectionGuard>,
    );
    expect(screen.getByText(/reserved|Reserved/i)).toBeTruthy();
    expect(mockClasses).not.toHaveBeenCalled();
    expect(mockRoster).not.toHaveBeenCalled();
  });
});

describe('Cancel for student', () => {
  const dialog = (startsAt: string, onDone = noop) =>
    withHost(
      <CancelForStudentDialog
        open
        bookingId="b-1"
        startsAt={startsAt}
        now={NOW}
        onClose={noop}
        onDone={onDone}
      />,
    );

  it('states the normal outcome, and requires a reason', async () => {
    await render(dialog(PAID));
    expect(screen.getByTestId('cancel-outcome').props.children).toMatch(/refunded|restored/);
    await fireEvent.press(screen.getByText('Cancel the booking'));
    expect(screen.getByText('A reason is required.')).toBeTruthy();
    expect(mockCancel).not.toHaveBeenCalled();
  });

  it('says there is no refund within 24 hours', async () => {
    await render(dialog(LATE));
    expect(screen.getByTestId('cancel-outcome').props.children).toMatch(/no refund/);
  });

  it('sends refundOverride false by default and true once "Refund anyway" is ticked', async () => {
    const onDone = jest.fn();
    await render(dialog(LATE, onDone));
    expect(screen.getByText(/even though the 24-hour rule would not/)).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Reason'), 'Teacher request');
    await fireEvent.press(screen.getByText('Cancel the booking'));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(mockCancel).toHaveBeenLastCalledWith('b-1', {
      reason: 'Teacher request',
      refundOverride: false,
    });
    await fireEvent.press(screen.getByText('Refund anyway'));
    await fireEvent.press(screen.getByText('Cancel the booking'));
    await waitFor(() => expect(mockCancel).toHaveBeenCalledTimes(2));
    expect(mockCancel).toHaveBeenLastCalledWith('b-1', {
      reason: 'Teacher request',
      refundOverride: true,
    });
  });

  it('shows a refusal in the dialog', async () => {
    mockCancel.mockRejectedValue(new ApiError('conflict', 409));
    await render(dialog(PAID));
    await fireEvent.changeText(screen.getByLabelText('Reason'), 'Why not');
    await fireEvent.press(screen.getByText('Cancel the booking'));
    await waitFor(() => expect(screen.getByText(/no longer possible/)).toBeTruthy());
  });
});

describe('Partial refund', () => {
  const dialog = (onDone = noop) =>
    withHost(
      <PartialRefundDialog
        open
        paymentId="p-1"
        currency="EUR"
        remainingMinor={1500}
        onClose={noop}
        onDone={onDone}
      />,
    );

  it('shows the remaining amount and requires an amount and a reason', async () => {
    await render(dialog());
    expect(screen.getByTestId('partial-remaining').props.children).toMatch(/15/);
    await fireEvent.press(screen.getByText('Refund this amount'));
    expect(screen.getByText(/Enter an amount greater than zero/)).toBeTruthy();
    expect(screen.getByText('A reason is required.')).toBeTruthy();
    expect(mockRefund).not.toHaveBeenCalled();
  });

  it('refuses an amount above the remainder without calling the server', async () => {
    await render(dialog());
    await fireEvent.changeText(screen.getByLabelText('Amount (EUR)'), '20');
    await fireEvent.changeText(screen.getByLabelText('Reason'), 'Goodwill');
    await fireEvent.press(screen.getByText('Refund this amount'));
    expect(screen.getByText(/Only .*15.* can still be refunded/)).toBeTruthy();
    expect(mockRefund).not.toHaveBeenCalled();
  });

  it('sends minor units with a reason and an idempotency key', async () => {
    const onDone = jest.fn();
    await render(dialog(onDone));
    await fireEvent.changeText(screen.getByLabelText('Amount (EUR)'), '5,50');
    await fireEvent.changeText(screen.getByLabelText('Reason'), ' Goodwill ');
    await fireEvent.press(screen.getByText('Refund this amount'));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    const [paymentId, input, key] = mockRefund.mock.calls[0] as [string, unknown, string];
    expect(paymentId).toBe('p-1');
    expect(input).toEqual({ amountMinor: 550, reason: 'Goodwill' });
    expect(key.length).toBeGreaterThanOrEqual(16);
  });

  it('shows the server refusal next to the amount with the remainder it returned', async () => {
    mockRefund.mockRejectedValue(new ApiError('Too much', 422, { remainingMinor: 700 }));
    await render(
      withHost(
        <PartialRefundDialog open paymentId="p-1" currency="EUR" onClose={noop} onDone={noop} />,
      ),
    );
    await fireEvent.changeText(screen.getByLabelText('Amount (EUR)'), '10');
    await fireEvent.changeText(screen.getByLabelText('Reason'), 'Goodwill');
    await fireEvent.press(screen.getByText('Refund this amount'));
    await waitFor(() => expect(screen.getByText(/Only .*7.* can still be refunded/)).toBeTruthy());
    expect(screen.getByTestId('partial-remaining')).toBeTruthy();
  });
});

describe('Retry, offer and move', () => {
  const dialog = (kind: 'retryRefund' | 'retryRestoration' | 'offerPlace' | 'moveWaitlist') =>
    withHost(<ConfirmActionDialog open kind={kind} targetId="t-1" onClose={noop} onDone={noop} />);

  it('retries a refund with a reason, stating the consequence', async () => {
    await render(dialog('retryRefund'));
    expect(screen.getByText(/never refunded twice/)).toBeTruthy();
    await fireEvent.press(screen.getByText('Retry the refund'));
    expect(mockRetryRefund).not.toHaveBeenCalled();
    await fireEvent.changeText(screen.getByLabelText('Reason'), 'Provider back');
    await fireEvent.press(screen.getByText('Retry the refund'));
    await waitFor(() => expect(mockRetryRefund).toHaveBeenCalledWith('t-1', 'Provider back'));
  });

  it('retries a restoration and offers a place', async () => {
    await render(dialog('retryRestoration'));
    await fireEvent.changeText(screen.getByLabelText('Reason'), 'Retry');
    await fireEvent.press(screen.getByText('Retry the restoration'));
    await waitFor(() => expect(mockRetryRestoration).toHaveBeenCalledWith('t-1', 'Retry'));
  });

  it('offers a place with a reason', async () => {
    await render(dialog('offerPlace'));
    await fireEvent.changeText(screen.getByLabelText('Reason'), 'Regular');
    await fireEvent.press(screen.getByText('Offer the place'));
    await waitFor(() => expect(mockOffer).toHaveBeenCalledWith('t-1', 'Regular'));
  });

  it('moves an entry to a 1-based position', async () => {
    await render(dialog('moveWaitlist'));
    await fireEvent.changeText(screen.getByLabelText('Reason'), 'Regular');
    await fireEvent.changeText(screen.getByLabelText('New position (1 is first)'), '0');
    await fireEvent.press(screen.getByText('Move the entry'));
    expect(screen.getByText('Enter a position of 1 or more.')).toBeTruthy();
    expect(mockMove).not.toHaveBeenCalled();
    await fireEvent.changeText(screen.getByLabelText('New position (1 is first)'), '2');
    await fireEvent.press(screen.getByText('Move the entry'));
    await waitFor(() =>
      expect(mockMove).toHaveBeenCalledWith('t-1', { position: 2, reason: 'Regular' }),
    );
  });
});
