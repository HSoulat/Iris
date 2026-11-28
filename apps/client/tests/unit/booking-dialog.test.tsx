import { afterEach, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { PortalHost } from '@rn-primitives/portal';
import { act, configure, fireEvent, render, screen } from '@testing-library/react-native';
import { BackHandler, Platform } from 'react-native';

// Feature 010 T033 (US3, FR-030..FR-036): the booking pop-up and its states. The flow hook and
// the waiting view are in-memory fakes; the panel, the confirmation and the Dialog are real.
const mockOpenURL = jest.fn<(url: string) => Promise<void>>();
const mockPush = jest.fn();
let mockFlow: Record<string, unknown> = {};
let mockOptions: { returnPath?: (id: string) => string } | undefined;
let mockSettled: ((booking: unknown) => void) | undefined;

jest.mock('expo-linking', () => ({
  openURL: (url: string) => mockOpenURL(url),
  createURL: (p: string) => p,
}));
jest.mock('expo-router', () => ({
  Link: ({ children }: { children: unknown }) => children,
  router: { push: (href: unknown) => mockPush(href) },
}));
jest.mock('../../src/preferences/language', () => ({ useLanguage: () => 'en' }));
jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({ timeZone: 'Europe/Paris', currency: 'EUR' }),
}));
jest.mock('../../src/features/bookings/api', () => ({
  studentClient: () => ({ getCalendarEntryUrl: () => 'https://x.test/cal.ics' }),
}));
jest.mock('../../src/features/booking-flow/use-booking-flow', () => ({
  useBookingFlow: (_id: string, options?: { returnPath?: (id: string) => string }) => {
    mockOptions = options;
    return mockFlow;
  },
}));
jest.mock('../../src/features/booking-flow/payment-waiting', () => {
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    PaymentWaiting: ({
      bookingId,
      onSettled,
    }: {
      bookingId: string;
      onSettled?: (b: unknown) => void;
    }) => {
      mockSettled = onSettled;
      return <Text>{`waiting-${bookingId}`}</Text>;
    },
  };
});

import { BookingDialog } from '../../src/features/booking-flow/booking-dialog';
import { initI18n } from '../../src/i18n';

const item = {
  id: 'c1',
  title: { fr: 'Hatha', en: 'Hatha' },
  teacherName: 'Awa',
  startsAt: '2026-11-03T18:00:00Z',
  endsAt: '2026-11-03T19:00:00Z',
  timezone: 'Europe/Paris',
  location: 'Studio A',
};

const P1 = { id: 'p1', remainingSessions: 4, expiresAt: '2026-12-01T00:00:00Z' };

function setFlow(over: Record<string, unknown> = {}) {
  mockFlow = {
    state: { status: 'success' },
    reload: jest.fn(),
    item,
    passes: [P1],
    passId: 'p1',
    selectedPass: P1,
    setPassId: jest.fn(),
    alreadyBooked: null,
    full: false,
    price: 1800,
    choice: 'pass',
    setChoice: jest.fn(),
    voucher: '',
    setVoucher: jest.fn(),
    quote: null,
    checkVoucher: jest.fn(),
    problem: null,
    pending: false,
    error: null,
    canConfirm: true,
    confirm: jest.fn(async () => ({ kind: 'error', message: 'x' })),
    ...over,
  };
}

const original = Platform.OS;
beforeAll(async () => {
  // The modal dialog marks the rest of the tree hidden; its own content is queried directly.
  configure({ defaultIncludeHiddenElements: true });
  await initI18n('en');
});
beforeEach(() => {
  jest.useFakeTimers();
  mockOpenURL.mockClear();
  mockPush.mockClear();
  mockSettled = undefined;
  setFlow();
});
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
  Platform.OS = original;
});

async function open(props: Partial<React.ComponentProps<typeof BookingDialog>> = {}) {
  const onClose = jest.fn();
  await render(
    <>
      <BookingDialog
        classId="c1"
        returnPath={(id) => `/schedule?book=c1&booking=${id}`}
        onClose={onClose}
        {...props}
      />
      <PortalHost />
    </>,
  );
  return onClose;
}

describe('BookingDialog', () => {
  it('opens on the panel, named by the class title, and builds the schedule return path', async () => {
    await open();
    expect(screen.getByTestId('booking-dialog')).toBeTruthy();
    expect(screen.getByTestId('booking-panel')).toBeTruthy();
    expect(screen.getAllByText('Hatha')).toHaveLength(1);
    expect(mockOptions?.returnPath?.('b7')).toBe('/schedule?book=c1&booking=b7');
  });

  it('closes with Cancel before confirming', async () => {
    const onClose = await open();
    await fireEvent.press(screen.getByText('Cancel'));
    expect(onClose).toHaveBeenLastCalledWith({ booked: false });
  });

  it('shows the confirmation after a confirmed booking and Done closes as booked', async () => {
    setFlow({ confirm: jest.fn(async () => ({ kind: 'confirmed', booking: { id: 'b1' } })) });
    const onClose = await open();
    await fireEvent.press(screen.getByText('Confirm booking'));
    expect(screen.getByText('Booking confirmed')).toBeTruthy();
    expect(screen.queryByTestId('booking-panel')).toBeNull();
    await fireEvent.press(screen.getByText('Done'));
    expect(onClose).toHaveBeenCalledWith({ booked: true });
  });

  it('opens the payment provider for a redirect result', async () => {
    setFlow({
      confirm: jest.fn(async () => ({
        kind: 'redirect',
        url: 'https://pay.test/x',
        bookingId: 'b2',
      })),
      choice: 'online',
    });
    await open();
    await fireEvent.press(screen.getByText('Confirm booking'));
    expect(mockOpenURL).toHaveBeenCalledWith('https://pay.test/x');
  });

  it('waits for the server when a booking id is present, then shows the confirmation', async () => {
    await open({ bookingId: 'b3' });
    expect(screen.getByText('waiting-b3')).toBeTruthy();
    expect(screen.queryByTestId('booking-panel')).toBeNull();
    await act(async () => {
      mockSettled?.({ id: 'b3', status: 'confirmed' });
    });
    expect(screen.getByText('Booking confirmed')).toBeTruthy();
    expect(screen.queryByText('waiting-b3')).toBeNull();
  });

  it('moves to the waiting view for a pending result', async () => {
    setFlow({
      confirm: jest.fn(async () => ({ kind: 'waiting', bookingId: 'b4', returnPath: '/x' })),
    });
    await open();
    await fireEvent.press(screen.getByText('Confirm booking'));
    expect(screen.getByText('waiting-b4')).toBeTruthy();
  });

  it('closes and routes to the waitlist page for a waitlisted result', async () => {
    setFlow({ confirm: jest.fn(async () => ({ kind: 'waitlisted', entry: { id: 'w1' } })) });
    const onClose = await open();
    await fireEvent.press(screen.getByText('Confirm booking'));
    expect(onClose).toHaveBeenCalledWith({ booked: false });
    expect(mockPush).toHaveBeenCalledWith('/waitlist');
  });

  it('closes on Android back', async () => {
    Platform.OS = 'android';
    const handlers: Array<() => boolean> = [];
    const add = jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_e, cb) => {
      handlers.push(cb);
      return { remove: jest.fn() };
    });
    const second = await open();
    act(() => {
      handlers[0]();
    });
    add.mockRestore();
    expect(second).toHaveBeenCalledWith({ booked: false });
  });
});
