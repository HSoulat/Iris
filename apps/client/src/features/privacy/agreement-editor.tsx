/**
 * The owner's end-user agreement editor (FR-063): French and English terms and privacy notice
 * side by side, saved as a shared draft with an `ETag`/`If-Match` pair, then published as a new
 * immutable version. A save that lost to another owner's edit (412) offers to load the latest
 * draft or to keep the typed text over it; nothing is overwritten silently.
 */
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import {
  ApiError,
  type AgreementDraftRead,
  type AgreementVersion,
  type PrivacyClient,
} from '@iris/api-client';

import { Button } from '../../ui/button';
import { FormActions, FormSection } from '../../ui/form-section';
import { LoadingSkeleton } from '../../ui/states';
import { Text } from '../../ui/text';
import { BilingualTextField } from '../admin/bilingual';
import { ConfirmDestructive } from '../admin/confirm-destructive';
import { useAdminForm } from '../admin/form';
import { AdminAlert, AdminPage } from '../admin/page';
import { adminPrivacyClient } from './api';
import { privacyProblemMessage } from './problem-messages';

type Form = {
  termsFr: string;
  termsEn: string;
  privacyFr: string;
  privacyEn: string;
};

export function toForm(draft: AgreementVersion): Form {
  return {
    termsFr: draft.terms?.fr ?? '',
    termsEn: draft.terms?.en ?? '',
    privacyFr: draft.privacy?.fr ?? '',
    privacyEn: draft.privacy?.en ?? '',
  };
}

export function isStale(error: unknown): boolean {
  return (
    error instanceof ApiError && (error.status === 412 || error.code === 'agreement.draft_stale')
  );
}

export function AgreementEditor({ client = adminPrivacyClient }: { client?: () => PrivacyClient }) {
  const { t } = useTranslation();
  const [read, setRead] = useState<AgreementDraftRead | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    client()
      .getAgreementDraft()
      .then(setRead, (caught: unknown) => setError(privacyProblemMessage(caught, t)));
  }, [client, t]);
  if (!read) {
    return (
      <AdminPage title={t('privacy.editor.title')}>
        {error ? <AdminAlert message={error} /> : <LoadingSkeleton rows={4} shape="row" />}
      </AdminPage>
    );
  }
  return <EditorForm initial={read} client={client} />;
}

function EditorForm({
  initial,
  client,
}: {
  initial: AgreementDraftRead;
  client: () => PrivacyClient;
}) {
  const { t } = useTranslation();
  const [etag, setEtag] = useState(initial.etag);
  const [version, setVersion] = useState(initial.draft.version);
  const [stale, setStale] = useState(false);
  const [saved, setSaved] = useState(false);
  const [published, setPublished] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);

  const validate = useCallback(
    (values: Form) => {
      const errors: Partial<Record<keyof Form, string>> = {};
      if (!values.termsFr.trim()) errors.termsFr = t('privacy.editor.frRequired');
      if (!values.privacyFr.trim()) errors.privacyFr = t('privacy.editor.frRequired');
      return errors;
    },
    [t],
  );
  const onSubmit = useCallback(
    async (values: Form) => {
      setSaved(false);
      try {
        const next = await client().saveAgreementDraft(
          {
            terms: { fr: values.termsFr, en: values.termsEn.trim() ? values.termsEn : null },
            privacy: {
              fr: values.privacyFr,
              en: values.privacyEn.trim() ? values.privacyEn : null,
            },
          },
          etag,
        );
        setEtag(next.etag);
        setVersion(next.draft.version);
        setStale(false);
        setSaved(true);
      } catch (caught: unknown) {
        if (isStale(caught)) setStale(true);
        throw new Error(privacyProblemMessage(caught, t), { cause: caught });
      }
    },
    [client, etag, t],
  );
  const form = useAdminForm<Form>({
    draftKey: '/admin/settings/agreement',
    initial: toForm(initial.draft),
    validate,
    onSubmit,
  });

  /** Take the other owner's latest draft, dropping what was typed here. */
  const loadLatest = async () => {
    try {
      const latest = await client().getAgreementDraft();
      setEtag(latest.etag);
      setVersion(latest.draft.version);
      form.reset(toForm(latest.draft));
      setStale(false);
    } catch (caught: unknown) {
      setProblem(privacyProblemMessage(caught, t));
    }
  };
  /** Keep the typed text and only refresh the `ETag`, so the next save replaces the latest draft. */
  const keepMine = async () => {
    try {
      setEtag((await client().getAgreementDraft()).etag);
      setStale(false);
    } catch (caught: unknown) {
      setProblem(privacyProblemMessage(caught, t));
    }
  };

  const publish = async () => {
    setConfirming(false);
    setProblem(null);
    try {
      const result = await client().publishAgreement();
      setPublished(result.version);
    } catch (caught: unknown) {
      setProblem(privacyProblemMessage(caught, t));
    }
  };

  const { values, errors, setValue, blur } = form;
  return (
    <AdminPage title={t('privacy.editor.title')}>
      <Text className="text-muted">{t('privacy.editor.intro', { version })}</Text>
      {form.draftRestored ? (
        <View role="status" className="gap-2">
          <Text>{t('admin.form.draftRestored')}</Text>
          <Button variant="outline" className="self-start" onPress={() => form.reset()}>
            <Text>{t('admin.form.discardDraft')}</Text>
          </Button>
        </View>
      ) : null}
      {stale ? (
        <View role="alert" className="gap-2" testID="stale-draft">
          <Text className="text-danger">{t('privacy.editor.stale')}</Text>
          <View className="flex-row flex-wrap gap-3">
            <Button variant="outline" onPress={() => void loadLatest()}>
              <Text>{t('privacy.editor.loadLatest')}</Text>
            </Button>
            <Button variant="outline" onPress={() => void keepMine()}>
              <Text>{t('privacy.editor.keepMine')}</Text>
            </Button>
          </View>
        </View>
      ) : null}
      <AdminAlert message={form.submitError && !stale ? form.submitError : problem} />
      <FormSection title={t('legal.termsTitle')}>
        <BilingualTextField
          id="agreement-terms"
          label={t('legal.termsTitle')}
          multiline
          fr={values.termsFr}
          en={values.termsEn}
          onChangeFr={(value) => setValue('termsFr', value)}
          onChangeEn={(value) => setValue('termsEn', value)}
          onBlurFr={() => blur('termsFr')}
          errorFr={errors.termsFr}
        />
      </FormSection>
      <FormSection title={t('legal.privacyTitle')}>
        <BilingualTextField
          id="agreement-privacy"
          label={t('legal.privacyTitle')}
          multiline
          fr={values.privacyFr}
          en={values.privacyEn}
          onChangeFr={(value) => setValue('privacyFr', value)}
          onChangeEn={(value) => setValue('privacyEn', value)}
          onBlurFr={() => blur('privacyFr')}
          errorFr={errors.privacyFr}
        />
      </FormSection>
      <FormActions
        onSave={() => void form.submit()}
        onCancel={() => form.reset()}
        saving={form.submitting || stale}
        saveLabel={t('privacy.editor.save')}
        cancelLabel={t('rework.admin.common.discardChanges')}
      />
      {saved && !form.dirty ? <Text role="status">{t('privacy.editor.saved')}</Text> : null}
      {published !== null ? (
        <Text role="status">{t('privacy.editor.published', { version: published })}</Text>
      ) : null}
      <FormSection
        title={t('privacy.editor.publish')}
        description={form.dirty ? t('privacy.editor.saveFirst') : undefined}
      >
        <Button
          variant="outline"
          className="self-start"
          disabled={form.dirty || stale}
          onPress={() => setConfirming(true)}
        >
          <Text>{t('privacy.editor.publish')}</Text>
        </Button>
      </FormSection>
      <ConfirmDestructive
        open={confirming}
        onOpenChange={setConfirming}
        title={t('privacy.editor.publishTitle')}
        consequences={[
          t('privacy.editor.consequenceImmutable'),
          t('privacy.editor.consequenceAccept'),
        ]}
        confirmLabel={t('privacy.editor.publish')}
        onConfirm={publish}
      />
    </AdminPage>
  );
}
