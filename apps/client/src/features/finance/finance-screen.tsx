/**
 * Finance & reports (feature 002, T092; US4, FR-031 to FR-034, FR-067): the owner's period
 * totals, the spreadsheet (CSV) and summary (PDF) downloads in the interface language, and a
 * link to the adjustments list. The section guard keeps professors out, so none of these
 * requests is made for them. The totals are the same figures the Overview shows.
 */
import type { FinanceSummary, StudioPeriod, VatSetting } from '@iris/api-client';
import { Link, type Href } from 'expo-router';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, View } from 'react-native';

import { formatMoney } from '../../i18n/format';
import { useLanguage } from '../../preferences/language';
import { Button } from '../../ui/button';
import { PageHeader } from '../../ui/page-header';
import { ErrorState, LoadingSkeleton } from '../../ui/states';
import { Text } from '../../ui/text';
import { financeClient } from '../teacher/api';
import { downloadFinanceReport } from './download';
import { PeriodSelector } from './period-selector';
import { useLoad } from './use-load';

function Tile({ label, value, testID }: { label: string; value: string; testID: string }) {
  return (
    <View
      testID={testID}
      className="bg-card border-divider min-w-40 flex-1 gap-1 rounded-card border p-3"
    >
      <Text variant="muted">{label}</Text>
      <Text className="font-display text-2xl">{value}</Text>
    </View>
  );
}

export function FinanceScreen() {
  const { t } = useTranslation();
  const [period, setPeriod] = useState<StudioPeriod | null>(null);
  return (
    <View className="gap-6">
      <PageHeader
        title={t('admin.finance.title')}
        actions={
          <Link href={'/admin/finance/adjustments' as Href} asChild>
            <Button variant="outline" accessibilityRole="link">
              <Text>{t('admin.finance.adjustmentsLink')}</Text>
            </Button>
          </Link>
        }
      />
      <PeriodSelector idPrefix="finance" onChange={setPeriod} />
      {period ? (
        <>
          <Totals period={period} />
          <Downloads period={period} />
        </>
      ) : null}
    </View>
  );
}

type Figures = { summary: FinanceSummary; vat: VatSetting | null };

function Totals({ period }: { period: StudioPeriod }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const load = useCallback(
    async (signal: AbortSignal): Promise<Figures> => {
      const client = financeClient();
      const [summary, vat] = await Promise.all([
        client.getFinanceSummary(period, signal),
        // The VAT tile depends on the status; a failing VAT lookup only hides that tile.
        client.getVatSetting(signal).then(
          (value) => value.current,
          () => null,
        ),
      ]);
      return { summary, vat };
    },
    [period],
  );
  const { state, reload } = useLoad<Figures>(load);
  if (state.status === 'loading') return <LoadingSkeleton count={2} shape="row" />;
  if (state.status === 'error') {
    return <ErrorState error={state.error} onRetry={reload} messageKey="admin.finance.loadError" />;
  }
  const { summary: f, vat } = state.data;
  const money = (minor: number) => formatMoney(minor, f.currency, language);
  const showVat = vat ? vat.status === 'registered' : f.vatCollectedMinor !== 0;
  return (
    <View className="gap-3" role="region" aria-label={t('admin.finance.totals')}>
      <View className="flex-row flex-wrap gap-3">
        <Tile testID="finance-gross" label={t('admin.finance.gross')} value={money(f.grossMinor)} />
        <Tile
          testID="finance-discounts"
          label={t('admin.finance.discounts')}
          value={money(f.discountsMinor)}
        />
        <Tile
          testID="finance-refunds"
          label={t('admin.finance.refunds')}
          value={money(f.refundsMinor)}
        />
        <Tile
          testID="finance-adjustments"
          label={t('admin.finance.adjustments')}
          value={money(f.adjustmentsMinor)}
        />
        <Tile testID="finance-net" label={t('admin.finance.net')} value={money(f.netMinor)} />
        {showVat ? (
          <Tile
            testID="finance-vat"
            label={t('admin.finance.vat')}
            value={money(f.vatCollectedMinor)}
          />
        ) : null}
      </View>
      <View className="flex-row flex-wrap gap-3">
        <Tile
          testID="finance-payments"
          label={t('admin.finance.payments')}
          value={String(f.paymentCount)}
        />
        <Tile
          testID="finance-refund-count"
          label={t('admin.finance.refundCount')}
          value={String(f.refundCount)}
        />
        <Tile
          testID="finance-passes"
          label={t('admin.finance.passesSold')}
          value={String(f.passesSold)}
        />
        <Tile
          testID="finance-pass-sessions"
          label={t('admin.finance.passSessionsUsed')}
          value={String(f.passSessionsUsed)}
        />
        <Tile
          testID="finance-vouchers"
          label={t('admin.finance.vouchersRedeemed')}
          value={String(f.vouchersRedeemed)}
        />
      </View>
    </View>
  );
}

function Downloads({ period }: { period: StudioPeriod }) {
  const { t } = useTranslation();
  const lang = useLanguage();
  const [busy, setBusy] = useState<'csv' | 'pdf' | null>(null);
  const [failed, setFailed] = useState(false);

  if (Platform.OS !== 'web') {
    return <Text variant="muted">{t('admin.finance.downloadWebOnly')}</Text>;
  }
  const download = async (format: 'csv' | 'pdf') => {
    setBusy(format);
    setFailed(false);
    try {
      await downloadFinanceReport({
        fromDate: period.fromDate,
        toDate: period.toDate,
        format,
        lang,
      });
    } catch (error) {
      console.warn('[iris] report download failed', error);
      setFailed(true);
    } finally {
      setBusy(null);
    }
  };
  return (
    <View className="gap-3" role="region" aria-label={t('admin.finance.downloads')}>
      <View className="flex-row flex-wrap gap-3">
        <Button disabled={busy !== null} onPress={() => download('csv')}>
          <Text>{t('admin.finance.downloadCsv')}</Text>
        </Button>
        <Button variant="outline" disabled={busy !== null} onPress={() => download('pdf')}>
          <Text>{t('admin.finance.downloadPdf')}</Text>
        </Button>
      </View>
      {failed ? (
        <Text role="alert" className="text-danger">
          {t('admin.finance.downloadError')}
        </Text>
      ) : null}
    </View>
  );
}
