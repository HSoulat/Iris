import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import type { OfferStatus, TeacherClient } from '@iris/api-client';

import { useTeacherResource } from '../teacher/api';
import { ErrorState, LoadingSkeleton } from '../../ui/states';
import { Text } from '../../ui/text';
import { VouchersTab } from './vouchers-tab';

/**
 * The professor's read-only offers view (FR-025, FR-041): the vouchers with their full code,
 * plain-language discount, status, and uses, and each pass offer with its sales count. No
 * management control and no request to a management endpoint.
 */
export function ProfessorOffers() {
  const { t } = useTranslation();
  const load = useCallback(
    (client: TeacherClient, signal: AbortSignal): Promise<OfferStatus> =>
      client.getOfferStatus(signal),
    [],
  );
  const { state, reload } = useTeacherResource(load);
  return (
    <View className="gap-6">
      <Text className="text-muted">{t('admin.offers.readOnly')}</Text>
      <View className="gap-3">
        <Text variant="h3">{t('admin.offersTabs.vouchers')}</Text>
        <VouchersTab readOnly onError={() => undefined} />
      </View>
      <View className="gap-3">
        <Text variant="h3">{t('admin.offersTabs.passSales')}</Text>
        {state.status === 'loading' ? (
          <LoadingSkeleton count={2} shape="row" />
        ) : state.status === 'error' ? (
          <ErrorState error={state.error} onRetry={reload} messageKey="admin.offers.loadError" />
        ) : (
          <View className="gap-1" testID="offer-status">
            {state.data.passOffers.map((item) => (
              <Text key={item.offerId} variant="muted">
                {t('admin.offers.passLine', {
                  id: item.offerId.slice(0, 8),
                  status: t(`admin.list.status.${item.status}`, { defaultValue: item.status }),
                  count: item.redemptionCount ?? 0,
                })}
              </Text>
            ))}
          </View>
        )}
      </View>
    </View>
  );
}
