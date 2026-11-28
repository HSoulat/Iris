/**
 * Apply a voucher to a pass purchase or a class booking, then pay online with it. The quote
 * shows the original amount, the discount, and the total before any payment starts.
 */
import * as Linking from 'expo-linking';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import { newIdempotencyKey, type VoucherQuote } from '@iris/api-client';

import { studentClient } from '../../../src/features/bookings/api';
import { PageHead } from '../../../src/features/public-catalog/page-head';
import { formatMoney } from '../../../src/i18n/format';
import { useLanguage } from '../../../src/preferences/language';
import { Button } from '../../../src/ui/button';
import { Input } from '../../../src/ui/input';
import { Label } from '../../../src/ui/label';
import { PageHeader } from '../../../src/ui/page-header';
import { Text } from '../../../src/ui/text';
import { usePublicPageLoading } from '../../../src/features/public-catalog/page-loading';

export default function ApplyVoucherScreen() {
  usePublicPageLoading(false);
  const { t } = useTranslation();
  const language = useLanguage();
  const { purchaseType, purchaseReference } = useLocalSearchParams<{
    purchaseType: 'class_booking' | 'session_pass';
    purchaseReference: string;
  }>();
  const [code, setCode] = useState('');
  const [quote, setQuote] = useState<VoucherQuote | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [checkoutKey] = useState(newIdempotencyKey);

  const check = async () => {
    setProblem(null);
    try {
      setQuote(
        await studentClient().validateVoucher({
          code: code.trim(),
          purchaseType,
          purchaseReference,
        }),
      );
    } catch (error) {
      console.warn('[iris] voucher check failed', error);
      setProblem(t('book.voucherUnavailable'));
    }
  };

  const pay = async () => {
    setProblem(null);
    try {
      const checkout = await studentClient().startCheckout(
        {
          purchaseType,
          purchaseReference,
          voucherCode: code.trim(),
          returnUrl: Linking.createURL(purchaseType === 'session_pass' ? '/passes' : '/bookings'),
        },
        checkoutKey,
      );
      if (checkout.providerRedirectUrl) {
        await Linking.openURL(checkout.providerRedirectUrl);
      } else if (checkout.status === 'confirmed') {
        // Free order (total 0): complete without a provider page.
        if (purchaseType === 'session_pass') {
          router.replace({ pathname: '/passes', params: { paid: '1' } });
        } else {
          router.replace({
            pathname: '/bookings/[bookingId]',
            params: { bookingId: purchaseReference },
          });
        }
      }
    } catch (error) {
      console.warn('[iris] voucher checkout failed', error);
      setProblem(t('passes.checkoutFailed'));
    }
  };

  const money = (minor: number) =>
    minor === 0 ? t('class.free') : formatMoney(minor, quote?.currency ?? 'EUR', language);
  return (
    <View className="mx-auto w-full max-w-xl gap-6">
      <PageHead title={t('voucher.title')} />
      <PageHeader title={t('voucher.title')} />
      <View className="bg-card border-divider gap-2 rounded-card border p-4 md:p-6">
        <Label nativeID="voucher-code">{t('book.voucherCode')}</Label>
        <View className="flex-row gap-2">
          <Input
            aria-labelledby="voucher-code"
            autoCapitalize="characters"
            value={code}
            onChangeText={(value) => {
              setCode(value);
              setQuote(null);
            }}
            className="flex-1"
          />
          <Button variant="outline" disabled={!code.trim()} onPress={check}>
            <Text>{t('book.checkVoucher')}</Text>
          </Button>
        </View>
      </View>
      {quote ? (
        quote.accepted ? (
          <View className="bg-card border-divider gap-2 rounded-card border p-4 md:p-6">
            <Text>{t('voucher.original', { amount: money(quote.originalAmountMinor) })}</Text>
            <Text>{t('voucher.discount', { amount: money(quote.discountAmountMinor) })}</Text>
            <Text variant="h4">
              {t('voucher.total', { amount: money(quote.totalAmountMinor) })}
            </Text>
            <Button className="self-start" onPress={pay}>
              <Text>{t(quote.totalAmountMinor === 0 ? 'voucher.confirm' : 'voucher.pay')}</Text>
            </Button>
          </View>
        ) : (
          <Text role="alert" className="text-danger">
            {t('voucher.rejected')}
          </Text>
        )
      ) : null}
      {problem ? (
        <Text role="alert" className="text-danger">
          {problem}
        </Text>
      ) : null}
    </View>
  );
}
