/**
 * The one situational action on a class (FR-014, ui-contract § Primary action label), derived
 * by a single pure function so every screen agrees and every combination is unit-tested.
 */
export type ClassStatusForAction = 'scheduled' | 'cancelled' | 'started';
export type AvailabilityForAction = 'available' | 'almost_full' | 'full';
export type BookingForAction = 'none' | 'pending' | 'confirmed';
export type WaitlistForAction = 'none' | 'waiting' | 'offered';

export type PrimaryAction =
  | 'book'
  | 'join_waitlist'
  | 'sign_in'
  | 'booked'
  | 'not_available'
  | 'teaching';

export interface PrimaryActionInput {
  classStatus: ClassStatusForAction;
  availability: AvailabilityForAction;
  signedIn: boolean;
  booking: BookingForAction;
  waitlistEntry: WaitlistForAction;
  /** The signed-in person teaches this class (T106): no booking action, a muted note instead. */
  teaches?: boolean;
}

export function primaryActionFor({
  classStatus,
  availability,
  signedIn,
  booking,
  waitlistEntry,
  teaches = false,
}: PrimaryActionInput): PrimaryAction {
  // An existing booking is always shown, even once the class has started.
  if (signedIn && booking !== 'none' && classStatus !== 'cancelled') return 'booked';
  if (classStatus !== 'scheduled') return 'not_available';
  if (!signedIn) return 'sign_in';
  if (teaches) return 'teaching';
  // An offered waitlist place is claimed by booking it; a waiting entry has nothing to do.
  if (waitlistEntry === 'offered') return 'book';
  if (waitlistEntry === 'waiting') return 'not_available';
  return availability === 'full' ? 'join_waitlist' : 'book';
}
