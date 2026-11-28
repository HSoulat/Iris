/**
 * The page and news editor (feature 007, US6): one screen for `/admin/content/pages/{id}` and
 * `/admin/content/news/{id}`, where `new` creates. Titles and menu label are plain fields, the
 * body is the `RichTextEditor`. French is required and English optional; while English is off the
 * English fields are not shown and not sent (FR-056). A save carries the item's version; a stale
 * one keeps the text on screen and offers the latest version (FR-029). Publishing and
 * unpublishing change the item's status, so they apply to both languages at once.
 */
import { Link, router, useLocalSearchParams, type Href } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import { ApiError } from '@iris/api-client';

import { useContentLanguages } from '../../i18n/content-languages';
import { Button } from '../../ui/button';
import { Text } from '../../ui/text';
import { BilingualTextField } from '../admin/bilingual';
import { useUnsavedChangesGuard } from '../admin/form';
import { AdminAlert, AdminCard, AdminPage, TextField } from '../admin/page';
import { adminRoleOf } from '../admin/menu';
import { useSession } from '../auth/current-user';
import { RichText } from '../public-catalog/rich-text';
import { teacherClient } from '../teacher/api';
import { LoadingSkeleton, ErrorState } from '../../ui/states';
import { htmlToMarkdown, normalizeHtml } from '../rich-text/convert';
import { RichTextEditor, richTextIssues, type RichTextValue } from '../rich-text/editor';
import { findContentItem, type ContentKind, type EditableContent } from './find-item';

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const LIST = '/admin/content';

type Values = {
  slug: string;
  title: string;
  titleEn: string;
  navigationLabel: string;
  navigationLabelEn: string;
  body: RichTextValue;
};
type Errors = Partial<Record<'slug' | 'title' | 'body', string>>;
type Status = 'draft' | 'published' | 'archived';

const EMPTY: Values = {
  slug: '',
  title: '',
  titleEn: '',
  navigationLabel: '',
  navigationLabelEn: '',
  body: { fr: '', en: '' },
};

function valuesOf(item: EditableContent): Values {
  const page = 'slug' in item ? item : null;
  return {
    slug: page?.slug ?? '',
    title: item.title.fr,
    titleEn: item.title.en ?? '',
    navigationLabel: page?.navigationLabel?.fr ?? '',
    navigationLabelEn: page?.navigationLabel?.en ?? '',
    body: { fr: item.body.fr, en: item.body.en ?? '' },
  };
}

function sameValues(a: Values, b: Values): boolean {
  return (
    a.slug === b.slug &&
    a.title === b.title &&
    a.titleEn === b.titleEn &&
    a.navigationLabel === b.navigationLabel &&
    a.navigationLabelEn === b.navigationLabelEn &&
    normalizeHtml(a.body.fr) === normalizeHtml(b.body.fr) &&
    normalizeHtml(a.body.en) === normalizeHtml(b.body.en)
  );
}

type Loaded =
  | { status: 'loading' }
  | { status: 'error'; error: unknown }
  | { status: 'missing' }
  | { status: 'ready'; item: EditableContent | null };

export function ContentEditorScreen({ kind }: { kind: ContentKind }) {
  const { id } = useLocalSearchParams<{ id: string }>();
  const creating = id === 'new';
  const [loaded, setLoaded] = useState<Loaded>(
    creating ? { status: 'ready', item: null } : { status: 'loading' },
  );
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (creating) {
      setLoaded({ status: 'ready', item: null });
      return;
    }
    const abort = new AbortController();
    setLoaded({ status: 'loading' });
    findContentItem(kind, id, abort.signal).then(
      (item) =>
        !abort.signal.aborted &&
        setLoaded(item ? { status: 'ready', item } : { status: 'missing' }),
      (error: unknown) => !abort.signal.aborted && setLoaded({ status: 'error', error }),
    );
    return () => abort.abort();
  }, [kind, id, creating, attempt]);

  const { t } = useTranslation();
  const title = creating
    ? t(kind === 'page' ? 'admin.contentEditor.newPage' : 'admin.contentEditor.newNews')
    : t(kind === 'page' ? 'admin.content.editPage' : 'admin.contentEditor.editNews');

  return (
    <AdminPage title={title}>
      <Link href={LIST as Href} className="text-primary self-start">
        {t('admin.contentEditor.back')}
      </Link>
      {loaded.status === 'loading' ? <LoadingSkeleton count={2} shape="card" /> : null}
      {loaded.status === 'error' ? (
        <ErrorState
          error={loaded.error}
          onRetry={() => setAttempt((n) => n + 1)}
          messageKey="admin.content.loadError"
        />
      ) : null}
      {loaded.status === 'missing' ? <Text>{t('admin.contentEditor.missing')}</Text> : null}
      {loaded.status === 'ready' ? (
        <EditorForm kind={kind} item={loaded.item} reloadLatest={() => findContentItem(kind, id)} />
      ) : null}
    </AdminPage>
  );
}

function EditorForm({
  kind,
  item,
  reloadLatest,
}: {
  kind: ContentKind;
  item: EditableContent | null;
  reloadLatest: () => Promise<EditableContent | null>;
}) {
  const { t } = useTranslation();
  const session = useSession();
  const role = session.status === 'signed-in' ? adminRoleOf(session.user.roles) : null;
  const english = useContentLanguages().includes('en');
  const initial = useMemo(() => (item ? valuesOf(item) : EMPTY), [item]);
  const [saved, setSaved] = useState<Values>(initial);
  const [values, setValues] = useState<Values>(initial);
  const [version, setVersion] = useState(item?.version ?? 0);
  const [status, setStatus] = useState<Status>(item?.status ?? 'draft');
  const [errors, setErrors] = useState<Errors>({});
  const [message, setMessage] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [conflict, setConflict] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const dirty = !sameValues(values, saved);
  const guard = useUnsavedChangesGuard(dirty);

  const set = <K extends keyof Values>(key: K, value: Values[K]) => {
    setValues((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: undefined }));
  };

  if (item && role !== 'owner' && item.authorAccessEndedAt) {
    return (
      <AdminCard>
        <Text role="status">{t('admin.contentEditor.readOnly')}</Text>
        <Text className="font-sans-semibold">{item.title.fr}</Text>
        {item.title.en ? <Text>{item.title.en}</Text> : null}
        <RichText value={item.body} />
      </AdminCard>
    );
  }

  const validate = (): boolean => {
    const next: Errors = {};
    if (kind === 'page' && !SLUG.test(values.slug.trim())) {
      next.slug = t('admin.content.slugInvalid');
    }
    if (!values.title.trim()) next.title = t('admin.form.required');
    if (!htmlToMarkdown(values.body.fr).trim()) next.body = t('admin.form.required');
    setErrors(next);
    if (Object.keys(next).length > 0) return false;
    const issues = richTextIssues({ fr: values.body.fr, en: english ? values.body.en : '' });
    if (issues.invalidLink) {
      setMessage(t('richText.errors.link', { url: issues.invalidLink }));
      return false;
    }
    if (issues.imageAltMissing) {
      setMessage(t('richText.errors.imageAlt'));
      return false;
    }
    return true;
  };

  /** Only the fields that exist for the languages on; an emptied English value clears (null). */
  const payload = (next: Status) => {
    const emptyEn = !htmlToMarkdown(values.body.en).trim();
    const creating = item === null;
    const clearable = (text: string) => (text.trim() ? text.trim() : creating ? undefined : null);
    const english_ = english
      ? {
          titleEn: clearable(values.titleEn),
          bodyEn: emptyEn ? (creating ? undefined : null) : values.body.en,
          ...(kind === 'page' ? { navigationLabelEn: clearable(values.navigationLabelEn) } : {}),
        }
      : {};
    const fields = {
      title: values.title.trim(),
      body: values.body.fr,
      ...(kind === 'page'
        ? {
            slug: values.slug.trim(),
            navigationLabel: values.navigationLabel.trim() || (creating ? undefined : null),
          }
        : {}),
      ...english_,
    };
    const defined = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
    return { ...defined, status: next };
  };

  const fail = (error: unknown) => {
    if (error instanceof ApiError && error.code === 'content_version_conflict') {
      setConflict(error);
      return;
    }
    if (error instanceof ApiError && error.status === 403) {
      setMessage(t('admin.contentEditor.forbidden'));
    } else if (error instanceof ApiError && error.code === 'media_not_allowed') {
      setMessage(t('studioProfile.errors.media_not_allowed'));
    } else if (
      error instanceof ApiError &&
      ['rich_text.map_invalid', 'rich_text.map_mismatch', 'rich_text.map_not_allowed'].includes(
        error.code ?? '',
      )
    ) {
      setMessage(t(`mapBlock.errors.${error.code!.slice('rich_text.'.length)}`));
    } else if (error instanceof ApiError && error.code === 'link_scheme_not_allowed') {
      setMessage(t('admin.contentEditor.linkRefused'));
    } else {
      setMessage(t('admin.form.saveFailed'));
    }
  };

  const save = async (next: Status) => {
    setMessage(null);
    setNotice(null);
    setConflict(null);
    if (!validate()) return;
    setBusy(true);
    try {
      const body = payload(next);
      const client = teacherClient();
      if (item === null) {
        if (kind === 'page') await client.createPage(body as never);
        else await client.createNews(body as never);
        guard.release();
        router.replace(LIST as Href);
        return;
      }
      const result =
        kind === 'page'
          ? await client.updatePage(item.id, version, body as never)
          : await client.updateNews(item.id, version, body as never);
      setVersion(typeof result?.version === 'number' ? result.version : version + 1);
      setStatus(next);
      setSaved(values);
      setNotice(t('admin.contentEditor.saved'));
    } catch (error: unknown) {
      fail(error);
    } finally {
      setBusy(false);
    }
  };

  const loadLatest = async () => {
    try {
      const latest = await reloadLatest();
      if (!latest) return;
      const next = valuesOf(latest);
      setValues(next);
      setSaved(next);
      setVersion(latest.version);
      setStatus(latest.status);
      setConflict(null);
      setMessage(null);
    } catch (error: unknown) {
      fail(error);
    }
  };

  const published = status === 'published';
  const field = (key: 'title' | 'navigation') =>
    key === 'title'
      ? t(kind === 'page' ? 'admin.content.pageTitle' : 'admin.content.newsTitle')
      : t('admin.content.navigationLabel');

  return (
    <AdminCard>
      <AdminAlert message={message} />
      {notice ? <Text role="status">{notice}</Text> : null}
      {kind === 'page' ? (
        <TextField
          id="page-address"
          label={t('admin.content.pageAddress')}
          autoCapitalize="none"
          placeholder="about-the-studio"
          value={values.slug}
          onChangeText={(value) => set('slug', value)}
          error={errors.slug}
        />
      ) : null}
      {english ? <Text variant="muted">{t('admin.content.englishHint')}</Text> : null}
      <BilingualTextField
        id="content-title"
        label={field('title')}
        fr={values.title}
        en={values.titleEn}
        onChangeFr={(value) => set('title', value)}
        onChangeEn={(value) => set('titleEn', value)}
        errorFr={errors.title}
      />
      {kind === 'page' ? (
        <BilingualTextField
          id="content-nav"
          label={field('navigation')}
          fr={values.navigationLabel}
          en={values.navigationLabelEn}
          onChangeFr={(value) => set('navigationLabel', value)}
          onChangeEn={(value) => set('navigationLabelEn', value)}
        />
      ) : null}
      <RichTextEditor
        value={values.body}
        onChange={(next) => set('body', next)}
        savedValue={saved.body}
        conflict={conflict}
        onLoadLatest={loadLatest}
        guard={false}
        allowMap={kind === 'page'}
      />
      {errors.body ? (
        <Text role="alert" className="text-danger">
          {errors.body}
        </Text>
      ) : null}
      <View className="flex-row flex-wrap gap-2">
        {published ? (
          <>
            <Button variant="outline" disabled={busy} onPress={() => save('published')}>
              <Text>{t('admin.contentEditor.saveChanges')}</Text>
            </Button>
            <Button disabled={busy} onPress={() => save('draft')}>
              <Text>{t('admin.content.unpublish')}</Text>
            </Button>
          </>
        ) : (
          <>
            <Button variant="outline" disabled={busy} onPress={() => save(status)}>
              <Text>{t('admin.content.saveDraft')}</Text>
            </Button>
            <Button disabled={busy} onPress={() => save('published')}>
              <Text>{t('admin.content.publish')}</Text>
            </Button>
          </>
        )}
      </View>
    </AdminCard>
  );
}
