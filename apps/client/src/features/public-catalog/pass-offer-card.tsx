/**
 * Pass offer value helpers for the pricing page (FR-040): the per-practice price and the
 * best-value offer, and the offer card.
 */
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import type { PassOffer } from '@iris/api-client';

import { formatMoney } from '../../i18n/format';
import { useLanguage } from '../../preferences/language';
import { Button } from '../../ui/button';
import { Pill } from '../../ui/pill';
import { Text } from '../../ui/text';
import { cn } from '../../ui/utils';

type OfferValueInput = Pick<PassOffer, 'id' | 'priceMinor' | 'sessionCount'>;

/** Price per practice in minor units, or `undefined` for an offer with no sessions. */
export function perPracticeMinor(offer: Pick<PassOffer, 'priceMinor' | 'sessionCount'>) {
  if (offer.sessionCount <= 0) return undefined;
  return Math.round(offer.priceMinor / offer.sessionCount);
}

/**
 * The offer with the lowest per-practice price. Ties go to the higher session count, then the
 * lower id. `undefined` when fewer than 2 valid offers are compared.
 */
export function bestValueOfferId(offers: readonly OfferValueInput[]): string | undefined {
  const valid = offers.flatMap((offer) => {
    const perPractice = perPracticeMinor(offer);
    return perPractice === undefined ? [] : [{ offer, perPractice }];
  });
  if (valid.length < 2) return undefined;
  valid.sort(
    (a, b) =>
      a.perPractice - b.perPractice ||
      b.offer.sessionCount - a.offer.sessionCount ||
      (a.offer.id < b.offer.id ? -1 : a.offer.id > b.offer.id ? 1 : 0),
  );
  return valid[0]?.offer.id;
}

/**
 * One pass offer on the pricing page (FR-040, FR-041): name, price, practices, validity and the
 * per-practice price, all with tabular figures. The best-value tag is an ochre pill with text, not colour alone.
 */
export function PassOfferCard({
  offer,
  bestValue,
  onBuy,
  headingVariant = 'h3',
}: {
  offer: PassOffer;
  bestValue: boolean;
  onBuy: (offerId: string) => void;
  /** Heading level of the offer name: h3 under a section heading (home), h2 on the pricing page. */
  headingVariant?: 'h2' | 'h3';
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const perPractice = perPracticeMinor(offer);
  return (
    <View
      testID={`offer-card-${offer.id}`}
      className={cn(
        'gap-3 rounded-card border p-4 md:p-6',
        bestValue ? 'bg-card-highlight border-primary' : 'bg-card border-divider',
      )}
    >
      {bestValue ? (
        <Pill testID="offer-best-value" className="self-start">
          {t('pricing.bestValue')}
        </Pill>
      ) : null}
      <Text
        variant={headingVariant}
        className={headingVariant === 'h2' ? 'border-b-0 pb-0 text-xl' : undefined}
      >
        {offer.name}
      </Text>
      <Text numeric className="font-display text-2xl">
        {formatMoney(offer.priceMinor, offer.currency, language)}
      </Text>
      <View className="gap-1">
        <Text numeric>{t('pricing.practices', { count: offer.sessionCount })}</Text>
        <Text numeric className="text-muted">
          {t('pricing.validity', { days: offer.validityDays })}
        </Text>
        {perPractice !== undefined ? (
          <Text numeric className="text-muted">
            {t('pricing.perPractice', {
              price: formatMoney(perPractice, offer.currency, language),
            })}
          </Text>
        ) : null}
      </View>
      <Button
        testID={`offer-buy-${offer.id}`}
        size="touch"
        className="self-start"
        onPress={() => onBuy(offer.id)}
      >
        <Text>{t('pricing.buy')}</Text>
      </Button>
    </View>
  );
}
