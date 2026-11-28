/**
 * VAT status and rate form for Studio settings (feature 002, T092; FR-053). The owner types the
 * rate as a percentage; it is stored as basis points. Saving appends a new setting effective now
 * and never changes past transactions, which the hint says.
 */
import type { VatSetting } from '@iris/api-client';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import { ErrorState, LoadingSkeleton } from '../../ui/states';
import { Text } from '../../ui/text';
import { financeClient } from '../teacher/api';
import { basisPointsToPercentText, percentTextToBasisPoints } from './logic';
import { useLoad } from './use-load';

export function VatSection() {
  const { t } = useTranslation();
  const load = useCallback((signal: AbortSignal) => financeClient().getVatSetting(signal), []);
  const { state, reload } = useLoad<{ current: VatSetting }>(load);
  const [status, setStatus] = useState<'exempt' | 'registered'>('exempt');
  const [rate, setRate] = useState('');
  const [rateError, setRateError] = useState(false);
  const [saved, setSaved] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (state.status !== 'success') return;
    setStatus(state.data.current.status);
    setRate(basisPointsToPercentText(state.data.current.rateBp));
  }, [state]);

  const save = async () => {
    setSaved(false);
    setFailed(false);
    const rateBp = status === 'registered' ? percentTextToBasisPoints(rate) : null;
    if (status === 'registered' && rateBp === null) {
      setRateError(true);
      return;
    }
    setRateError(false);
    try {
      await financeClient().setVatSetting(
        status === 'registered' && rateBp !== null ? { status, rateBp } : { status },
      );
      setSaved(true);
      reload();
    } catch (error) {
      console.warn('[iris] VAT setting failed', error);
      setFailed(true);
    }
  };

  return (
    <View
      className="bg-card border-divider gap-3 rounded-card border p-4"
      role="region"
      aria-label={t('settings.vat.title')}
    >
      <Text variant="h4">{t('settings.vat.title')}</Text>
      <Text variant="muted">{t('settings.vat.hint')}</Text>
      {state.status === 'loading' ? (
        <LoadingSkeleton count={1} shape="row" />
      ) : state.status === 'error' ? (
        <ErrorState error={state.error} onRetry={reload} messageKey="settings.vat.loadError" />
      ) : (
        <>
          <View
            role="group"
            aria-label={t('settings.vat.status')}
            className="flex-row flex-wrap gap-2"
          >
            {(['exempt', 'registered'] as const).map((value) => (
              <Button
                key={value}
                variant={status === value ? 'default' : 'outline'}
                aria-pressed={status === value}
                onPress={() => {
                  setSaved(false);
                  setStatus(value);
                }}
              >
                <Text>{t(`settings.vat.${value}`)}</Text>
              </Button>
            ))}
          </View>
          {status === 'registered' ? (
            <View className="gap-1">
              <Label nativeID="vat-rate">{t('settings.vat.rate')}</Label>
              <Input
                aria-labelledby="vat-rate"
                accessibilityLabel={t('settings.vat.rate')}
                keyboardType="decimal-pad"
                value={rate}
                onChangeText={(value) => {
                  setSaved(false);
                  setRate(value);
                }}
                aria-invalid={rateError}
              />
              {rateError ? (
                <Text role="alert" className="text-danger">
                  {t('settings.vat.rateInvalid')}
                </Text>
              ) : null}
            </View>
          ) : null}
          <View className="flex-row">
            <Button onPress={save}>
              <Text>{t('settings.vat.save')}</Text>
            </Button>
          </View>
          {saved ? <Text role="status">{t('settings.vat.saved')}</Text> : null}
          {failed ? (
            <Text role="alert" className="text-danger">
              {t('settings.vat.saveError')}
            </Text>
          ) : null}
        </>
      )}
    </View>
  );
}
