/**
 * Online purchase of a session pass (FR-016): starts a checkout for an offer and sends the
 * browser to the payment provider (a free order completes at once and opens /passes). `failed` drives the shared checkout-failed message.
 */
import * as Linking from 'expo-linking';
import { router } from 'expo-router';
import { useCallback, useState } from 'react';
import { newIdempotencyKey } from '@iris/api-client';

import { studentClient } from '../bookings/api';

export function usePassPurchase(returnPath = '/passes') {
  const [failed, setFailed] = useState(false);

  const buy = useCallback(
    async (offerId: string) => {
      setFailed(false);
      try {
        const checkout = await studentClient().startCheckout(
          {
            purchaseType: 'session_pass',
            purchaseReference: offerId,
            returnUrl: Linking.createURL(returnPath),
          },
          newIdempotencyKey(),
        );
        if (checkout.providerRedirectUrl) {
          await Linking.openURL(checkout.providerRedirectUrl);
        } else if (checkout.status === 'confirmed') {
          // A free order completes at once: no provider page, the pass is already issued.
          router.push({ pathname: '/passes', params: { paid: '1' } });
        }
      } catch (error) {
        console.warn('[iris] pass checkout failed', error);
        setFailed(true);
      }
    },
    [returnPath],
  );

  return { buy, failed };
}
