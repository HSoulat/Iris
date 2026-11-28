import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import { ApiError, type VoucherEligibility } from '@iris/api-client';

import { useAdminForm } from '../admin/form';
import { AdminAlert, AdminCard, TextField } from '../admin/page';
import { parsePercentBasisPoints, parsePriceMinor } from '../commerce/offer-management';
import {
  parseCount,
  parseEndOfDay,
  parseStartDate,
  voucherPreview,
  type VoucherDraft,
} from '../commerce/voucher-text';
import { usePublicStudio } from '../public-catalog/studio-context';
import { teacherClient } from '../teacher/api';
import { useLanguage } from '../../preferences/language';
import { Button } from '../../ui/button';
import { Text } from '../../ui/text';

const ELIGIBILITY: VoucherEligibility[] = ['all', 'class_booking', 'session_pass'];

const NEW_VOUCHER: VoucherDraft = {
  code: '',
  type: 'percentage',
  value: '',
  eligibility: 'all',
  from: '',
  until: '',
  limit: '',
  perStudent: '',
};

type Field = keyof VoucherDraft;

/** The server's problem codes (openapi-additions) and the field and message each one belongs to. */
const SERVER_PROBLEMS: Record<string, { field: Field | null; message: string }> = {
  voucher_code_taken: { field: 'code', message: 'admin.vouchers007.error.codeTaken' },
  voucher_percentage_too_high: {
    field: 'value',
    message: 'admin.vouchers007.error.percentageTooHigh',
  },
  voucher_dates_invalid: { field: 'until', message: 'admin.vouchers007.error.datesInvalid' },
  voucher_currency_mismatch: { field: null, message: 'admin.vouchers007.error.currencyMismatch' },
};

/**
 * Owner-only voucher creation (FR-012, FR-023): each field is checked when it is left and again
 * on save, the problem sits next to the field, and a sentence previews what the voucher does.
 */
export function VoucherForm({
  onCreated,
  onCancel,
}: {
  onCreated: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const { timeZone } = usePublicStudio();
  const [serverErrors, setServerErrors] = useState<Partial<Record<Field, string>>>({});

  const validate = useCallback(
    (values: VoucherDraft) => {
      const errors: Partial<Record<Field, string>> = {};
      if (!values.code.trim()) errors.code = t('admin.form.required');

      const typed = values.value.trim().replace(',', '.');
      if (values.type === 'percentage') {
        if (/^\d+(?:\.\d{1,2})?$/.test(typed) && Number(typed) > 100) {
          errors.value = t('admin.vouchers007.error.percentageTooHigh');
        } else if (parsePercentBasisPoints(values.value) === null) {
          errors.value = t('admin.offers.error.percentage');
        }
      } else {
        const amount = parsePriceMinor(values.value);
        if (amount === null || amount < 1 || amount > 10000) {
          errors.value = t('admin.offers.error.amount');
        }
      }

      const start = values.from.trim() ? parseStartDate(values.from, timeZone) : null;
      if (values.from.trim() && !start) errors.from = t('admin.vouchers007.error.dateInvalid');
      const end = values.until.trim() ? parseEndOfDay(values.until, timeZone) : null;
      if (values.until.trim() && !end) {
        errors.until = t('admin.vouchers007.error.dateInvalid');
      } else if (start && end && end < start) {
        errors.until = t('admin.vouchers007.error.datesInvalid');
      }

      const limit = parseCount(values.limit);
      if (limit === null) errors.limit = t('admin.vouchers007.error.limit');
      if (values.perStudent.trim()) {
        const each = parseCount(values.perStudent);
        if (each === null || (limit !== null && each > limit)) {
          errors.perStudent = t('admin.vouchers007.error.perStudent');
        }
      }
      return errors;
    },
    [t, timeZone],
  );

  const onSubmit = useCallback(
    async (values: VoucherDraft) => {
      const discountValue =
        values.type === 'percentage'
          ? parsePercentBasisPoints(values.value)
          : parsePriceMinor(values.value);
      const validFrom = values.from.trim()
        ? parseStartDate(values.from, timeZone)
        : new Date().toISOString();
      const validUntil = values.until.trim() ? parseEndOfDay(values.until, timeZone) : null;
      try {
        await teacherClient().createVoucher({
          code: values.code.trim(),
          discountType: values.type,
          discountValue: discountValue ?? 0,
          ...(values.type === 'fixed' ? { currency: 'EUR' } : {}),
          eligibility: values.eligibility,
          validFrom: validFrom ?? new Date().toISOString(),
          ...(validUntil ? { validUntil } : {}),
          redemptionLimit: parseCount(values.limit) ?? 1,
          ...(values.perStudent.trim()
            ? { perStudentLimit: parseCount(values.perStudent) ?? 1 }
            : {}),
        });
      } catch (error: unknown) {
        const problem =
          error instanceof ApiError && error.code ? SERVER_PROBLEMS[error.code] : null;
        if (!problem) throw error;
        // The message sits next to its field; a problem with no field is shown above the form.
        if (problem.field) {
          setServerErrors({ [problem.field]: t(problem.message) });
          throw new Error('', { cause: error });
        }
        throw new Error(t(problem.message), { cause: error });
      }
    },
    [t, timeZone],
  );

  const form = useAdminForm<VoucherDraft>({
    draftKey: '/admin/offers:voucher',
    initial: NEW_VOUCHER,
    validate,
    onSubmit,
  });
  const { values } = form;
  const setValue = <K extends Field>(key: K, value: VoucherDraft[K]) => {
    form.setValue(key, value);
    setServerErrors((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
  };
  const input = (
    key: 'code' | 'value' | 'from' | 'until' | 'limit' | 'perStudent',
    label: string,
    extra: Partial<React.ComponentProps<typeof TextField>> = {},
  ) => (
    <TextField
      id={`voucher-${key}`}
      label={label}
      value={values[key]}
      onChangeText={(value) => setValue(key, value)}
      onBlur={() => form.blur(key)}
      error={serverErrors[key] ?? form.errors[key]}
      {...extra}
    />
  );
  const preview = voucherPreview(values, t, language, timeZone);

  return (
    <View testID="voucher-form">
      <AdminCard title={t('admin.offers.newVoucher')}>
        {form.draftRestored ? <Text role="status">{t('admin.form.draftRestored')}</Text> : null}
        <AdminAlert message={form.submitError} />
        {input('code', t('admin.offers.voucherCode'), { autoCapitalize: 'characters' })}
        <View className="flex-row flex-wrap gap-2">
          {(['percentage', 'fixed'] as const).map((type) => {
            const label = t(
              type === 'percentage' ? 'admin.offers.percentage' : 'admin.offers.fixedAmount',
            );
            return (
              <Button
                key={type}
                variant={values.type === type ? 'default' : 'outline'}
                aria-pressed={values.type === type}
                accessibilityLabel={label}
                onPress={() => setValue('type', type)}
              >
                <Text>{label}</Text>
              </Button>
            );
          })}
        </View>
        {input(
          'value',
          t(
            values.type === 'percentage'
              ? 'admin.offers.discountPercentage'
              : 'admin.offers.discountAmount',
          ),
          { keyboardType: 'decimal-pad' },
        )}
        <View className="flex-row flex-wrap gap-2">
          {ELIGIBILITY.map((option) => {
            const label = t(`admin.offers.eligibility.${option}`);
            return (
              <Button
                key={option}
                variant={values.eligibility === option ? 'default' : 'outline'}
                aria-pressed={values.eligibility === option}
                accessibilityLabel={label}
                onPress={() => setValue('eligibility', option)}
              >
                <Text>{label}</Text>
              </Button>
            );
          })}
        </View>
        {input('from', t('admin.vouchers007.validFrom'), { placeholder: 'YYYY-MM-DD' })}
        {input('until', t('admin.vouchers007.validUntil'), { placeholder: 'YYYY-MM-DD' })}
        {input('limit', t('admin.offers.totalUses'), { keyboardType: 'number-pad' })}
        {input('perStudent', t('admin.vouchers007.perStudentLabel'), {
          keyboardType: 'number-pad',
        })}
        {preview ? (
          <View className="gap-1" role="status">
            <Text variant="muted">{t('admin.vouchers007.previewLabel')}</Text>
            <Text testID="voucher-preview">{preview}</Text>
          </View>
        ) : null}
        <View className="flex-row flex-wrap gap-2">
          <Button
            testID="voucher-submit"
            disabled={form.submitting}
            onPress={async () => {
              if (await form.submit()) {
                form.reset(NEW_VOUCHER);
                onCreated();
              }
            }}
          >
            <Text>{t('admin.offers.createVoucher')}</Text>
          </Button>
          <Button variant="outline" onPress={onCancel}>
            <Text>{t('admin.offersTabs.cancel')}</Text>
          </Button>
        </View>
      </AdminCard>
    </View>
  );
}
