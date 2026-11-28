/**
 * The owner's presentation editor (FR-029, US6): tagline, introduction, hero image, and
 * practical information, French and English side by side with French required. Edits go to a
 * shared draft with `If-Match`; visitors see nothing until "Publish". The introduction is a
 * `RichTextEditor` (T095). A stale version (`412 content_version_conflict`) stops saving and the
 * editor's conflict panel says who changed it and when; the unsaved edits stay in the form until
 * the owner copies them or confirms "Load latest version" (FR-029, FR-082a). The optional main title (feature 007, FR-092) is edited next to the tagline.
 */
import type { Media, Presentation, PresentationInput } from '@iris/api-client';
import { ApiError } from '@iris/api-client';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import { ErrorState, LoadingSkeleton } from '../../ui/states';
import { Text } from '../../ui/text';
import { RichTextEditor, richTextIssues } from '../rich-text/editor';
import { htmlToMarkdown } from '../rich-text/convert';
import { usePublicStudio } from '../public-catalog/studio-context';
import { presentationClient } from './api';
import { BilingualField } from './bilingual-field';
import { ImageUpload } from './image-upload';
import { DraftPreview } from './preview';
import { isVersionConflict, problemField, problemMessage } from './problem-messages';

interface Form {
  homeTitle: { fr: string; en: string };
  tagline: { fr: string; en: string };
  introduction: { fr: string; en: string };
  address: string;
  phone: string;
  email: string;
  directions: { fr: string; en: string };
  openingNotes: { fr: string; en: string };
}

function formOf(p: Presentation): Form {
  return {
    homeTitle: { fr: p.homeTitle ?? '', en: p.homeTitleEn ?? '' },
    tagline: { fr: p.tagline.fr, en: p.tagline.en ?? '' },
    introduction: { fr: p.introduction.fr, en: p.introduction.en ?? '' },
    address: p.practicalInfo.address ?? '',
    phone: p.practicalInfo.phone ?? '',
    email: p.practicalInfo.email ?? '',
    directions: { fr: p.practicalInfo.directions.fr, en: p.practicalInfo.directions.en ?? '' },
    openingNotes: {
      fr: p.practicalInfo.openingNotes.fr,
      en: p.practicalInfo.openingNotes.en ?? '',
    },
  };
}

function inputOf(form: Form): PresentationInput {
  return {
    homeTitle: form.homeTitle.fr.trim() || null,
    homeTitleEn: form.homeTitle.en.trim() || null,
    tagline: form.tagline,
    introduction: { fr: form.introduction.fr, en: form.introduction.en },
    practicalInfo: {
      address: form.address,
      phone: form.phone,
      email: form.email,
      directions: form.directions,
      openingNotes: form.openingNotes,
    },
  };
}

/** The presentation as the form currently reads, for the preview. */
export function previewOf(base: Presentation, form: Form): Presentation {
  const optional = (value: string) => value.trim() || undefined;
  return {
    ...base,
    homeTitle: optional(form.homeTitle.fr) ?? null,
    homeTitleEn: optional(form.homeTitle.en) ?? null,
    tagline: { fr: form.tagline.fr, en: optional(form.tagline.en) ?? null },
    introduction: { fr: form.introduction.fr, en: form.introduction.en || null },
    practicalInfo: {
      address: optional(form.address),
      phone: optional(form.phone),
      email: optional(form.email),
      directions: { fr: form.directions.fr, en: optional(form.directions.en) ?? null },
      openingNotes: { fr: form.openingNotes.fr, en: optional(form.openingNotes.en) ?? null },
    },
  };
}

export function PresentationEditor() {
  const { t } = useTranslation();
  const { studio } = usePublicStudio();
  const [draft, setDraft] = useState<Presentation | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [conflict, setConflict] = useState<ApiError | null>(null);
  const [titleError, setTitleError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [required, setRequired] = useState<{ tagline?: string; introduction?: string }>({});
  const [showPreview, setShowPreview] = useState(false);

  const load = useCallback(async () => {
    setLoadFailed(false);
    setConflict(null);
    setTitleError(null);
    setError(null);
    try {
      const loaded = await presentationClient().getDraftPresentation();
      setDraft(loaded);
      setForm(formOf(loaded));
    } catch {
      setLoadFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (loadFailed) return <ErrorState onRetry={() => void load()} />;
  if (!draft || !form) return <LoadingSkeleton count={3} shape="card" />;

  const fail = (failure: unknown) => {
    if (isVersionConflict(failure) && failure instanceof ApiError) setConflict(failure);
    else if (problemField(failure) === 'homeTitle')
      setTitleError(t('studioProfile.homeTitle.tooLong'));
    else setError(problemMessage(failure, t));
  };

  const validate = (): boolean => {
    const next = {
      tagline: form.tagline.fr.trim() ? undefined : t('studioProfile.errors.frenchRequired'),
      introduction: htmlToMarkdown(form.introduction.fr).trim()
        ? undefined
        : t('studioProfile.errors.frenchRequired'),
    };
    setRequired(next);
    const issues = richTextIssues(form.introduction);
    const refused = issues.invalidLink
      ? t('richText.errors.link', { url: issues.invalidLink })
      : issues.imageAltMissing
        ? t('richText.errors.imageAlt')
        : null;
    setError(refused);
    return !next.tagline && !next.introduction && !refused;
  };

  /** Save the form to the draft; resolves the saved draft, or null when it was refused. */
  const save = async (input: PresentationInput = inputOf(form)): Promise<Presentation | null> => {
    setError(null);
    setTitleError(null);
    setNotice(null);
    try {
      const saved = await presentationClient().saveDraftPresentation(input, draft.version);
      setDraft(saved);
      return saved;
    } catch (failure: unknown) {
      fail(failure);
      return null;
    }
  };

  const saveDraft = async () => {
    if (!validate()) return;
    setBusy(true);
    if (await save()) setNotice(t('studioProfile.presentation.saved'));
    setBusy(false);
  };

  const publish = async () => {
    if (!validate()) return;
    setBusy(true);
    if (await save()) {
      try {
        setDraft(await presentationClient().publishPresentation());
        setNotice(t('studioProfile.presentation.published'));
      } catch (failure: unknown) {
        fail(failure);
      }
    }
    setBusy(false);
  };

  const attachHero = async (media: Media | null) => {
    const saved = await save({ heroMediaId: media?.id ?? null });
    if (saved) setNotice(t('studioProfile.presentation.saved'));
    else throw new Error('hero');
  };

  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm({ ...form, [key]: value });

  return (
    <View className="gap-6">
      <BilingualField
        id="sp-home-title"
        label={t('studioProfile.homeTitle.label')}
        fr={form.homeTitle.fr}
        en={form.homeTitle.en}
        frRequired={false}
        maxLength={80}
        placeholder={studio?.name}
        error={titleError}
        onChange={(value) => set('homeTitle', value)}
      />
      {form.homeTitle.fr.trim() === '' ? (
        <Text variant="muted">{t('studioProfile.homeTitle.hint')}</Text>
      ) : null}
      <BilingualField
        id="sp-tagline"
        label={t('studioProfile.presentation.tagline')}
        fr={form.tagline.fr}
        en={form.tagline.en}
        maxLength={140}
        error={required.tagline}
        onChange={(value) => set('tagline', value)}
      />
      <View className="gap-2">
        <Text className="font-sans-semibold">{t('studioProfile.presentation.introduction')}</Text>
        <RichTextEditor
          testID="intro-editor"
          value={form.introduction}
          onChange={(value) => set('introduction', value)}
          savedValue={{ fr: draft.introduction.fr, en: draft.introduction.en ?? '' }}
          conflict={conflict}
          onLoadLatest={load}
        />
        {required.introduction ? (
          <Text role="alert" className="text-danger">
            {required.introduction}
          </Text>
        ) : null}
      </View>

      <ImageUpload
        id="sp-hero"
        title={t('studioProfile.presentation.hero')}
        image={draft.heroImage}
        onUploaded={(media) => attachHero(media)}
        onRemove={() => attachHero(null).catch(() => undefined)}
      />

      <View className="gap-4">
        <Text variant="h3">{t('studioProfile.presentation.practical')}</Text>
        <View className="gap-3 md:flex-row">
          {(
            [
              ['address', 'studioProfile.presentation.address'],
              ['phone', 'studioProfile.presentation.phone'],
              ['email', 'studioProfile.presentation.email'],
            ] as const
          ).map(([key, label]) => (
            <View key={key} className="gap-2 md:flex-1">
              <Label nativeID={`sp-${key}`}>{t(label)}</Label>
              <Input
                aria-labelledby={`sp-${key}`}
                maxLength={500}
                value={form[key]}
                onChangeText={(value) => set(key, value)}
              />
            </View>
          ))}
        </View>
        <BilingualField
          id="sp-directions"
          label={t('studioProfile.presentation.directions')}
          fr={form.directions.fr}
          en={form.directions.en}
          frRequired={false}
          multiline
          maxLength={500}
          onChange={(value) => set('directions', value)}
        />
        <BilingualField
          id="sp-opening"
          label={t('studioProfile.presentation.openingNotes')}
          fr={form.openingNotes.fr}
          en={form.openingNotes.en}
          frRequired={false}
          multiline
          maxLength={500}
          onChange={(value) => set('openingNotes', value)}
        />
      </View>

      {error ? (
        <Text role="alert" className="text-danger">
          {error}
        </Text>
      ) : null}
      {notice ? <Text role="status">{notice}</Text> : null}
      <View className="flex-row flex-wrap gap-2">
        <Button
          variant="outline"
          disabled={busy || Boolean(conflict)}
          onPress={() => void saveDraft()}
        >
          <Text>{t('studioProfile.presentation.saveDraft')}</Text>
        </Button>
        <Button variant="outline" onPress={() => setShowPreview((value) => !value)}>
          <Text>
            {showPreview
              ? t('studioProfile.presentation.hidePreview')
              : t('studioProfile.presentation.preview')}
          </Text>
        </Button>
        <Button disabled={busy || Boolean(conflict)} onPress={() => void publish()}>
          <Text>{t('studioProfile.presentation.publish')}</Text>
        </Button>
      </View>
      {showPreview ? <DraftPreview presentation={previewOf(draft, form)} /> : null}
    </View>
  );
}
