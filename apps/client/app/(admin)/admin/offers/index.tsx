import { Link, useLocalSearchParams, type Href } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { AdminAlert, AdminPage } from '../../../../src/features/admin/page';
import { useSession } from '../../../../src/features/auth/current-user';
import { LoadingSkeleton } from '../../../../src/ui/states';
import { cn } from '../../../../src/ui/utils';
import { PassOffersTab } from '../../../../src/features/offers/pass-offers-tab';
import { ProfessorOffers } from '../../../../src/features/offers/professor-offers';
import { VouchersTab } from '../../../../src/features/offers/vouchers-tab';

const TABS = [
  { key: 'pass', href: '/admin/offers' },
  { key: 'vouchers', href: '/admin/offers?tab=vouchers' },
] as const;

/**
 * Pass offers and vouchers as two tabs (feature 007, US5; FR-020): `?tab=vouchers` opens the
 * vouchers. The owner manages both; a professor gets the read-only view (FR-025, FR-041) and
 * the server refuses them every management request anyway.
 */
export default function OffersScreen() {
  const { t } = useTranslation();
  const session = useSession();
  const { tab } = useLocalSearchParams<{ tab?: string }>();
  const [error, setError] = useState<string | null>(null);
  const isOwner = session.status === 'signed-in' && session.user.roles.includes('owner');
  const active = tab === 'vouchers' ? 'vouchers' : 'pass';

  return (
    <AdminPage title={t('admin.offers.title')}>
      <AdminAlert message={error} />
      {session.status !== 'signed-in' ? (
        <LoadingSkeleton count={2} shape="card" />
      ) : isOwner ? (
        <>
          <View
            role="tablist"
            aria-label={t('admin.offersTabs.label')}
            className="border-divider flex-row gap-2 border-b"
          >
            {TABS.map((item) => (
              <Link
                key={item.key}
                href={item.href as Href}
                role="tab"
                testID={`offers-tab-${item.key}`}
                accessibilityState={{ selected: active === item.key }}
                aria-selected={active === item.key}
                className={cn(
                  'min-h-11 border-b-2 px-3 py-3 text-sm',
                  active === item.key
                    ? 'border-primary text-ink font-sans-semibold'
                    : 'text-muted border-transparent',
                )}
              >
                {t(`admin.offersTabs.${item.key}`)}
              </Link>
            ))}
          </View>
          {active === 'vouchers' ? (
            <VouchersTab onError={setError} />
          ) : (
            <PassOffersTab onError={setError} />
          )}
        </>
      ) : (
        <ProfessorOffers />
      )}
    </AdminPage>
  );
}
