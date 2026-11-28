/**
 * Booking wording (FR-020, FR-021). A pending reservation is never shown as confirmed, and the
 * cancellation dialog states the outcome *before* the student confirms, using the same 24-hour
 * rule the server applies (feature 001): refund to the original payment method or the pass
 * session restored when more than 24 hours remain, no refund within 24 hours.
 */
import type { Booking } from '@iris/api-client';

export const REFUND_CUTOFF_MS = 24 * 60 * 60 * 1000;

/** i18n key under `bookings.status`. */
export function bookingStatusKey(booking: Pick<Booking, 'status'>): string {
  return `bookings.status.${booking.status}`;
}

export type PredictedOutcome = 'release' | 'free' | 'refund' | 'pass' | 'late';

export function predictCancellationOutcome({
  booking,
  startsAt,
  priceMinor,
  now,
}: {
  booking: Pick<Booking, 'status' | 'paymentStatus'>;
  startsAt: string;
  priceMinor: number;
  now: number;
}): PredictedOutcome {
  if (booking.status === 'pending_payment') return 'release';
  if (priceMinor === 0 && booking.paymentStatus === null) return 'free';
  if (Date.parse(startsAt) - now < REFUND_CUTOFF_MS) return 'late';
  // Paid online when a payment exists; otherwise a pass session settled the booking.
  return booking.paymentStatus ? 'refund' : 'pass';
}

const OUTCOMES = new Set([
  'refund_requested',
  'pass_session_restore_requested',
  'no_refund_within_24_hours',
  'no_charge',
  'reservation_released',
]);

/** i18n key for a recorded outcome, or null for unknown values (never shown raw). */
export function recordedOutcomeKey(outcome: string | null): string | null {
  return outcome && OUTCOMES.has(outcome) ? `outcome.${outcome}` : null;
}

/** A booking can be cancelled while it is pending or confirmed and its class has not started. */
export function isCancellable(
  booking: Pick<Booking, 'status'>,
  item: { startsAt: string } | null,
): boolean {
  return (
    (booking.status === 'pending_payment' || booking.status === 'confirmed') &&
    item !== null &&
    Date.parse(item.startsAt) > Date.now()
  );
}
