/**
 * Booking pop-up (FR-030 to FR-036; research R4): the booking panel in a `Dialog` that is a
 * bottom sheet on phones, named by the class title. It moves from the panel to the waiting view
 * (after online payment, or when the server has not settled yet) and then to the confirmation.
 * It closes through `onClose` (Cancel, Escape, Android back, a press outside, Done); `booked`
 * tells the host whether a booking was made, so it can refresh the schedule (FR-033).
 *
 * A waitlisted result closes the pop-up and opens the waitlist page, as the booking page does.
 * Errors stay inside the panel (FR-035). Pass `bookingId` to open straight on the waiting view,
 * which is where a payment return lands.
 */
import type { Booking } from '@iris/api-client';
import * as Linking from 'expo-linking';
import { router } from 'expo-router';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useLocalized } from '../../i18n/localized-text';
import { Button } from '../../ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../../ui/dialog';
import { ErrorState, LoadingSkeleton } from '../../ui/states';
import { Text } from '../../ui/text';
import { BookingConfirmation, type PaymentUsed } from './booking-confirmation';
import { BookingPanel } from './booking-panel';
import { PaymentWaiting } from './payment-waiting';
import { useBookingFlow, type BookingFlowResult } from './use-booking-flow';

export interface BookingDialogProps {
  classId: string;
  /** A booking whose payment is being settled: opens on the waiting view. */
  bookingId?: string;
  /** Where the payment provider sends the student back to (the schedule with this pop-up). */
  returnPath: (bookingId: string) => string;
  onClose: (outcome: { booked: boolean }) => void;
}

type Done = { booking: Booking; payment: PaymentUsed; creditsLeft: number | null };

export function BookingDialog({ classId, bookingId, returnPath, onClose }: BookingDialogProps) {
  const { t } = useTranslation();
  const flow = useBookingFlow(classId, { returnPath });
  const [waitingFor, setWaitingFor] = useState<string | null>(bookingId ?? null);
  const [done, setDone] = useState<Done | null>(null);
  const booked = useRef(Boolean(bookingId));
  const title = useLocalized(flow.item ? flow.item.title : { fr: '', en: null });
  const close = () => onClose({ booked: booked.current });

  const onResult = async (result: BookingFlowResult) => {
    if (result.kind === 'waitlisted') {
      onClose({ booked: false });
      router.push('/waitlist');
    } else if (result.kind === 'confirmed') {
      booked.current = true;
      const usedPass = flow.choice === 'pass' && flow.price > 0 && flow.selectedPass !== null;
      setDone({
        booking: result.booking,
        payment: flow.price <= 0 ? 'free' : flow.choice,
        creditsLeft:
          usedPass && flow.selectedPass
            ? Math.max(flow.selectedPass.remainingSessions - 1, 0)
            : null,
      });
    } else if (result.kind === 'redirect') {
      booked.current = true;
      await Linking.openURL(result.url);
    } else if (result.kind === 'waiting') {
      booked.current = true;
      setWaitingFor(result.bookingId);
    }
  };

  // After a payment return the choice is gone; a free class shows as free, else online.
  const onSettled = (booking: Booking) => {
    booked.current = true;
    setWaitingFor(null);
    setDone({ booking, payment: flow.price <= 0 ? 'free' : 'online', creditsLeft: null });
  };

  let body;
  if (flow.state.status === 'loading') body = <LoadingSkeleton count={1} shape="card" />;
  else if (flow.state.status === 'error')
    body = <ErrorState error={flow.state.error} onRetry={flow.reload} />;
  else if (done && flow.item)
    body = (
      <BookingConfirmation
        item={flow.item}
        booking={done.booking}
        payment={done.payment}
        creditsLeft={done.creditsLeft}
        onDone={close}
      />
    );
  else if (waitingFor)
    body = <PaymentWaiting bookingId={waitingFor} classId={classId} onSettled={onSettled} />;
  else body = <BookingPanel flow={flow} onResult={onResult} showTitle={false} />;

  const choosing = !done && !waitingFor;

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent sheetOnPhone testID="booking-dialog" role="dialog" aria-modal>
        <DialogHeader>
          <DialogTitle
            role="heading"
            aria-level={2}
            {...(title.text ? ({ lang: title.lang } as object) : {})}
          >
            {title.text || t('book.title')}
          </DialogTitle>
        </DialogHeader>
        {body}
        {choosing ? (
          <DialogFooter>
            <Button variant="outline" onPress={close}>
              <Text>{t('booking.dialog.cancel')}</Text>
            </Button>
          </DialogFooter>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
