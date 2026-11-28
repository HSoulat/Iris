/**
 * Finance & reports > Adjustments (feature 002, T092; FR-067): the period's manual adjustments
 * and the "Record an adjustment" dialog. An adjustment is an immutable bookkeeping correction
 * against an original payment: it moves no money and cannot be edited, so the list and the
 * dialog carry no edit or delete control.
 */
import {
  ApiError,
  newIdempotencyKey,
  type FinanceAdjustment,
  type StudioPeriod,
} from '@iris/api-client';
import { Link, type Href } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { formatDate, formatMoney } from '../../i18n/format';
import { useLanguage } from '../../preferences/language';
import { Button } from '../../ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../ui/dialog';
import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import { PageHeader } from '../../ui/page-header';
import { Text } from '../../ui/text';
import { Textarea } from '../../ui/textarea';
import { PAGE_SIZE, PagedRows, SearchBox, usePagedList } from '../admin/paged-list';
import { usePublicStudio } from '../public-catalog/studio-context';
import { financeClient } from '../teacher/api';
import { currencyFractionDigits, parseSignedAmount } from './logic';
import { PeriodSelector } from './period-selector';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function AdjustmentsScreen() {
  const { t } = useTranslation();
  const [period, setPeriod] = useState<StudioPeriod | null>(null);
  const [recording, setRecording] = useState(false);
  const [generation, setGeneration] = useState(0);
  return (
    <View className="gap-6">
      <PageHeader
        title={t('admin.finance.adjustmentsTitle')}
        actions={
          <>
            <Link href={'/admin/finance' as Href} asChild>
              <Button variant="outline" accessibilityRole="link">
                <Text>{t('admin.finance.backToFinance')}</Text>
              </Button>
            </Link>
            <Button onPress={() => setRecording(true)}>
              <Text>{t('admin.finance.record')}</Text>
            </Button>
          </>
        }
      />
      <PeriodSelector idPrefix="adjustments" onChange={setPeriod} />
      {period ? <AdjustmentList period={period} generation={generation} /> : null}
      <RecordDialog
        open={recording}
        onClose={() => setRecording(false)}
        onRecorded={() => {
          setRecording(false);
          setGeneration((value) => value + 1);
        }}
      />
    </View>
  );
}

function AdjustmentList({ period, generation }: { period: StudioPeriod; generation: number }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const [q, setQ] = useState<string | undefined>();
  const paged = usePagedList<FinanceAdjustment>(
    useCallback(
      // `generation` re-creates the loader after an adjustment is recorded.
      async (cursor, signal) => {
        void generation;
        return financeClient().listFinanceAdjustmentsPage(
          period,
          { q, cursor, limit: PAGE_SIZE },
          signal,
        );
      },
      [period, generation, q],
    ),
  );
  return (
    <View className="gap-4">
      <SearchBox
        id="adjustments-search"
        label={t('admin.finance.searchAdjustments')}
        onSearch={setQ}
      />
      <PagedRows
        paged={paged}
        testID="adjustment-list"
        rowKey={(item) => item.reference}
        emptyTitle={t('admin.finance.adjustmentsEmpty')}
        errorKey="admin.finance.adjustmentsLoadError"
        renderRow={(item) => (
          <View
            testID="adjustment-row"
            className="bg-card border-divider gap-1 rounded-card border p-3"
          >
            <View className="flex-row flex-wrap items-center justify-between gap-2">
              <Text className="font-sans-semibold">{item.reference}</Text>
              <Text
                numeric
                className={
                  item.amountMinor < 0 ? 'text-danger font-sans-semibold' : 'font-sans-semibold'
                }
              >
                {formatMoney(item.amountMinor, item.currency, language)}
              </Text>
            </View>
            <Text numeric variant="muted">
              {t('admin.finance.adjustmentMeta', {
                payment: item.paymentReference,
                date: formatDate(`${item.localDate}T12:00:00Z`, language, 'UTC'),
              })}
            </Text>
            <Text>{item.reason}</Text>
          </View>
        )}
      />
    </View>
  );
}

function problemKey(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 404) return 'admin.finance.error.paymentNotFound';
    if (error.status === 422) return 'admin.finance.error.invalid';
    if (error.status === 503) return 'admin.finance.error.unavailable';
  }
  return 'admin.finance.error.generic';
}

function RecordDialog({
  open,
  onClose,
  onRecorded,
}: {
  open: boolean;
  onClose: () => void;
  onRecorded: () => void;
}) {
  const { t } = useTranslation();
  const [paymentId, setPaymentId] = useState('');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<{ payment?: string; amount?: string; reason?: string }>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [key, setKey] = useState(newIdempotencyKey);
  const { currency } = usePublicStudio();

  useEffect(() => {
    if (!open) return;
    setPaymentId('');
    setAmount('');
    setReason('');
    setErrors({});
    setFailure(null);
    setKey(newIdempotencyKey());
  }, [open]);

  const submit = async () => {
    const amountMinor = parseSignedAmount(amount, currencyFractionDigits(currency));
    const next = {
      payment: UUID.test(paymentId.trim()) ? undefined : t('admin.finance.error.paymentRequired'),
      amount: amountMinor === null ? t('admin.finance.error.amount') : undefined,
      reason: reason.trim() ? undefined : t('admin.finance.error.reasonRequired'),
    };
    setErrors(next);
    if (next.payment || next.amount || next.reason || amountMinor === null) return;
    setBusy(true);
    setFailure(null);
    try {
      await financeClient().recordFinanceAdjustment(
        { paymentId: paymentId.trim(), amountMinor, reason: reason.trim() },
        key,
      );
      onRecorded();
    } catch (error) {
      setFailure(t(problemKey(error)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent testID="adjustment-dialog">
        <DialogHeader>
          <DialogTitle>{t('admin.finance.record')}</DialogTitle>
          <DialogDescription>{t('admin.finance.immutableNotice')}</DialogDescription>
        </DialogHeader>
        <View className="gap-4">
          <View className="gap-1">
            <Label nativeID="adjustment-payment">{t('admin.finance.field.payment')}</Label>
            <Input
              aria-labelledby="adjustment-payment"
              accessibilityLabel={t('admin.finance.field.payment')}
              placeholder={t('admin.finance.field.paymentHint')}
              autoCapitalize="none"
              autoCorrect={false}
              value={paymentId}
              onChangeText={setPaymentId}
              aria-invalid={Boolean(errors.payment)}
            />
            {errors.payment ? (
              <Text role="alert" className="text-danger">
                {errors.payment}
              </Text>
            ) : null}
          </View>
          <View className="gap-1">
            <Label nativeID="adjustment-amount">
              {t('admin.finance.field.amount', { currency })}
            </Label>
            <Input
              aria-labelledby="adjustment-amount"
              accessibilityLabel={t('admin.finance.field.amount', { currency })}
              placeholder={t('admin.finance.field.amountHint')}
              keyboardType="numbers-and-punctuation"
              value={amount}
              onChangeText={setAmount}
              aria-invalid={Boolean(errors.amount)}
            />
            {errors.amount ? (
              <Text role="alert" className="text-danger">
                {errors.amount}
              </Text>
            ) : null}
          </View>
          <View className="gap-1">
            <Label nativeID="adjustment-reason">{t('admin.finance.field.reason')}</Label>
            <Textarea
              aria-labelledby="adjustment-reason"
              accessibilityLabel={t('admin.finance.field.reason')}
              maxLength={500}
              value={reason}
              onChangeText={setReason}
              aria-invalid={Boolean(errors.reason)}
            />
            {errors.reason ? (
              <Text role="alert" className="text-danger">
                {errors.reason}
              </Text>
            ) : null}
          </View>
          {failure ? (
            <Text role="alert" className="text-danger">
              {failure}
            </Text>
          ) : null}
        </View>
        <DialogFooter>
          <Button variant="outline" onPress={onClose}>
            <Text>{t('admin.finance.cancel')}</Text>
          </Button>
          <Button disabled={busy} onPress={submit}>
            <Text>{t('admin.finance.recordConfirm')}</Text>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
