import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import type { Voucher } from '@iris/api-client';

import { useAdminForm } from '../admin/form';
import { AdminAlert, AdminCard, TextField } from '../admin/page';
import { parseCount } from '../commerce/voucher-text';
import { teacherClient } from '../teacher/api';
import { Button } from '../../ui/button';
import { Text } from '../../ui/text';

type LimitsDraft = { limit: string; perStudent: string };

/**
 * Owner-only edit of a voucher's total and per-student use limits (feature 007, FR-012): the same
 * rules as the creation form, checked when a field is left and again on save. The server also
 * refuses a per-student limit above the total.
 */
export function VoucherLimitsForm({
  voucher,
  onSaved,
  onCancel,
}: {
  voucher: Voucher;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const validate = useCallback(
    (values: LimitsDraft) => {
      const errors: Partial<Record<keyof LimitsDraft, string>> = {};
      const limit = parseCount(values.limit);
      if (limit === null) errors.limit = t('admin.vouchers007.error.limit');
      const each = parseCount(values.perStudent);
      if (each === null || (limit !== null && each > limit)) {
        errors.perStudent = t('admin.vouchers007.error.perStudent');
      }
      return errors;
    },
    [t],
  );
  const onSubmit = useCallback(
    async (values: LimitsDraft) => {
      await teacherClient().updateVoucher(voucher.id, {
        redemptionLimit: parseCount(values.limit) ?? 1,
        perStudentLimit: parseCount(values.perStudent) ?? 1,
      });
    },
    [voucher.id],
  );
  const form = useAdminForm<LimitsDraft>({
    draftKey: `/admin/offers:voucher-limits:${voucher.id}`,
    initial: {
      limit: String(voucher.redemptionLimit ?? ''),
      perStudent: String(voucher.perStudentLimit ?? 1),
    },
    validate,
    onSubmit,
  });
  const input = (key: keyof LimitsDraft, label: string) => (
    <TextField
      id={`voucher-limits-${key}`}
      label={label}
      value={form.values[key]}
      onChangeText={(value) => form.setValue(key, value)}
      onBlur={() => form.blur(key)}
      error={form.errors[key]}
      keyboardType="number-pad"
    />
  );

  return (
    <View testID="voucher-limits-form">
      <AdminCard title={t('admin.vouchers007.limitsTitle', { code: voucher.code ?? '' })}>
        {form.draftRestored ? <Text role="status">{t('admin.form.draftRestored')}</Text> : null}
        <AdminAlert message={form.submitError} />
        {input('limit', t('admin.offers.totalUses'))}
        {input('perStudent', t('admin.vouchers007.limitsPerStudent'))}
        <View className="flex-row flex-wrap gap-2">
          <Button
            testID="voucher-limits-submit"
            disabled={form.submitting}
            onPress={async () => {
              if (await form.submit()) onSaved();
            }}
          >
            <Text>{t('admin.vouchers007.saveLimits')}</Text>
          </Button>
          <Button variant="outline" onPress={onCancel}>
            <Text>{t('admin.offersTabs.cancel')}</Text>
          </Button>
        </View>
      </AdminCard>
    </View>
  );
}
