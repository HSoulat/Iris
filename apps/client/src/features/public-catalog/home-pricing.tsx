/**
 * The home page's pricing section (feature 010 FR-049): up to three published pass offers with
 * the best value among them, and a link to the pricing page. It renders nothing, heading
 * included, while loading, on a failed load, and without a published offer, so one failing
 * service never blanks the page and an empty section never shows (FR-004).
 */
import { Link, router } from 'expo-router';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import type { PassOffer } from '@iris/api-client';

import { useSession } from '../auth/current-user';
import { Band, type BandTone } from '../../ui/band';
import { LinkPressable } from '../../ui/link-pressable';
import { Text } from '../../ui/text';
import { cn } from '../../ui/utils';
import { bestValueOfferId, PassOfferCard } from './pass-offer-card';
import { useCatalogResource } from './use-catalog-resource';

const HOME_OFFERS = 3;

const NO_OFFERS = { items: [] as PassOffer[] };

export type HomePricingData = {
  shown: PassOffer[];
  bestId: string | null;
  /** The offers request, so the home can group failures into one banner (T150). */
  state: ReturnType<typeof useCatalogResource<{ items: PassOffer[] }>>;
};

/**
 * Loads the offers the section shows. The home page calls it so it knows whether the section is
 * visible before assigning band tones; an empty `shown` means the section hides itself. With `enabled` false (section hidden by the
 * owner) nothing is fetched.
 */
export function useHomePricing(enabled = true): HomePricingData {
  const state = useCatalogResource(
    (client, signal) => (enabled ? client.listPassOffers(signal) : Promise.resolve(NO_OFFERS)),
    [enabled],
  );
  const offers = useMemo(
    () =>
      state.status === 'success' ? state.data.items.filter((o) => o.status === 'published') : [],
    [state],
  );
  const bestId = bestValueOfferId(offers) ?? null;
  const shown = useMemo(() => {
    const best = offers.find((o) => o.id === bestId);
    const others = offers.filter((o) => o.id !== bestId);
    return (best ? [best, ...others] : others).slice(0, HOME_OFFERS);
  }, [offers, bestId]);
  return { shown, bestId, state };
}

export function HomePricing({ tone, pricing }: { tone: BandTone; pricing: HomePricingData }) {
  const { t } = useTranslation();
  const session = useSession();
  const { shown, bestId } = pricing;
  if (shown.length === 0) return null;

  const onBuy = (offerId: string) => {
    if (session.status === 'signed-in') {
      router.push({ pathname: '/pricing', params: { offer: offerId } });
    } else {
      router.push({ pathname: '/sign-in', params: { returnTo: `/pricing?offer=${offerId}` } });
    }
  };
  return (
    <Band tone={tone} testID="home-pricing">
      <View className="gap-6">
        <View className="flex-row flex-wrap items-end justify-between gap-2">
          <Text variant="h2" className="font-display border-b-0 pb-0 text-3xl md:text-4xl">
            {t('nav.pricing')}
          </Text>
          <Link href="/pricing" asChild>
            <LinkPressable
              testID="home-pricing-more"
              accessibilityRole="link"
              accessibilityLabel={t('pricing.seeAll')}
              className="min-h-11 justify-center"
            >
              <Text className="text-primary font-sans-semibold">{t('pricing.seeAll')} →</Text>
            </LinkPressable>
          </Link>
        </View>
        <View className="gap-3 md:flex-row md:flex-wrap">
          {shown.map((offer) => (
            <View
              key={offer.id}
              testID={`home-pricing-card-${offer.id}`}
              className={cn(
                'md:min-w-64',
                // A lone card keeps the width of one grid column, left-aligned (T168).
                shown.length === 1 ? 'md:max-w-sm md:flex-1' : 'md:flex-1',
              )}
            >
              <PassOfferCard offer={offer} bestValue={offer.id === bestId} onBuy={onBuy} />
            </View>
          ))}
        </View>
      </View>
    </Band>
  );
}
