import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import { ApiError, type PassOffer } from '@iris/api-client';

import { ConfirmDestructive } from '../admin/confirm-destructive';
import { useAdminForm } from '../admin/form';
import { AdminAlert, AdminCard, TextField } from '../admin/page';
import {
  PAGE_SIZE,
  PagedRows,
  SearchBox,
  StatusFilter,
  useStatusOptions,
  usePagedList,
} from '../admin/paged-list';
import { parsePriceMinor } from '../commerce/offer-management';
import { runTeacherCommand, teacherClient } from '../teacher/api';
import { formatMoney } from '../../i18n/format';
import { useLanguage } from '../../preferences/language';
import { Button } from '../../ui/button';
import { Switch } from '../../ui/switch';
import { Text } from '../../ui/text';
import { ListWithForm } from './form-host';

type OfferStatusFilter = 'draft' | 'published' | 'archived' | '';

/** Pass offers for the owner, searched, filtered, and paged by the server (FR-042). */
export function PassOffersTab({ onError }: { onError: (message: string | null) => void }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const [q, setQ] = useState<string | undefined>();
  const [status, setStatus] = useState<OfferStatusFilter>('');
  const [formOpen, setFormOpen] = useState(false);
  const [archiving, setArchiving] = useState<PassOffer | null>(null);
  const [deleting, setDeleting] = useState<PassOffer | null>(null);
  const offers = usePagedList<PassOffer>(
    useCallback(
      async (cursor, signal) =>
        teacherClient().listAdminPassOffers(
          { q, status: status || undefined, cursor, limit: PAGE_SIZE },
          signal,
        ),
      [q, status],
    ),
  );
  const statusOptions = useStatusOptions(['draft', 'published', 'archived']);
  const reload = offers.reload;

  const archive = async () => {
    const target = archiving;
    setArchiving(null);
    if (!target) return;
    const done = await runTeacherCommand(
      (client) => client.updatePassOffer(target.id, { status: 'archived' }),
      onError,
    );
    if (done) reload();
  };

  const republish = async (offer: PassOffer) => {
    const done = await runTeacherCommand(
      (client) => client.updatePassOffer(offer.id, { status: 'published' }),
      onError,
    );
    if (done) reload();
  };

  const remove = async () => {
    const target = deleting;
    setDeleting(null);
    if (!target) return;
    const done = await runTeacherCommand(
      (client) => client.deletePassOffer(target.id),
      (message, error) =>
        onError(
          error instanceof ApiError && error.code === 'pass_offer_in_use'
            ? t('admin.offers.deleteOfferInUse')
            : message,
        ),
    );
    if (done !== null) reload();
  };

  const describe = (offer: PassOffer) =>
    [
      t('admin.offersTabs.passSessions', { count: offer.sessionCount }),
      t('admin.offersTabs.passValidity', { count: offer.validityDays }),
      formatMoney(offer.priceMinor, offer.currency, language),
    ].join(' · ');

  const list = (
    <>
      <View className="flex-row flex-wrap gap-3">
        <SearchBox id="offers-search" label={t('admin.offers.search')} onSearch={setQ} />
        <StatusFilter
          id="offers-status"
          label={t('admin.list.status.label')}
          value={status}
          options={statusOptions}
          onChange={(next) => setStatus(next as OfferStatusFilter)}
        />
      </View>
      <PagedRows
        paged={offers}
        rowKey={(offer) => offer.id}
        emptyTitle={t('admin.offers.emptyOffers')}
        errorKey="admin.offers.loadError"
        renderRow={(offer) => (
          <AdminCard className="gap-2">
            <Text className="font-sans-semibold">{offer.name}</Text>
            <Text testID={`pass-offer-${offer.id}`}>{describe(offer)}</Text>
            <Text variant="muted">
              {t(`admin.list.status.${offer.status}`, { defaultValue: offer.status })}
            </Text>
            <View className="flex-row flex-wrap items-center gap-3">
              {offer.status === 'draft' ? (
                <Button
                  variant="outline"
                  className="self-start"
                  accessibilityLabel={t('admin.offersTabs.publishAria', { name: offer.name })}
                  onPress={() => void republish(offer)}
                >
                  <Text>{t('admin.offers.publish')}</Text>
                </Button>
              ) : (
                <View className="flex-row items-center gap-2">
                  <Switch
                    testID={`pass-offer-onsale-${offer.id}`}
                    aria-label={t('admin.offersTabs.onSaleAria', { name: offer.name })}
                    checked={offer.status === 'published'}
                    onCheckedChange={(on) => (on ? void republish(offer) : setArchiving(offer))}
                  />
                  <Text>{t('admin.offers.onSale')}</Text>
                </View>
              )}
              <Button
                variant="outline"
                className="self-start"
                testID={`pass-offer-delete-${offer.id}`}
                accessibilityLabel={t('admin.offersTabs.deleteAria', { name: offer.name })}
                onPress={() => setDeleting(offer)}
              >
                <Text>{t('admin.offers.delete')}</Text>
              </Button>
            </View>
          </AdminCard>
        )}
      />
    </>
  );

  return (
    <>
      <ListWithForm
        list={list}
        newLabel={t('admin.offersTabs.newPass')}
        newTestID="new-pass-offer-button"
        formTitle={t('admin.offers.newOffer')}
        open={formOpen}
        onOpenChange={setFormOpen}
        form={
          <OfferForm
            onCreated={() => {
              setFormOpen(false);
              reload();
            }}
            onCancel={() => setFormOpen(false)}
          />
        }
      />
      <ConfirmDestructive
        open={archiving !== null}
        onOpenChange={(open) => !open && setArchiving(null)}
        title={t('admin.offers.archiveTitle', { name: archiving?.name ?? '' })}
        consequences={[t('admin.offers.archiveEffect'), t('admin.offers.archiveKeeps')]}
        confirmLabel={t('admin.offers.archiveConfirm')}
        onConfirm={archive}
      />
      <ConfirmDestructive
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={t('admin.offers.deleteOfferTitle', { name: deleting?.name ?? '' })}
        consequences={[t('admin.offers.deleteOfferEffect')]}
        confirmLabel={t('admin.offers.deleteConfirm')}
        onConfirm={remove}
      />
    </>
  );
}

type OfferValues = { name: string; sessions: string; days: string; price: string };
const NEW_OFFER: OfferValues = { name: '', sessions: '10', days: '90', price: '' };

function isPositiveInteger(value: string): boolean {
  return /^\d+$/.test(value.trim()) && Number(value) > 0;
}

function OfferForm({ onCreated, onCancel }: { onCreated: () => void; onCancel: () => void }) {
  const { t } = useTranslation();
  const validate = useCallback(
    (values: OfferValues) => ({
      ...(values.name.trim() ? {} : { name: t('admin.form.required') }),
      ...(isPositiveInteger(values.sessions) ? {} : { sessions: t('admin.offers.error.count') }),
      ...(isPositiveInteger(values.days) ? {} : { days: t('admin.offers.error.count') }),
      ...(parsePriceMinor(values.price) === null ? { price: t('admin.offers.error.price') } : {}),
    }),
    [t],
  );
  const onSubmit = useCallback(async (values: OfferValues) => {
    await teacherClient().createPassOffer({
      name: values.name,
      sessionCount: Number(values.sessions),
      validityDays: Number(values.days),
      priceMinor: parsePriceMinor(values.price) ?? 0,
      currency: 'EUR',
      status: 'draft',
    });
  }, []);
  const form = useAdminForm<OfferValues>({
    draftKey: '/admin/offers:offer',
    initial: NEW_OFFER,
    validate,
    onSubmit,
  });
  const input = (
    key: keyof OfferValues,
    label: string,
    keyboardType?: 'number-pad' | 'decimal-pad',
  ) => (
    <TextField
      id={`offer-${key}`}
      label={label}
      keyboardType={keyboardType}
      value={form.values[key]}
      onChangeText={(value) => form.setValue(key, value)}
      onBlur={() => form.blur(key)}
      error={form.errors[key]}
    />
  );
  return (
    <View testID="pass-offer-form">
      <AdminCard title={t('admin.offers.newOffer')}>
        {form.draftRestored ? <Text role="status">{t('admin.form.draftRestored')}</Text> : null}
        <AdminAlert message={form.submitError} />
        {input('name', t('admin.offers.offerName'))}
        {input('sessions', t('admin.offers.sessions'), 'number-pad')}
        {input('days', t('admin.offers.validityDays'), 'number-pad')}
        {input('price', t('admin.offers.price'), 'decimal-pad')}
        <View className="flex-row flex-wrap gap-2">
          <Button
            disabled={form.submitting}
            onPress={async () => {
              if (await form.submit()) {
                form.reset(NEW_OFFER);
                onCreated();
              }
            }}
          >
            <Text>{t('admin.offers.createOffer')}</Text>
          </Button>
          <Button variant="outline" onPress={onCancel}>
            <Text>{t('admin.offersTabs.cancel')}</Text>
          </Button>
        </View>
      </AdminCard>
    </View>
  );
}
