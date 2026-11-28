/**
 * My profile (feature 011, US1): the signed-in person edits their name, phone, postal address
 * and birth date. The email is read-only here. Saves send only the changed fields under the
 * `ETag` of the last read (`If-Match`); a `412` opens the conflict dialog. `publicDisplayName`
 * is shown and sent only when `publicDisplayNameAllowed` (US3). On Android the birth date opens
 * the native date picker; iOS (on standby) keeps the text field.
 *
 * Email change (US2): a "Change" button opens `EmailChangeDialog`; a pending change shows the new
 * address and its expiry with "Send again" and "Cancel"; when `emailChangeAllowed` is false
 * (test accounts, or no Keycloak admin access) the address stays read-only with an explanation.
 */
import { router } from 'expo-router';
import { createElement, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform, TextInput, View } from 'react-native';
import { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import {
  ApiError,
  ProfileVersionConflictError,
  type MyProfile,
  type PROFILE_PROBLEM_CODES,
} from '@iris/api-client';

import { AdminPage } from '../admin/page';
import { StudentPage, StudentStack } from '../account/student-page';
import { refreshSession } from '../auth/current-user';
import { notifyReverificationRequired } from '../auth/reverify-gate';
import { formatDateTime } from '../../i18n/format';
import { useLanguage } from '../../preferences/language';
import { Button } from '../../ui/button';
import { FormField, FormSection } from '../../ui/form-section';
import { Input } from '../../ui/input';
import { Text } from '../../ui/text';
import { useToast } from '../../ui/toast';
import { usePublicPageLoading } from '../public-catalog/page-loading';
import { usePublicStudio } from '../public-catalog/studio-context';
import { profileClient } from './api';
import { ConflictDialog } from './conflict-dialog';
import { EmailChangeDialog, emailChangeErrorKey } from './email-change-dialog';
import {
  FIELD_ORDER,
  buildUpdate,
  differingFields,
  formFromProfile,
  fromIsoDate,
  latestBirthDate,
  toLocalIsoDate,
  validateProfile,
  type ProfileField,
  type ProfileForm,
  type ProfileFormErrors,
} from './validation';

type ProblemCode = (typeof PROFILE_PROBLEM_CODES)[number];

/** Server `field` values that map to a form field. */
const SERVER_FIELDS: ProfileField[] = [
  'givenName',
  'familyName',
  'publicDisplayName',
  'phone',
  'address',
  'birthDate',
];

/** The suffix of `profile.errors.<code>` for a problem, or `unknown`. */
function errorKey(error: unknown): string {
  const code = error instanceof ApiError ? (error.code as ProblemCode | undefined) : undefined;
  return code?.startsWith('profile.') ? code.slice('profile.'.length) : 'unknown';
}

export function ProfileScreen({ variant }: { variant: 'student' | 'admin' }) {
  const { t } = useTranslation();
  const toast = useToast();
  const [saved, setSaved] = useState<ProfileForm | null>(null);
  const [profile, setProfile] = useState<MyProfile | null>(null);
  const [etag, setEtag] = useState('');
  const [values, setValues] = useState<ProfileForm | null>(null);
  const [errors, setErrors] = useState<ProfileFormErrors>({});
  const [loadFailed, setLoadFailed] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState<{
    profile: MyProfile;
    etag: string;
    fields: ProfileField[];
  } | null>(null);
  const [emailDialog, setEmailDialog] = useState<{ email: string } | null>(null);
  const [emailNotice, setEmailNotice] = useState<string | null>(null);
  const language = useLanguage();
  const { timeZone } = usePublicStudio();
  const refs = useRef<Partial<Record<ProfileField, TextInput | null>>>({});

  usePublicPageLoading(!profile && !loadFailed);

  const adopt = useCallback((next: MyProfile, nextEtag: string) => {
    const form = formFromProfile(next);
    setProfile(next);
    setEtag(nextEtag);
    setSaved(form);
    setValues(form);
    setErrors({});
  }, []);

  useEffect(() => {
    let cancelled = false;
    profileClient()
      .getMyProfile()
      .then((read) => {
        if (!cancelled) adopt(read.profile, read.etag);
      })
      .catch(() => {
        if (!cancelled) setLoadFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [adopt]);

  /** Reload only the pending-change state, leaving the person's unsaved input alone. */
  const reloadPending = async () => {
    try {
      const read = await profileClient().getMyProfile();
      setProfile((current) =>
        current
          ? {
              ...current,
              pendingEmailChange: read.profile.pendingEmailChange,
              emailChangeAllowed: read.profile.emailChangeAllowed,
            }
          : read.profile,
      );
    } catch {
      // The pending line refreshes on the next load.
    }
  };

  const resendEmailChange = async (newEmail: string) => {
    setEmailNotice(null);
    try {
      await profileClient().requestEmailChange(newEmail);
      await reloadPending();
      setEmailNotice(t('emailChange.resent'));
    } catch (error) {
      if (error instanceof ApiError && error.code === 'auth.reauthentication_required') {
        if (Platform.OS === 'web') notifyReverificationRequired();
        else setEmailDialog({ email: newEmail });
      } else {
        setEmailNotice(t(`emailChange.errors.${emailChangeErrorKey(error)}`));
      }
    }
  };

  const cancelEmailChange = async () => {
    setEmailNotice(null);
    try {
      await profileClient().cancelEmailChange();
      await reloadPending();
      setEmailNotice(t('emailChange.cancelled'));
    } catch (error) {
      setEmailNotice(t(`emailChange.errors.${emailChangeErrorKey(error)}`));
    }
  };

  const focusFirst = (found: ProfileFormErrors) => {
    const first = FIELD_ORDER.find((key) => found[key]);
    if (first) setTimeout(() => refs.current[first]?.focus(), 0);
  };

  const save = async () => {
    if (!values || !saved || saving) return;
    const found = validateProfile(values, saved);
    setErrors(found);
    setFormError(null);
    if (Object.keys(found).length > 0) {
      focusFirst(found);
      return;
    }
    setSaving(true);
    try {
      const read = await profileClient().updateMyProfile(
        buildUpdate(values, saved, profile?.publicDisplayNameAllowed === true),
        etag,
      );
      adopt(read.profile, read.etag);
      void refreshSession();
      toast.show({ title: t('profile.saved'), tone: 'success' });
    } catch (error) {
      if (error instanceof ProfileVersionConflictError) {
        await openConflict(error);
      } else {
        const field = error instanceof ApiError ? (error.field as ProfileField) : undefined;
        const key = errorKey(error);
        if (field && SERVER_FIELDS.includes(field)) {
          const server = { [field]: key } as ProfileFormErrors;
          setErrors(server);
          focusFirst(server);
        } else {
          setFormError(key);
        }
      }
    } finally {
      setSaving(false);
    }
  };

  /** Fetch the stored profile and its new version, then ask what to do with the input. */
  const openConflict = async (error: ProfileVersionConflictError) => {
    try {
      const read = await profileClient().getMyProfile();
      setConflict({
        profile: read.profile,
        etag: read.etag,
        fields: differingFields(values as ProfileForm, formFromProfile(read.profile)),
      });
    } catch {
      setFormError(errorKey(error));
    }
  };

  if (!values || !saved || !profile) {
    const body = loadFailed ? (
      <Text role="alert" className="text-danger">
        {t('profile.errors.load')}
      </Text>
    ) : (
      <Text variant="muted">{t('profile.loading')}</Text>
    );
    return variant === 'admin' ? (
      <AdminPage title={t('profile.title')}>{body}</AdminPage>
    ) : (
      <StudentPage title={t('profile.title')}>{body}</StudentPage>
    );
  }

  const set = (key: keyof ProfileForm) => (text: string) => {
    setValues({ ...values, [key]: text });
    const field: ProfileField = ['line1', 'line2', 'postcode', 'city', 'country'].includes(key)
      ? 'address'
      : (key as ProfileField);
    if (errors[field]) setErrors({ ...errors, [field]: undefined });
  };
  const dirty = (Object.keys(values) as Array<keyof ProfileForm>).some(
    (key) => values[key] !== saved[key],
  );
  const err = (field: ProfileField) => {
    const code = errors[field];
    return code ? t(`profile.errors.${code}`) : undefined;
  };
  const reg = (field: ProfileField) => (node: TextInput | null) => {
    refs.current[field] = node;
  };
  const placeholder = t('profile.notProvided');
  const openDatePicker = () => {
    const latest = latestBirthDate();
    DateTimePickerAndroid.open({
      value: fromIsoDate(values.birthDate || latest),
      mode: 'date',
      maximumDate: fromIsoDate(latest),
      onChange: (event, date) => {
        if (event.type === 'set' && date) set('birthDate')(toLocalIsoDate(date));
      },
    });
  };
  const addressEmpty = ![
    values.line1,
    values.line2,
    values.postcode,
    values.city,
    values.country,
  ].some((v) => v !== '');

  const content = (
    <StudentStack>
      <FormSection title={t('profile.identity.title')}>
        <FormField
          label={t('profile.identity.email')}
          help={profile.emailChangeAllowed ? undefined : t('profile.identity.emailUnavailable')}
        >
          <View className="flex-row flex-wrap items-center gap-2">
            <Text testID="profile-email" className="min-h-11 py-2.5">
              {profile.email}
            </Text>
            {profile.emailChangeAllowed ? (
              <Button
                variant="link"
                size="touch"
                accessibilityLabel={t('profile.identity.changeEmail')}
                onPress={() => setEmailDialog({ email: '' })}
              >
                <Text>{t('profile.identity.changeEmail')}</Text>
              </Button>
            ) : null}
          </View>
        </FormField>
        {profile.pendingEmailChange ? (
          <View className="gap-1" testID="profile-pending-email">
            <Text numeric>
              {t('emailChange.pending', {
                email: profile.pendingEmailChange.newEmail,
                until: formatDateTime(profile.pendingEmailChange.expiresAt, language, timeZone),
              })}
            </Text>
            <View className="flex-row flex-wrap gap-2">
              <Button
                variant="outline"
                size="touch"
                onPress={() =>
                  void resendEmailChange(
                    (profile.pendingEmailChange as { newEmail: string }).newEmail,
                  )
                }
              >
                <Text>{t('emailChange.resend')}</Text>
              </Button>
              <Button variant="outline" size="touch" onPress={() => void cancelEmailChange()}>
                <Text>{t('emailChange.cancelChange')}</Text>
              </Button>
            </View>
          </View>
        ) : null}
        {emailNotice ? (
          <Text role="status" testID="profile-email-notice">
            {emailNotice}
          </Text>
        ) : null}
        <FormField label={t('profile.identity.givenName')} error={err('givenName')}>
          <Input
            ref={reg('givenName')}
            value={values.givenName}
            onChangeText={set('givenName')}
            autoComplete="given-name"
            accessibilityLabel={t('profile.identity.givenName')}
            aria-invalid={!!errors.givenName}
            className="h-11"
          />
        </FormField>
        <FormField
          label={t('profile.identity.familyName')}
          help={saved.familyName === '' ? t('profile.identity.splitHint') : undefined}
          error={err('familyName')}
        >
          <Input
            ref={reg('familyName')}
            value={values.familyName}
            onChangeText={set('familyName')}
            autoComplete="family-name"
            accessibilityLabel={t('profile.identity.familyName')}
            aria-invalid={!!errors.familyName}
            className="h-11"
          />
        </FormField>
        {profile.publicDisplayNameAllowed ? (
          <FormField
            label={t('profile.identity.publicDisplayName')}
            help={t('profile.identity.publicDisplayNameHint')}
            error={err('publicDisplayName')}
          >
            <Input
              ref={reg('publicDisplayName')}
              value={values.publicDisplayName}
              onChangeText={set('publicDisplayName')}
              accessibilityLabel={t('profile.identity.publicDisplayName')}
              aria-invalid={!!errors.publicDisplayName}
              className="h-11"
            />
          </FormField>
        ) : null}
      </FormSection>

      <FormSection title={t('profile.contact.title')} description={t('profile.purposeNote')}>
        <Button
          variant="link"
          size="touch"
          className="self-start"
          onPress={() => router.push('/legal/privacy')}
        >
          <Text>{t('profile.privacyLink')}</Text>
        </Button>
        <FormField label={t('profile.contact.phone')} error={err('phone')}>
          <Input
            ref={reg('phone')}
            value={values.phone}
            onChangeText={set('phone')}
            placeholder={placeholder}
            keyboardType="phone-pad"
            autoComplete="tel"
            accessibilityLabel={t('profile.contact.phone')}
            aria-invalid={!!errors.phone}
            className="h-11"
          />
        </FormField>
        <FormField label={t('profile.contact.line1')} error={err('address')}>
          <Input
            ref={reg('address')}
            value={values.line1}
            onChangeText={set('line1')}
            placeholder={placeholder}
            autoComplete="address-line1"
            accessibilityLabel={t('profile.contact.line1')}
            aria-invalid={!!errors.address}
            className="h-11"
          />
        </FormField>
        <FormField label={t('profile.contact.line2')}>
          <Input
            value={values.line2}
            onChangeText={set('line2')}
            placeholder={placeholder}
            autoComplete="address-line2"
            accessibilityLabel={t('profile.contact.line2')}
            className="h-11"
          />
        </FormField>
        <FormField label={t('profile.contact.postcode')}>
          <Input
            value={values.postcode}
            onChangeText={set('postcode')}
            placeholder={placeholder}
            autoComplete="postal-code"
            accessibilityLabel={t('profile.contact.postcode')}
            className="h-11"
          />
        </FormField>
        <FormField label={t('profile.contact.city')}>
          <Input
            value={values.city}
            onChangeText={set('city')}
            placeholder={placeholder}
            accessibilityLabel={t('profile.contact.city')}
            className="h-11"
          />
        </FormField>
        <FormField label={t('profile.contact.country')}>
          <Input
            value={values.country}
            onChangeText={set('country')}
            placeholder={placeholder}
            autoComplete="country"
            accessibilityLabel={t('profile.contact.country')}
            className="h-11"
          />
        </FormField>
        {addressEmpty ? null : (
          <Button
            variant="outline"
            size="touch"
            className="self-start"
            onPress={() =>
              setValues({ ...values, line1: '', line2: '', postcode: '', city: '', country: '' })
            }
          >
            <Text>{t('profile.contact.removeAddress')}</Text>
          </Button>
        )}
      </FormSection>

      <FormSection title={t('profile.birthDate.title')}>
        <FormField label={t('profile.birthDate.label')} error={err('birthDate')}>
          {Platform.OS === 'web' ? (
            createElement('input', {
              type: 'date',
              value: values.birthDate,
              'aria-label': t('profile.birthDate.label'),
              'aria-invalid': !!errors.birthDate,
              className:
                'border-input-border bg-surface text-ink h-11 w-full rounded-md border px-3 text-base',
              ref: (node: HTMLInputElement | null) => {
                refs.current.birthDate = node as unknown as TextInput | null;
              },
              onChange: (event: { target: { value: string } }) =>
                set('birthDate')(event.target.value),
            })
          ) : Platform.OS === 'android' ? (
            <View className="flex-row flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="touch"
                role="button"
                accessibilityLabel={t('profile.birthDate.label')}
                aria-invalid={!!errors.birthDate}
                onPress={openDatePicker}
              >
                <Text>{values.birthDate || t('profile.birthDate.choose')}</Text>
              </Button>
              {values.birthDate ? (
                <Button variant="link" size="touch" onPress={() => set('birthDate')('')}>
                  <Text>{t('profile.birthDate.clear')}</Text>
                </Button>
              ) : null}
            </View>
          ) : (
            <Input
              ref={reg('birthDate')}
              value={values.birthDate}
              onChangeText={set('birthDate')}
              placeholder="YYYY-MM-DD"
              keyboardType="numbers-and-punctuation"
              accessibilityLabel={t('profile.birthDate.label')}
              aria-invalid={!!errors.birthDate}
              className="h-11"
            />
          )}
        </FormField>
      </FormSection>

      {formError ? (
        <Text role="alert" className="text-danger" testID="profile-form-error">
          {t(`profile.errors.${formError}`)}
        </Text>
      ) : null}
      <Button
        className="self-start"
        size="touch"
        disabled={!dirty || saving}
        onPress={() => void save()}
        accessibilityLabel={t('profile.save')}
      >
        <Text>{t('profile.save')}</Text>
      </Button>
      {emailDialog ? (
        <EmailChangeDialog
          open
          initialEmail={emailDialog.email}
          onClose={() => setEmailDialog(null)}
          onRequested={() => void reloadPending()}
        />
      ) : null}
      <ConflictDialog
        open={conflict !== null}
        fields={conflict?.fields ?? []}
        onUseCurrent={() => {
          if (conflict) adopt(conflict.profile, conflict.etag);
          setConflict(null);
        }}
        onKeepEditing={() => {
          if (conflict) {
            // Keep the input, but measure it against the stored profile under its new version.
            setProfile(conflict.profile);
            setEtag(conflict.etag);
            setSaved(formFromProfile(conflict.profile));
          }
          setConflict(null);
        }}
      />
    </StudentStack>
  );

  return variant === 'admin' ? (
    <AdminPage title={t('profile.title')}>{content}</AdminPage>
  ) : (
    <StudentPage title={t('profile.title')}>{content}</StudentPage>
  );
}
