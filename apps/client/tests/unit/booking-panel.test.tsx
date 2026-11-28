import { beforeAll, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen } from '@testing-library/react-native';

// Feature 010 (US3, FR-030..FR-037): the booking panel and the confirmation view.
const mockOpenURL = jest.fn<(url: string) => Promise<void>>();
jest.mock('expo-linking', () => ({
  openURL: (url: string) => mockOpenURL(url),
  createURL: (p: string) => p,
}));
jest.mock('expo-router', () => ({
  Link: ({ children }: { children: unknown }) => children,
}));
jest.mock('../../src/preferences/language', () => ({ useLanguage: () => 'en' }));
jest.mock('../../src/features/public-catalog/studio-context', () => ({
  usePublicStudio: () => ({ timeZone: 'Europe/Paris', currency: 'EUR' }),
}));
jest.mock('../../src/features/bookings/api', () => ({
  studentClient: () => ({
    getCalendarEntryUrl: (id: string, lang: string) =>
      `https://x.test/api/v1/bookings/${id}/calendar.ics?lang=${lang}`,
  }),
}));

import { BookingConfirmation } from '../../src/features/booking-flow/booking-confirmation';
import { BookingPanel } from '../../src/features/booking-flow/booking-panel';
import type { useBookingFlow } from '../../src/features/booking-flow/use-booking-flow';
import { initI18n } from '../../src/i18n';

type Flow = ReturnType<typeof useBookingFlow>;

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

function makeFlow(over: Record<string, unknown> = {}): Flow {
  return {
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
    errorCode: null,
    teaches: false,
    canConfirm: true,
    confirm: jest.fn(async () => ({ kind: 'error', message: 'x' })),
    ...over,
  } as unknown as Flow;
}

beforeAll(async () => {
  await initI18n('en');
});

describe('BookingPanel', () => {
  it('shows a pass picker with the expiring-first pass selected when several are eligible', async () => {
    const p2 = { id: 'p2', remainingSessions: 9, expiresAt: '2027-03-01T00:00:00Z' };
    const setPassId = jest.fn();
    const flow = makeFlow({ passes: [P1, p2], selectedPass: P1, passId: 'p1', setPassId });
    await render(<BookingPanel flow={flow} onResult={jest.fn()} />);
    expect(screen.getByTestId('book-pass-p1')).toBeTruthy();
    expect(screen.getByTestId('book-pass-p2')).toBeTruthy();
    expect(screen.getByText('4 sessions left, expires 1 December 2026')).toBeTruthy();
    expect(screen.getByText('9 sessions left, expires 1 March 2027')).toBeTruthy();
    expect(screen.getAllByRole('radio')).toHaveLength(5);
    await fireEvent.press(screen.getByRole('radio', { name: /9 sessions left/ }));
    expect(setPassId).toHaveBeenCalledWith('p2');
  });

  it('shows no pass picker with a single eligible pass', async () => {
    await render(<BookingPanel flow={makeFlow()} onResult={jest.fn()} />);
    expect(screen.queryByTestId('book-pass-picker')).toBeNull();
  });

  it('shows the summary, the Pay with radio group and the policy note', async () => {
    await render(<BookingPanel flow={makeFlow()} onResult={jest.fn()} />);
    expect(screen.getByText('Hatha')).toBeTruthy();
    expect(screen.getByText(/Awa/)).toBeTruthy();
    expect(screen.getByText('Studio A')).toBeTruthy();
    expect(screen.getByText('Pay with')).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Online payment' })).toBeTruthy();
    expect(screen.getAllByRole('radio')).toHaveLength(3);
    expect(screen.getByText(/Free cancellation up to 24 hours/)).toBeTruthy();
  });

  it('hides the class title when the host already names it (showTitle=false)', async () => {
    await render(<BookingPanel flow={makeFlow()} onResult={jest.fn()} showTitle={false} />);
    expect(screen.queryByText('Hatha')).toBeNull();
    expect(screen.getByText('Studio A')).toBeTruthy();
  });

  it('hands the confirm result to onResult', async () => {
    const result = { kind: 'waitlisted', entry: { id: 'w1' } };
    const flow = makeFlow({ confirm: jest.fn(async () => result) });
    const onResult = jest.fn();
    await render(<BookingPanel flow={flow} onResult={onResult} />);
    await fireEvent.press(screen.getByText('Confirm booking'));
    expect(onResult).toHaveBeenCalledWith(result);
  });

  it('maps the own-class refusal to a translated message', async () => {
    const flow = makeFlow({ error: 'You teach this class', errorCode: 'booking.own_class' });
    await render(<BookingPanel flow={flow} onResult={jest.fn()} />);
    expect(screen.getByTestId('booking-panel-error')).toHaveTextContent(
      'You teach this class, so you cannot book it.',
    );
  });

  it('shows "You teach this class" instead of the form for the teacher', async () => {
    await render(<BookingPanel flow={makeFlow({ teaches: true })} onResult={jest.fn()} />);
    expect(screen.getByTestId('booking-panel-teaching')).toBeTruthy();
    expect(screen.queryByText('Confirm booking')).toBeNull();
  });

  it('keeps an error inside the panel and does not report it', async () => {
    const flow = makeFlow({
      confirm: jest.fn(async () => ({ kind: 'error', message: 'x' })),
      error: 'Payment refused',
    });
    const onResult = jest.fn();
    await render(<BookingPanel flow={flow} onResult={onResult} />);
    expect(screen.getByRole('alert')).toBeTruthy();
    await fireEvent.press(screen.getByText('Confirm booking'));
    expect(onResult).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toBeTruthy();
  });

  it('offers the waitlist with its note for a full class', async () => {
    await render(<BookingPanel flow={makeFlow({ full: true })} onResult={jest.fn()} />);
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.getByText('Join waitlist')).toBeTruthy();
  });

  it('blocks confirmation when canConfirm is false', async () => {
    const onResult = jest.fn();
    await render(
      <BookingPanel
        flow={makeFlow({ choice: 'voucher', canConfirm: false })}
        onResult={onResult}
      />,
    );
    await fireEvent.press(screen.getByText('Confirm booking'));
    expect(onResult).not.toHaveBeenCalled();
  });

  it('shows Already booked with a link instead of the form', async () => {
    const flow = makeFlow({ alreadyBooked: { id: 'b9' } });
    await render(<BookingPanel flow={flow} onResult={jest.fn()} />);
    expect(screen.getByText('You have already booked this class.')).toBeTruthy();
    expect(screen.getByText('View booking')).toBeTruthy();
    expect(screen.queryByText('Confirm booking')).toBeNull();
  });
});

describe('BookingPanel problems (T035)', () => {
  it('shows the translated generic message, not the server text, for a refused payment', async () => {
    const flow = makeFlow({ error: 'Payment provider refused the card' });
    await render(<BookingPanel flow={flow} onResult={jest.fn()} />);
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(
      screen.getByText('The booking did not go through. Please try again in a moment.'),
    ).toBeTruthy();
    expect(screen.queryByText('Payment provider refused the card')).toBeNull();
  });

  it('shows the translated voucher rejection inside the panel', async () => {
    const flow = makeFlow({
      choice: 'voucher',
      voucher: 'NOPE',
      quote: { accepted: false },
      canConfirm: false,
    });
    await render(<BookingPanel flow={flow} onResult={jest.fn()} />);
    expect(screen.getByText('This voucher cannot be used for this class.')).toBeTruthy();
  });

  it('shows the translated voucher check failure inside the panel', async () => {
    const flow = makeFlow({
      choice: 'voucher',
      problem: 'The voucher could not be checked. Please try again.',
    });
    await render(<BookingPanel flow={flow} onResult={jest.fn()} />);
    expect(screen.getByText('The voucher could not be checked. Please try again.')).toBeTruthy();
  });

  it('shows the waitlist note, not the cancellation policy, for a full class', async () => {
    await render(<BookingPanel flow={makeFlow({ full: true })} onResult={jest.fn()} />);
    expect(screen.queryByText(/Free cancellation up to 24 hours/)).toBeNull();
    expect(screen.getByText('Join waitlist')).toBeTruthy();
  });
});

describe('BookingConfirmation', () => {
  const booking = { id: 'b1', status: 'confirmed' };

  it('shows class, teacher, date, location, payment and credits left', async () => {
    await render(
      <BookingConfirmation
        item={item as never}
        booking={booking as never}
        payment="pass"
        creditsLeft={3}
        onDone={jest.fn()}
      />,
    );
    expect(screen.getByText('Booking confirmed')).toBeTruthy();
    expect(screen.getByText('Hatha')).toBeTruthy();
    expect(screen.getByText(/Awa/)).toBeTruthy();
    expect(screen.getByText(/Tue.*Nov|Nov/)).toBeTruthy();
    expect(screen.getByText('Studio A')).toBeTruthy();
    expect(screen.getByText('Paid with: Pass')).toBeTruthy();
    expect(screen.getByText('3 sessions left on your pass')).toBeTruthy();
  });

  it('omits credits when no pass was used', async () => {
    await render(
      <BookingConfirmation
        item={item as never}
        booking={booking as never}
        payment="online"
        creditsLeft={null}
        onDone={jest.fn()}
      />,
    );
    expect(screen.queryByText(/left on your pass/)).toBeNull();
  });

  it('exports the calendar, links to the booking and closes with Done', async () => {
    const onDone = jest.fn();
    await render(
      <BookingConfirmation
        item={item as never}
        booking={booking as never}
        payment="online"
        creditsLeft={null}
        onDone={onDone}
      />,
    );
    await fireEvent.press(screen.getByText('Add to calendar'));
    expect(mockOpenURL).toHaveBeenCalledWith(
      'https://x.test/api/v1/bookings/b1/calendar.ics?lang=en',
    );
    expect(screen.getByText('View booking')).toBeTruthy();
    await fireEvent.press(screen.getByText('Done'));
    expect(onDone).toHaveBeenCalled();
  });
});
