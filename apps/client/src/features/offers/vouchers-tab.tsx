import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import { ApiError, type Voucher, type VoucherDisplayStatus } from '@iris/api-client';

import { ConfirmDestructive } from '../admin/confirm-destructive';
import { PAGE_SIZE, SearchBox, StatusFilter, usePagedList } from '../admin/paged-list';
import {
  VOUCHER_STATUSES,
  describeDiscount,
  describeValidity,
  displayStatusOf,
} from '../commerce/voucher-text';
import { runTeacherCommand, teacherClient } from '../teacher/api';
import { usePublicStudio } from '../public-catalog/studio-context';
import { useLanguage } from '../../preferences/language';
import { Button } from '../../ui/button';
import { RecordList, type RecordColumn } from '../../ui/record-list';
import { StatusBadge, type StatusTone } from '../../ui/status-badge';
import { Text } from '../../ui/text';
import { ListWithForm } from './form-host';
import { VoucherForm } from './voucher-form';
import { VoucherLimitsForm } from './voucher-limits-form';

const TONES: Record<VoucherDisplayStatus, StatusTone> = {
  active: 'success',
  not_yet_valid: 'info',
  expired: 'warning',
  used_up: 'warning',
  deactivated: 'danger',
};

/**
 * The vouchers (feature 007, FR-021 to FR-024): one row per voucher with its full code,
 * discount in words, eligibility, validity, uses against the limit, and a labelled status; search
 * by code and the five-status filter go to the server. `readOnly` is the professor's view: the
 * same rows, with no action and no form (FR-025).
 */
export function VouchersTab({
  readOnly = false,
  onError = () => undefined,
}: {
  readOnly?: boolean;
  onError?: (message: string | null) => void;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const { timeZone } = usePublicStudio();
  const [q, setQ] = useState<string | undefined>();
  const [status, setStatus] = useState<VoucherDisplayStatus | ''>('');
  const [formOpen, setFormOpen] = useState(false);
  const [editingLimits, setEditingLimits] = useState<Voucher | null>(null);
  const [deactivating, setDeactivating] = useState<Voucher | null>(null);
  const [deleting, setDeleting] = useState<Voucher | null>(null);
  const vouchers = usePagedList<Voucher>(
    useCallback(
      async (cursor, signal) =>
        teacherClient().listVouchers(
          { q, displayStatus: status || undefined, cursor, limit: PAGE_SIZE },
          signal,
        ),
      [q, status],
    ),
  );
  const reload = vouchers.reload;
  const statusOptions = [
    { value: '' as const, label: t('admin.list.statusAll') },
    ...VOUCHER_STATUSES.map((value) => ({
      value,
      label: t(`admin.vouchers007.status.${value}`),
    })),
  ];

  const change = async (voucher: Voucher, next: 'active' | 'inactive' | 'unlock') => {
    const done = await runTeacherCommand(
      (client) =>
        next === 'unlock'
          ? client.unlockVoucher(voucher.id)
          : client.updateVoucher(voucher.id, { status: next }),
      onError,
    );
    if (done) reload();
  };

  const deactivate = async () => {
    const target = deactivating;
    setDeactivating(null);
    if (target) await change(target, 'inactive');
  };

  const remove = async () => {
    const target = deleting;
    setDeleting(null);
    if (!target) return;
    const done = await runTeacherCommand(
      (client) => client.deleteVoucher(target.id),
      (message, error) =>
        onError(
          error instanceof ApiError && error.code === 'voucher_in_use'
            ? t('admin.offers.deleteVoucherInUse')
            : message,
        ),
    );
    if (done !== null) reload();
  };

  const actionFor = (voucher: Voucher) => {
    const code = voucher.code ?? '';
    const action =
      voucher.status === 'active'
        ? { key: 'deactivate', next: 'inactive' as const }
        : voucher.status === 'inactive'
          ? { key: 'activate', next: 'active' as const }
          : voucher.status === 'locked'
            ? { key: 'reenable', next: 'unlock' as const }
            : null;
    return (
      <View className="flex-row flex-wrap gap-2">
        {action ? (
          <Button
            variant="outline"
            size="sm"
            testID={`voucher-${action.key}-${voucher.id}`}
            accessibilityLabel={t(`admin.vouchers007.${action.key}Aria`, { code })}
            onPress={() =>
              action.key === 'deactivate'
                ? setDeactivating(voucher)
                : void change(voucher, action.next)
            }
          >
            <Text>{t(`admin.offers.${action.key}`)}</Text>
          </Button>
        ) : null}
        <Button
          variant="outline"
          size="sm"
          testID={`voucher-delete-${voucher.id}`}
          accessibilityLabel={t('admin.vouchers007.deleteAria', { code })}
          onPress={() => setDeleting(voucher)}
        >
          <Text>{t('admin.offers.delete')}</Text>
        </Button>
        <Button
          variant="outline"
          size="sm"
          testID={`voucher-edit-limits-${voucher.id}`}
          accessibilityLabel={t('admin.vouchers007.editLimitsAria', { code })}
          onPress={() => {
            setFormOpen(false);
            setEditingLimits(voucher);
          }}
        >
          <Text>{t('admin.vouchers007.editLimits')}</Text>
        </Button>
      </View>
    );
  };

  const columns: RecordColumn<Voucher>[] = [
    {
      key: 'code',
      header: t('admin.vouchers007.columns.code'),
      render: (v) => (
        <Text className="font-sans-semibold" testID={`voucher-code-${v.id}`}>
          {v.code ?? ''}
        </Text>
      ),
    },
    {
      key: 'discount',
      header: t('admin.vouchers007.columns.discount'),
      render: (v) => (
        <Text testID={`voucher-discount-${v.id}`}>
          {describeDiscount(v.discountType, v.discountValue, v.currency, t, language)}
        </Text>
      ),
    },
    {
      key: 'eligibility',
      header: t('admin.vouchers007.columns.eligibility'),
      render: (v) => (
        <Text testID={`voucher-eligibility-${v.id}`}>
          {t(`admin.offers.eligibility.${v.eligibility ?? 'all'}`)}
        </Text>
      ),
    },
    {
      key: 'validity',
      header: t('admin.vouchers007.columns.validity'),
      render: (v) => (
        <Text testID={`voucher-validity-${v.id}`}>
          {describeValidity(v.validFrom, v.validUntil, t, language, timeZone) ?? ''}
        </Text>
      ),
    },
    {
      key: 'uses',
      header: t('admin.vouchers007.columns.uses'),
      render: (v) => (
        <Text testID={`voucher-uses-${v.id}`}>
          {v.redemptionLimit === undefined
            ? t('admin.vouchers007.usesNoLimit', { used: v.redemptionCount ?? 0 })
            : t('admin.vouchers007.uses', {
                used: v.redemptionCount ?? 0,
                limit: v.redemptionLimit,
              })}
        </Text>
      ),
    },
    {
      key: 'status',
      header: t('admin.vouchers007.columns.status'),
      render: (v) => {
        // A locked voucher also reads `deactivated`; the stored status tells the two apart.
        const display = displayStatusOf(v);
        const label = v.status === 'locked' ? 'locked' : display;
        return (
          <View testID={`voucher-status-${v.id}`}>
            <StatusBadge tone={TONES[display]} label={t(`admin.vouchers007.status.${label}`)} />
          </View>
        );
      },
    },
    ...(readOnly
      ? []
      : [
          {
            key: 'actions',
            header: t('admin.vouchers007.columns.actions'),
            render: (v: Voucher) => actionFor(v),
          },
        ]),
  ];

  const list = (
    <>
      <View className="flex-row flex-wrap gap-3">
        <SearchBox
          id="vouchers-search"
          label={t('admin.vouchers007.searchLabel')}
          onSearch={setQ}
        />
        <StatusFilter
          id="vouchers-status"
          label={t('admin.vouchers007.statusLabel')}
          value={status}
          options={statusOptions}
          onChange={setStatus}
        />
      </View>
      <RecordList
        columns={columns}
        rowKey={(v) => v.id}
        rowName={(v) => v.code ?? ''}
        paged={vouchers}
        emptyTitle={t('admin.offers.emptyVouchers')}
        errorKey="admin.offers.loadError"
      />
    </>
  );

  return (
    <>
      <ListWithForm
        list={list}
        newLabel={readOnly ? undefined : t('admin.offersTabs.newVoucher')}
        newTestID="new-voucher-button"
        formTitle={
          editingLimits
            ? t('admin.vouchers007.limitsTitle', { code: editingLimits.code ?? '' })
            : t('admin.offers.newVoucher')
        }
        open={formOpen || editingLimits !== null}
        onOpenChange={(open) => {
          setFormOpen(open);
          setEditingLimits(null);
        }}
        form={
          readOnly ? undefined : editingLimits ? (
            <VoucherLimitsForm
              key={editingLimits.id}
              voucher={editingLimits}
              onSaved={() => {
                setEditingLimits(null);
                reload();
              }}
              onCancel={() => setEditingLimits(null)}
            />
          ) : (
            <VoucherForm
              onCreated={() => {
                setFormOpen(false);
                reload();
              }}
              onCancel={() => setFormOpen(false)}
            />
          )
        }
      />
      {readOnly ? null : (
        <ConfirmDestructive
          open={deactivating !== null}
          onOpenChange={(open) => !open && setDeactivating(null)}
          title={t('admin.offers.deactivateTitle', { code: deactivating?.code ?? '' })}
          consequences={[t('admin.offers.deactivateEffect'), t('admin.offers.deactivateKeeps')]}
          confirmLabel={t('admin.offers.deactivateConfirm')}
          onConfirm={deactivate}
        />
      )}
      {readOnly ? null : (
        <ConfirmDestructive
          open={deleting !== null}
          onOpenChange={(open) => !open && setDeleting(null)}
          title={t('admin.offers.deleteVoucherTitle', { code: deleting?.code ?? '' })}
          consequences={[t('admin.offers.deleteVoucherEffect')]}
          confirmLabel={t('admin.offers.deleteConfirm')}
          onConfirm={remove}
        />
      )}
    </>
  );
}
