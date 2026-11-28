/**
 * Pricing (feature 010 US8, FR-040 to FR-044): the published pass offers as cards, best value
 * first on phones, a "Buy this pass" action per card, a single-class price card beside them
 * (T153: "from" the lowest paid upcoming class price, "per class" when all paid classes cost the
 * same; with no paid class, the plain note instead) and the cancellation policy link. Signed out, buying goes through sign-in and comes back with the `offer`
 * parameter, which opens the purchase confirmation; nothing is charged before the student
 * confirms. The confirmation also offers "Have a voucher?", which closes it and opens the
 * voucher screen for that pass (FR-047). The page promises only terms Iris applies (FR-050).
 */
import { Link, router, useLocalSearchParams } from 'expo-router';
import { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import type { PassOffer, PublicCatalogClient } from '@iris/api-client';

import { useSession } from '../../src/features/auth/current-user';
import { usePassPurchase } from '../../src/features/commerce/use-pass-purchase';
import { PageHead } from '../../src/features/public-catalog/page-head';
import { bestValueOfferId, PassOfferCard } from '../../src/features/public-catalog/pass-offer-card';
import { usePublicPageLoading } from '../../src/features/public-catalog/page-loading';
import { usePublicStudio } from '../../src/features/public-catalog/studio-context';
import { useCatalogResource } from '../../src/features/public-catalog/use-catalog-resource';
import { formatMoney } from '../../src/i18n/format';
import { useLanguage } from '../../src/preferences/language';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../../src/ui/alert-dialog';
import { Band } from '../../src/ui/band';
import { Button } from '../../src/ui/button';
import { LinkPressable } from '../../src/ui/link-pressable';
import { PageHeader, useIsWide } from '../../src/ui/page-header';
import { EmptyState, ErrorState, LoadingSkeleton } from '../../src/ui/states';
import { Text } from '../../src/ui/text';

const LINK_CLASS = 'text-primary font-sans-semibold min-h-11 justify-center self-start';

/** Lowest paid price and whether every paid class has it; free classes are not counted. */
function singleClassPrice(items: readonly { priceMinor?: number }[]) {
  const paid = items.flatMap((c) => (c.priceMinor && c.priceMinor > 0 ? [c.priceMinor] : []));
  if (paid.length === 0) return undefined;
  const lowest = Math.min(...paid);
  return { lowest, uniform: paid.every((p) => p === lowest) };
}

export default function PricingScreen() {
  const { t } = useTranslation();
  const language = useLanguage();
  const wide = useIsWide();
  const session = useSession();
  const { offer: offerParam } = useLocalSearchParams<{ offer?: string }>();
  const state = useCatalogResource((client, signal) => client.listPassOffers(signal), []);
  const { currency } = usePublicStudio();
  const loadClasses = useCallback(
    (client: PublicCatalogClient, signal: AbortSignal) => client.getClasses({}, signal),
    [],
  );
  const classes = useCatalogResource(loadClasses, []);
  // Both lists settle before anything below the page header renders (T177): the cards, the
  // single-class card and the links under them all depend on both, and each late arrival moved
  // the content below it (CLS 0.11 on phones).
  const loading = state.status === 'loading' || classes.status === 'loading';
  usePublicPageLoading(loading);
  const single = classes.status === 'success' ? singleClassPrice(classes.data.items) : undefined;
  const { buy, failed } = usePassPurchase('/pricing');

  const offers = useMemo(
    () =>
      state.status === 'success' ? state.data.items.filter((o) => o.status === 'published') : [],
    [state],
  );
  const bestId = bestValueOfferId(offers);
  // Phones show the best value first (FR-042); wider screens keep the service's order.
  const shown = useMemo(
    () =>
      wide || !bestId
        ? offers
        : [...offers].sort((a, b) => +(b.id === bestId) - +(a.id === bestId)),
    [offers, bestId, wide],
  );
  const pending: PassOffer | undefined =
    session.status === 'signed-in' ? offers.find((o) => o.id === offerParam) : undefined;

  const onBuy = (offerId: string) => {
    if (session.status === 'signed-in') {
      router.setParams({ offer: offerId });
    } else {
      router.push({ pathname: '/sign-in', params: { returnTo: `/pricing?offer=${offerId}` } });
    }
  };
  const closeDialog = () => router.setParams({ offer: '' });

  return (
    <>
      <PageHead title={t('pricing.title')} description={t('pricing.intro')} />
      <Band tone="header" className="pt-8 pb-6 md:pt-8 md:pb-6" innerClassName="max-w-5xl">
        <PageHeader variant="public" title={t('pricing.title')} description={t('pricing.intro')} />
      </Band>
      <Band tone="surface" className="py-6 md:py-8" innerClassName="max-w-5xl gap-6">
        {loading ? (
          <LoadingSkeleton count={3} shape="row" />
        ) : state.status === 'error' ? (
          <ErrorState error={state.error} onRetry={state.reload} />
        ) : offers.length === 0 && !single ? (
          <EmptyState titleVariant="h2" title={t('pricing.empty')} />
        ) : (
          <View className="gap-4 md:flex-row md:flex-wrap">
            {shown.map((offer) => (
              <View key={offer.id} className="md:min-w-64 md:flex-1">
                <PassOfferCard
                  headingVariant="h2"
                  offer={offer}
                  bestValue={offer.id === bestId}
                  onBuy={onBuy}
                />
              </View>
            ))}
            {single ? (
              <View className="md:min-w-64 md:flex-1">
                <View
                  testID="pricing-single-class"
                  className="bg-card border-divider gap-3 rounded-card border p-4 md:p-6"
                >
                  <Text variant="h2" className="border-b-0 pb-0 text-xl">
                    {t('pricing.singleClassTitle')}
                  </Text>
                  <Text numeric className="font-display text-2xl">
                    {t(single.uniform ? 'pricing.singleClassEach' : 'pricing.singleClassFrom', {
                      price: formatMoney(single.lowest, currency, language),
                    })}
                  </Text>
                  <Text className="text-muted">{t('pricing.singleClass')}</Text>
                  <Link href="/schedule" asChild>
                    <LinkPressable accessibilityRole="link" className={LINK_CLASS}>
                      <Text className="text-primary font-sans-semibold">
                        {t('pricing.seeSchedule')} →
                      </Text>
                    </LinkPressable>
                  </Link>
                </View>
              </View>
            ) : null}
          </View>
        )}
        {failed ? (
          <Text role="alert" className="text-danger">
            {t('passes.checkoutFailed')}
          </Text>
        ) : null}
      </Band>
      {loading ? null : (
        <Band tone="section" className="py-6 md:py-8" innerClassName="max-w-5xl">
          <View className="gap-1">
            {single ? null : (
              <>
                <Text testID="pricing-single-class" className="text-muted">
                  {t('pricing.singleClass')}
                </Text>
                <Link href="/schedule" asChild>
                  <LinkPressable accessibilityRole="link" className={LINK_CLASS}>
                    <Text className="text-primary font-sans-semibold">
                      {t('pricing.seeSchedule')} →
                    </Text>
                  </LinkPressable>
                </Link>
              </>
            )}
            <Link href="/legal/cancellation" asChild>
              <LinkPressable
                testID="pricing-cancellation"
                accessibilityRole="link"
                className={LINK_CLASS}
              >
                <Text className="text-primary font-sans-semibold">{t('pricing.cancellation')}</Text>
              </LinkPressable>
            </Link>
          </View>
        </Band>
      )}
      <AlertDialog
        open={Boolean(pending)}
        onOpenChange={(open) => (open ? undefined : closeDialog())}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pending
                ? t('pricing.buyTitle', {
                    name: pending.name,
                    price: formatMoney(pending.priceMinor, pending.currency, language),
                  })
                : ''}
            </AlertDialogTitle>
          </AlertDialogHeader>
          <Button
            testID="pricing-have-voucher"
            variant="ghost"
            className="min-h-11"
            onPress={() => {
              if (!pending) return;
              closeDialog();
              router.push({
                pathname: '/vouchers/apply',
                params: { purchaseType: 'session_pass', purchaseReference: pending.id },
              });
            }}
          >
            <Text>{t('passes.haveVoucher')}</Text>
          </Button>
          <AlertDialogFooter>
            <AlertDialogCancel>
              <Text>{t('pricing.keep')}</Text>
            </AlertDialogCancel>
            <AlertDialogAction
              onPress={() => {
                if (pending) void buy(pending.id);
              }}
            >
              <Text>{t('pricing.confirm')}</Text>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
