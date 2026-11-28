import { ApiError } from '@iris/api-client';

import { REFUND_CUTOFF_MS } from '../bookings/labels';
import { currencyFractionDigits, parseSignedAmount } from '../finance/logic';

/** Whether the feature 001 refund rule (more than 24 hours before class) still applies. */
export function normalRuleRefunds(startsAt: string, now: number): boolean {
  return Date.parse(startsAt) - now >= REFUND_CUTOFF_MS;
}

/** "12,50" -> 1250. Null when empty, not a positive amount, or finer than the currency. */
export function parsePositiveAmount(text: string, currency: string): number | null {
  const minor = parseSignedAmount(text, currencyFractionDigits(currency));
  return minor !== null && minor > 0 ? minor : null;
}

export type ActionFailure = { key: string; remainingMinor?: number };

/** Maps a refused support action to a translation key (never the server's message). */
export function failureOf(error: unknown): ActionFailure {
  if (error instanceof ApiError) {
    if (error.status === 403) return { key: 'admin.bookings.error.forbidden' };
    if (error.status === 404) return { key: 'admin.bookings.error.notFound' };
    if (error.status === 503) return { key: 'admin.bookings.error.unavailable' };
    if (error.status === 409 || error.status === 422) {
      return error.remainingMinor !== undefined
        ? { key: 'admin.bookings.error.exceeds', remainingMinor: error.remainingMinor }
        : { key: 'admin.bookings.error.conflict' };
    }
  }
  return { key: 'admin.bookings.error.generic' };
}
