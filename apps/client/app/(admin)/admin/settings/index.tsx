import { router } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import { ApiError, type Studio, type StudioChanges, type TeacherClient } from '@iris/api-client';
import { LocationsSection } from '../../../../src/features/planning/locations-section';
import { VatSection } from '../../../../src/features/finance/vat-section';
import { ConfirmDestructive } from '../../../../src/features/admin/confirm-destructive';
import { Button } from '../../../../src/ui/button';
import { FormActions, FormField, FormSection } from '../../../../src/ui/form-section';
import { Input } from '../../../../src/ui/input';
import { PageHeader } from '../../../../src/ui/page-header';
import { ErrorState, LoadingSkeleton } from '../../../../src/ui/states';
import { Switch } from '../../../../src/ui/switch';
import { Text } from '../../../../src/ui/text';
import { useAdminForm } from '../../../../src/features/admin/form';
import { teacherClient, useTeacherResource } from '../../../../src/features/teacher/api';

type Form = {
  name: string;
  description: string;
  address: string;
  postalCode: string;
  city: string;
  timezone: string;
  currency: string;
  /** Feature 007 (FR-052): English on or off; takes effect on save. */
  secondaryLanguageEnabled: boolean;
};

function validTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/**
 * Owner-only studio identity and settings (FR-001, FR-009): the public name, description,
 * and address, plus the studio time zone and currency. The server rejects changes from
 * anyone but the owner with recent MFA; other location fields are preserved untouched.
 * The form validates on blur and on submit, warns before leaving with unsaved changes, and
 * keeps a draft across a privileged re-verification (FR-027).
 */
export default function StudioSettingsScreen() {
  const { t } = useTranslation();
  const load = useCallback(
    (client: TeacherClient, signal: AbortSignal) => client.getAdminStudio(signal),
    [],
  );
  const { state, reload } = useTeacherResource(load);

  if (state.status !== 'success') {
    return (
      <View className="gap-6">
        <PageHeader title={t('settings.heading')} />
        {state.status === 'error' ? (
          <ErrorState error={state.error} onRetry={reload} messageKey="settings.unavailable" />
        ) : (
          <LoadingSkeleton rows={3} />
        )}
      </View>
    );
  }
  return <StudioSettingsForm initialStudio={state.data} />;
}

function StudioSettingsForm({ initialStudio }: { initialStudio: Studio }) {
  const { t } = useTranslation();
  const [studio, setStudio] = useState(initialStudio);
  const [saved, setSaved] = useState(false);
  const [confirmEnglishOff, setConfirmEnglishOff] = useState(false);
  // FR-068: the server refuses a currency change once a payment exists (409 currency-locked).
  const [currencyLocked, setCurrencyLocked] = useState(false);

  const validate = useCallback(
    (values: Form) => {
      const errors: Partial<Record<keyof Form, string>> = {};
      if (!values.name.trim()) errors.name = t('settings.error.name');
      if (!validTimeZone(values.timezone.trim())) errors.timezone = t('settings.error.timezone');
      if (!/^[A-Za-z]{3}$/.test(values.currency.trim())) {
        errors.currency = t('settings.error.currency');
      }
      return errors;
    },
    [t],
  );
  const onSubmit = useCallback(
    async (values: Form) => {
      const changes = changesFrom(studio, values);
      if (Object.keys(changes).length === 0) return;
      try {
        setStudio(await teacherClient().updateStudio(changes));
      } catch (caught: unknown) {
        if (caught instanceof ApiError && caught.code === 'currency-locked') {
          setCurrencyLocked(true);
          throw new Error(t('settings.currencyLocked'), { cause: caught });
        }
        throw caught;
      }
    },
    [studio, t],
  );
  const form = useAdminForm<Form>({
    draftKey: '/admin/settings',
    initial: toForm(initialStudio),
    validate,
    onSubmit,
  });
  const { setValue } = form;
  useEffect(() => {
    if (currencyLocked) setValue('currency', studio.currency);
  }, [currencyLocked, setValue, studio.currency]);

  const field = (
    key: Exclude<keyof Form, 'secondaryLanguageEnabled'>,
    label: string,
    multiline = false,
  ) => (
    <FormField label={label} error={form.errors[key]}>
      <Input
        accessibilityLabel={label}
        multiline={multiline}
        autoCapitalize={key === 'currency' ? 'characters' : 'sentences'}
        editable={!(key === 'currency' && currencyLocked)}
        value={form.values[key]}
        onChangeText={(value) => {
          setSaved(false);
          setValue(key, value);
        }}
        onBlur={() => form.blur(key)}
      />
    </FormField>
  );

  const save = async () => {
    setSaved(false);
    if (await form.submit()) setSaved(true);
  };

  return (
    <View className="gap-6">
      <PageHeader title={t('settings.heading')} />
      {form.draftRestored ? (
        <View role="status" className="items-start gap-2">
          <Text>{t('admin.form.draftRestored')}</Text>
          <Button variant="outline" onPress={() => form.reset()}>
            <Text>{t('admin.form.discardDraft')}</Text>
          </Button>
        </View>
      ) : null}
      {form.submitError ? (
        <Text role="alert" className="text-danger">
          {form.submitError}
        </Text>
      ) : null}
      <FormSection title={t('settings.identityHeading')}>
        {field('name', t('settings.name'))}
        {field('description', t('settings.description'), true)}
        {field('address', t('settings.address'))}
        {field('postalCode', t('settings.postalCode'))}
        {field('city', t('settings.city'))}
      </FormSection>
      <FormSection title={t('rework.admin.settings.regional')}>
        {field('timezone', t('settings.timezone'))}
        {field('currency', t('settings.currency'))}
        {currencyLocked ? <Text>{t('settings.currencyLocked')}</Text> : null}
      </FormSection>
      <FormSection title={t('settings.languages.title')}>
        <Text>{t('settings.languages.french')}</Text>
        <View className="flex-row items-center justify-between gap-3">
          <Text nativeID="settings-english-label">{t('settings.languages.english')}</Text>
          <Switch
            aria-labelledby="settings-english-label"
            accessibilityLabel={t('settings.languages.english')}
            checked={form.values.secondaryLanguageEnabled}
            onCheckedChange={(checked) => {
              if (checked) {
                setSaved(false);
                setValue('secondaryLanguageEnabled', true);
              } else {
                setConfirmEnglishOff(true);
              }
            }}
          />
        </View>
        <Text>{t('settings.languages.hint')}</Text>
      </FormSection>
      <ConfirmDestructive
        open={confirmEnglishOff}
        onOpenChange={setConfirmEnglishOff}
        title={t('settings.languages.confirm.title')}
        consequences={[
          t('settings.languages.confirm.site'),
          t('settings.languages.confirm.choosers'),
          t('settings.languages.confirm.text'),
          t('settings.languages.confirm.editors'),
          t('settings.languages.confirm.mail'),
        ]}
        confirmLabel={t('settings.languages.confirm.turnOff')}
        cancelLabel={t('settings.languages.confirm.cancel')}
        onConfirm={() => {
          setSaved(false);
          setValue('secondaryLanguageEnabled', false);
          setConfirmEnglishOff(false);
        }}
      />
      <VatSection />
      {/* Feature 002 (FR-063): the end-user agreement, published as numbered versions. */}
      <FormSection title={t('privacy.editor.title')}>
        <View className="items-start">
          <Button variant="outline" onPress={() => router.push('/admin/settings/agreement')}>
            <Text>{t('privacy.editor.open')}</Text>
          </Button>
        </View>
      </FormSection>
      {saved ? <Text role="status">{t('settings.saved')}</Text> : null}
      <FormActions
        onSave={save}
        onCancel={() => form.reset()}
        saving={form.submitting}
        saveLabel={t('settings.save')}
        cancelLabel={t('rework.admin.common.discardChanges')}
      />
      {/* Feature 004 (FR-029): rooms offered in the scheduling form. */}
      <LocationsSection />
    </View>
  );
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function toForm(studio: Studio): Form {
  const location = studio.location ?? {};
  return {
    name: studio.name,
    description: studio.description ?? '',
    address: text(location.address),
    postalCode: text(location.postalCode),
    city: text(location.city),
    timezone: studio.timezone,
    currency: studio.currency,
    secondaryLanguageEnabled: studio.secondaryLanguageEnabled !== false,
  };
}

/** Only fields that changed are sent, so a currency locked by payments is not resubmitted. */
function changesFrom(studio: Studio, form: Form): StudioChanges {
  const current = toForm(studio);
  const changes: StudioChanges = {};
  if (form.name.trim() !== current.name) changes.name = form.name.trim();
  if (form.description !== current.description) changes.description = form.description;
  if (form.timezone.trim() !== current.timezone) changes.timezone = form.timezone.trim();
  const currency = form.currency.trim().toUpperCase();
  if (currency !== current.currency) changes.currency = currency;
  if (form.secondaryLanguageEnabled !== current.secondaryLanguageEnabled) {
    changes.secondaryLanguageEnabled = form.secondaryLanguageEnabled;
  }
  if (
    form.address !== current.address ||
    form.postalCode !== current.postalCode ||
    form.city !== current.city
  ) {
    changes.location = {
      ...(studio.location ?? {}),
      address: form.address.trim(),
      postalCode: form.postalCode.trim(),
      city: form.city.trim(),
    };
  }
  return changes;
}
