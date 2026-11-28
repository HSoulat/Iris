/**
 * Cancel button and confirmation dialog for one booking (FR-019, 007 FR-021). The dialog states
 * the predicted outcome before the student confirms; confirming runs the cancel command and
 * then calls `onCancelled`. Shared by the booking detail screen and the "My pass" panel.
 */
import { useCallback, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import type { StudentClient } from '@iris/api-client';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '../../ui/alert-dialog';
import { Button, type ButtonProps } from '../../ui/button';
import { Text } from '../../ui/text';
import type { predictCancellationOutcome } from './labels';
import { useStudentCommand } from './use-bookings';

export type CancelBookingDialogProps = {
  bookingId: string;
  /** Outcome shown in the dialog, from `predictCancellationOutcome`. */
  predicted: ReturnType<typeof predictCancellationOutcome>;
  /** Called after the cancellation succeeded (reload the caller's data here). */
  onCancelled: () => void;
  /** Reports whether the last cancel attempt failed, so the caller can show its alert. */
  onErrorChange?: (failed: boolean) => void;
  /** Accessible name of the trigger, when the visible label is not specific enough (lists). */
  triggerLabel?: string;
  triggerSize?: ButtonProps['size'];
};

export function CancelBookingDialog({
  bookingId,
  predicted,
  onCancelled,
  onErrorChange,
  triggerLabel,
  triggerSize,
}: CancelBookingDialogProps) {
  const { t } = useTranslation();
  const cancel = useStudentCommand(
    useCallback(
      (client: StudentClient, key: string) => client.cancelBooking(bookingId, key),
      [bookingId],
    ),
  );
  const failed = Boolean(cancel.error);
  useEffect(() => {
    onErrorChange?.(failed);
  }, [failed, onErrorChange]);

  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          variant="destructive"
          size={triggerSize}
          disabled={cancel.pending}
          accessibilityLabel={triggerLabel}
        >
          <Text>{t('bookings.cancel')}</Text>
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('bookings.cancelTitle')}</AlertDialogTitle>
          <AlertDialogDescription>{t(`outcome.${predicted}`)}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>
            <Text>{t('bookings.keep')}</Text>
          </AlertDialogCancel>
          <AlertDialogAction
            onPress={async () => {
              if (await cancel.execute()) onCancelled();
            }}
          >
            <Text>{t('bookings.confirmCancel')}</Text>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
