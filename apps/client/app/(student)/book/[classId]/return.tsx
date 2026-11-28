import { useLocalSearchParams } from 'expo-router';

import { PaymentWaiting } from '../../../../src/features/booking-flow/payment-waiting';
import { PageHead } from '../../../../src/features/public-catalog/page-head';
import { usePublicPageLoading } from '../../../../src/features/public-catalog/page-loading';

/** Payment return page (FR-019): waits for the server's outcome, never assumes it. */
export default function PaymentReturnScreen() {
  usePublicPageLoading(false);
  const { classId, bookingId } = useLocalSearchParams<{ classId: string; bookingId: string }>();
  return (
    <>
      <PageHead />
      <PaymentWaiting classId={classId} bookingId={bookingId} />
    </>
  );
}
