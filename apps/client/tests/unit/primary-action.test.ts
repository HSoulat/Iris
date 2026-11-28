import {
  primaryActionFor,
  type AvailabilityForAction,
  type BookingForAction,
  type ClassStatusForAction,
  type PrimaryAction,
  type WaitlistForAction,
} from '../../src/features/public-catalog/primary-action';

// FR-014: every combination maps to exactly one of the five labels. The expectation below is
// written as the spec's decision table, independently of the implementation's branch order.
const STATUSES: ClassStatusForAction[] = ['scheduled', 'cancelled', 'started'];
const AVAILABILITY: AvailabilityForAction[] = ['available', 'almost_full', 'full'];
const BOOKINGS: BookingForAction[] = ['none', 'pending', 'confirmed'];
const WAITLIST: WaitlistForAction[] = ['none', 'waiting', 'offered'];

function expected(
  status: ClassStatusForAction,
  availability: AvailabilityForAction,
  signedIn: boolean,
  booking: BookingForAction,
  waitlist: WaitlistForAction,
): PrimaryAction {
  if (status === 'cancelled') return 'not_available';
  if (signedIn && booking !== 'none') return 'booked';
  if (status === 'started') return 'not_available';
  if (!signedIn) return 'sign_in';
  if (waitlist === 'offered') return 'book';
  if (waitlist === 'waiting') return 'not_available';
  if (availability === 'full') return 'join_waitlist';
  return 'book';
}

const combinations = STATUSES.flatMap((status) =>
  AVAILABILITY.flatMap((availability) =>
    [true, false].flatMap((signedIn) =>
      BOOKINGS.flatMap((booking) =>
        WAITLIST.map((waitlist) => [status, availability, signedIn, booking, waitlist] as const),
      ),
    ),
  ),
);

describe('primaryActionFor', () => {
  it('covers all 162 combinations', () => {
    expect(combinations).toHaveLength(3 * 3 * 2 * 3 * 3);
  });

  it.each(combinations)(
    '%s / %s / signed in %s / booking %s / waitlist %s',
    (status, availability, signedIn, booking, waitlist) => {
      expect(
        primaryActionFor({
          classStatus: status,
          availability,
          signedIn,
          booking,
          waitlistEntry: waitlist,
        }),
      ).toBe(expected(status, availability, signedIn, booking, waitlist));
    },
  );

  it('names the spec examples', () => {
    const base = {
      classStatus: 'scheduled',
      signedIn: true,
      booking: 'none',
      waitlistEntry: 'none',
    } as const;
    expect(primaryActionFor({ ...base, availability: 'available' })).toBe('book');
    expect(primaryActionFor({ ...base, availability: 'almost_full' })).toBe('book');
    expect(primaryActionFor({ ...base, availability: 'full' })).toBe('join_waitlist');
    expect(primaryActionFor({ ...base, availability: 'full', signedIn: false })).toBe('sign_in');
    expect(primaryActionFor({ ...base, availability: 'full', booking: 'confirmed' })).toBe(
      'booked',
    );
    expect(primaryActionFor({ ...base, availability: 'available', classStatus: 'cancelled' })).toBe(
      'not_available',
    );
  });
});

describe('primaryActionFor, own class (T106)', () => {
  const base = {
    classStatus: 'scheduled',
    availability: 'available',
    signedIn: true,
    booking: 'none',
    waitlistEntry: 'none',
  } as const;
  it('is "teaching" for the teacher of a scheduled class, full or not', () => {
    expect(primaryActionFor({ ...base, teaches: true })).toBe('teaching');
    expect(primaryActionFor({ ...base, availability: 'full', teaches: true })).toBe('teaching');
  });
  it('leaves a cancelled class and other people unchanged', () => {
    expect(primaryActionFor({ ...base, classStatus: 'cancelled', teaches: true })).toBe(
      'not_available',
    );
    expect(primaryActionFor({ ...base, teaches: false })).toBe('book');
  });
});
