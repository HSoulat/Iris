import { beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { PortalHost } from '@rn-primitives/portal';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

// Feature 010 (T187, US6): "My bookings" is one top-down list in date order; upcoming active
// bookings carry "Add to calendar" and "Cancel" (when cancellable) without nesting a button in
// the link to the detail page.
const mockReload = jest.fn();
const mockOpenURL = jest.fn();
const mockCancelBooking = jest.fn<(id: string, key: string) => Promise<unknown>>();
const mockState: { current: { status: string; data?: unknown } } = {
  current: { status: 'loading' },
};
jest.mock('../../src/features/bookings/use-bookings', () => {
  const actual = jest.requireActual('../../src/features/bookings/use-bookings') as object;
  return {
    ...actual,
    useStudentResource: () => ({ state: mockState.current, reload: mockReload }),
  };
});
jest.mock('../../src/features/bookings/api', () => ({
  studentClient: () => ({
    cancelBooking: (id: string, key: string) => mockCancelBooking(id, key),
  }),
}));
jest.mock('../../src/config/api-base-url', () => ({ apiBaseUrl: () => 'https://api.example.org' }));
jest.mock('expo-linking', () => ({ openURL: (u: string) => mockOpenURL(u), createURL: jest.fn() }));
jest.mock('../../src/features/notifications/use-live-updates', () => ({
  useLiveUpdates: () => undefined,
}));
jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({ timeZone: 'Europe/Paris', currency: 'EUR' }),
}));
jest.mock('../../src/features/public-catalog/page-head', () => ({ PageHead: () => null }));
jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
  Link: ({ children }: { children: unknown }) => children,
}));

import BookingsScreen from '../../app/(student)/bookings/index';
import { initI18n } from '../../src/i18n';

beforeAll(async () => {
  await initI18n('en');
});
beforeEach(() => {
  mockReload.mockReset();
  mockOpenURL.mockReset();
  mockCancelBooking.mockReset();
});

const cls = (id: string, startsAt: string, title: string) => [
  id,
  { id, startsAt, title: { fr: title, en: title }, teacherName: 'Ada', priceMinor: 0 },
];
const booking = (id: string, classId: string, status: string) => ({
  id,
  classId,
  status,
  paymentStatus: null,
  createdAt: '2026-10-01T00:00:00Z',
});

function seed() {
  mockState.current = {
    status: 'success',
    data: {
      offers: [],
      bookings: [
        booking('b-late', 'c-late', 'confirmed'),
        booking('b-soon', 'c-soon', 'confirmed'),
        booking('b-pending', 'c-pending', 'pending_payment'),
        booking('b-past', 'c-past', 'attended'),
        booking('b-old', 'c-old', 'confirmed'),
      ],
      classes: new Map([
        cls('c-late', '2099-03-01T10:00:00Z', 'Late class'),
        cls('c-soon', '2099-01-01T10:00:00Z', 'Soon class'),
        cls('c-pending', '2099-02-01T10:00:00Z', 'Pending class'),
        cls('c-past', '2020-02-01T10:00:00Z', 'Recent past'),
        cls('c-old', '2020-01-01T10:00:00Z', 'Old past'),
      ] as never),
    },
  };
}

describe('MyBookingsScreen list', () => {
  it('lays upcoming bookings out in one column, soonest first', async () => {
    seed();
    await render(<BookingsScreen />);
    expect(screen.queryByTestId('student-grid')).toBeNull();
    const stack = screen.getByTestId('student-stack');
    expect(stack.children).toHaveLength(3);
    const text = JSON.stringify(screen.toJSON());
    expect(text.indexOf('Soon class')).toBeLessThan(text.indexOf('Pending class'));
    expect(text.indexOf('Pending class')).toBeLessThan(text.indexOf('Late class'));
  });

  it('shows the actions only on cancellable upcoming bookings', async () => {
    seed();
    await render(<BookingsScreen />);
    // Confirmed upcoming: calendar + cancel; pending: cancel only (no .ics).
    expect(screen.getAllByLabelText(/^Add to calendar: /)).toHaveLength(2);
    expect(screen.getAllByLabelText(/^Cancel booking: /)).toHaveLength(3);
    expect(screen.getByLabelText(/^Add to calendar: Soon class/)).toBeTruthy();
  });

  it('opens the .ics link of the booking', async () => {
    seed();
    await render(<BookingsScreen />);
    await fireEvent.press(screen.getByLabelText(/^Add to calendar: Soon class/));
    expect(mockOpenURL).toHaveBeenCalledWith(
      'https://api.example.org/api/v1/bookings/b-soon/calendar.ics?lang=fr',
    );
  });

  it('cancels through the dialog and reloads the list', async () => {
    seed();
    mockCancelBooking.mockResolvedValue({});
    await render(
      <>
        <BookingsScreen />
        <PortalHost />
      </>,
    );
    await fireEvent.press(screen.getByLabelText(/^Cancel booking: Soon class/));
    expect(screen.getByText('Confirm cancellation')).toBeTruthy();
    await fireEvent.press(screen.getByText('Confirm cancellation'));
    await waitFor(() => expect(mockReload).toHaveBeenCalledTimes(1));
    expect(mockCancelBooking).toHaveBeenCalledWith('b-soon', expect.any(String));
  });

  it('gives past bookings no actions and lists them most recent first', async () => {
    seed();
    await render(<BookingsScreen />);
    await fireEvent.press(screen.getByText('Past'));
    const text = JSON.stringify(screen.toJSON());
    expect(text.indexOf('Recent past')).toBeLessThan(text.indexOf('Old past'));
    expect(screen.queryAllByLabelText(/Soon class/)).toHaveLength(0);
  });
});
