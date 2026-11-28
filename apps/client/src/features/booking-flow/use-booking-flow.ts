/**
 * Booking flow logic (FR-030, FR-031, FR-037; research R4), shared by the booking page and
 * the schedule pop-up: loader (class, active passes with sessions left, an existing booking),
 * payment choice, voucher check, and the confirm command with one idempotency key per intent.
 *
 * Eligible passes are sorted by expiry (earliest first, then id), whatever order the API uses.
 * The student may pick another one (`setPassId`); by default the pass expiring first is used so
 * its sessions are not lost. The pass id is part of the pass-application key, so a retry with
 * another pass is a new request (the server answers 422 when a key is reused with another pass).
 *
 * `confirm()` resolves to one of: `confirmed` (booking is confirmed, nothing to wait for),
 * `waitlisted`, `redirect` (online checkout at the payment provider), `error`, or `waiting`.
 * `waiting` is a departure from R4's four results: it covers a pass application or checkout
 * that the server has not settled yet, so callers never present it as confirmed (FR-019).
 */
import type { Booking, StudentClient, VoucherQuote, WaitlistEntry } from '@iris/api-client';
import { getCurrentSession } from '../auth/current-user';
import * as Linking from 'expo-linking';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { studentClient } from '../bookings/api';
import { useStudentCommand, useStudentResource } from '../bookings/use-bookings';
import { publicCatalogClient } from '../public-catalog/use-catalog-resource';

export type BookingChoice = 'online' | 'pass' | 'voucher';

export type BookingFlowResult =
  | { kind: 'confirmed'; booking: Booking }
  | { kind: 'waitlisted'; entry: WaitlistEntry }
  | { kind: 'redirect'; url: string; bookingId: string }
  | { kind: 'waiting'; bookingId: string; returnPath: string }
  | { kind: 'error'; message: string };

export interface BookingFlowOptions {
  /** Path the payment provider (or the waiting view) returns to; default is the booking page's. */
  returnPath?: (bookingId: string) => string;
}

export function defaultReturnPath(classId: string) {
  return (bookingId: string) => `/book/${classId}/return?bookingId=${bookingId}`;
}

export function useBookingFlow(classId: string, options: BookingFlowOptions = {}) {
  const { t } = useTranslation();
  const buildReturnPath = options.returnPath ?? defaultReturnPath(classId);
  const load = useCallback(
    async (client: StudentClient, signal: AbortSignal) => {
      const catalog = publicCatalogClient();
      if (!catalog) throw new Error('API origin missing');
      const [item, passes, existing] = await Promise.all([
        catalog.getClass(classId, signal),
        client.listPasses(signal),
        client.listBookings(signal).catch((error: unknown) => {
          console.warn('[iris] existing booking lookup failed', error);
          return null;
        }),
      ]);
      const alreadyBooked =
        existing?.items.find(
          (booking) =>
            booking.classId === classId &&
            (booking.status === 'pending_payment' || booking.status === 'confirmed'),
        ) ?? null;
      return {
        item,
        passes: passes.items
          .filter((pass) => pass.status === 'active' && pass.remainingSessions > 0)
          .sort(
            (a, b) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt) || a.id.localeCompare(b.id),
          ),
        alreadyBooked,
      };
    },
    [classId],
  );
  const { state, reload } = useStudentResource(load);
  const [picked, setPicked] = useState<BookingChoice | null>(null);
  const [pickedPassId, setPickedPassId] = useState<string | null>(null);
  const [voucher, setVoucherCode] = useState('');
  const [quote, setQuote] = useState<VoucherQuote | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const data = state.status === 'success' ? state.data : null;
  const price = data?.item.priceMinor ?? 0;
  const full = data ? data.item.availableCount <= 0 : false;
  const passes = data?.passes ?? [];
  // The picked pass, or the one expiring first when none is picked or it left the list.
  const selectedPass = passes.find((pass) => pass.id === pickedPassId) ?? passes[0] ?? null;
  // An eligible pass is preselected for a paid class; otherwise online payment.
  const choice: BookingChoice = picked ?? (passes.length > 0 && price > 0 ? 'pass' : 'online');

  const setVoucher = (value: string) => {
    setVoucherCode(value);
    setQuote(null);
  };

  const checkVoucher = async () => {
    setProblem(null);
    try {
      setQuote(
        await studentClient().validateVoucher({
          code: voucher.trim(),
          purchaseType: 'class_booking',
          purchaseReference: classId,
        }),
      );
    } catch (error) {
      console.warn('[iris] voucher check failed', error);
      setProblem(t('book.voucherUnavailable'));
    }
  };

  const command = useStudentCommand(
    useCallback(
      async (client: StudentClient, key: string): Promise<BookingFlowResult> => {
        const result = await client.requestBooking(classId, key);
        if (result.kind === 'waitlist') return { kind: 'waitlisted', entry: result.entry };
        const booking = result.booking;
        if (booking.status === 'confirmed') return { kind: 'confirmed', booking };
        const returnPath = buildReturnPath(booking.id);
        if (choice === 'pass' && selectedPass) {
          const applied = await client.applyPass(
            booking.id,
            selectedPass.id,
            `${key}-${selectedPass.id}-pass`,
          );
          if (applied.settled && applied.booking.status === 'confirmed') {
            return { kind: 'confirmed', booking: applied.booking };
          }
          return { kind: 'waiting', bookingId: booking.id, returnPath };
        }
        const checkout = await client.startCheckout(
          {
            purchaseType: 'class_booking',
            purchaseReference: booking.id,
            returnUrl: Linking.createURL(returnPath),
            ...(choice === 'voucher' && voucher.trim() ? { voucherCode: voucher.trim() } : {}),
          },
          `${key}-checkout`,
        );
        if (checkout.providerRedirectUrl) {
          return { kind: 'redirect', url: checkout.providerRedirectUrl, bookingId: booking.id };
        }
        if (checkout.status === 'confirmed') {
          // Free order (total 0): confirmed at once, no provider page.
          return { kind: 'confirmed', booking: { ...booking, status: 'confirmed' } };
        }
        return { kind: 'waiting', bookingId: booking.id, returnPath };
      },
      [classId, choice, selectedPass, voucher, state, buildReturnPath],
    ),
  );

  const confirm = async (): Promise<BookingFlowResult> =>
    (await command.execute()) ?? { kind: 'error', message: t('book.failed') };

  return {
    state,
    reload,
    item: data?.item ?? null,
    passes,
    passId: selectedPass?.id ?? null,
    selectedPass,
    setPassId: setPickedPassId,
    alreadyBooked: data?.alreadyBooked ?? null,
    full,
    price,
    choice,
    setChoice: setPicked,
    voucher,
    setVoucher,
    quote,
    checkVoucher,
    problem,
    pending: command.pending,
    error: command.error,
    errorCode: command.errorCode,
    /** The signed-in person teaches this class: they can't book it (T106). */
    teaches: data !== null && data.item.teacherId === getCurrentSession()?.id,
    /** Confirmation is blocked while a required voucher is not accepted (FR-030). */
    canConfirm:
      !command.pending && !(choice === 'voucher' && !quote?.accepted && !full && price > 0),
    confirm,
  };
}
