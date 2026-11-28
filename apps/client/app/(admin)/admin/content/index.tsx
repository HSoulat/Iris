import { Link, type Href } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import type { ContentPage, NewsPost, PageChanges } from '@iris/api-client';
import { ConfirmDestructive } from '../../../../src/features/admin/confirm-destructive';
import { NoEnglishBadge, useContentLanguages } from '../../../../src/features/admin/bilingual';
import { adminRoleOf } from '../../../../src/features/admin/menu';
import {
  PAGE_SIZE,
  SearchBox,
  StatusFilter,
  useStatusOptions,
  usePagedList,
} from '../../../../src/features/admin/paged-list';
import { AdminAlert, AdminPage } from '../../../../src/features/admin/page';
import { useSession } from '../../../../src/features/auth/current-user';
import { PresentationEditor } from '../../../../src/features/studio-profile/presentation-editor';
import { teacherClient } from '../../../../src/features/teacher/api';
import { RecordList, type RecordColumn } from '../../../../src/ui/record-list';
import { StatusBadge, type StatusTone } from '../../../../src/ui/status-badge';
import { Text } from '../../../../src/ui/text';

type ContentStatus = 'draft' | 'published' | 'archived';
type Removal = { kind: 'page' | 'news'; id: string; version: number; title: string } | null;
type Paged<T> = ReturnType<typeof usePagedList<T>>;

const TONES: Record<ContentStatus, StatusTone> = {
  draft: 'warning',
  published: 'success',
  archived: 'info',
};

/**
 * Custom pages and news (FR-002, US3/AC1), plus the owner's home presentation editor (FR-029,
 * T113). The page order is set here with the move buttons (the one place, T113). Professors see and change only their own
 * content; the owner sees everything and can unpublish any of it. Writing happens in the
 * editor screens (`pages/{id}`, `news/{id}`); this list publishes, unpublishes, reorders pages,
 * and removes. Removing archives the item so history stays explainable; the server enforces
 * every rule shown here. Both lists are searched and filtered by the server and paged by 50
 * (FR-028).
 */
export default function TeacherContentScreen() {
  const { t } = useTranslation();
  const session = useSession();
  const isOwner = session.status === 'signed-in' && adminRoleOf(session.user.roles) === 'owner';
  const showEnglish = useContentLanguages().includes('en');
  const [q, setQ] = useState<string | undefined>();
  const [status, setStatus] = useState<ContentStatus | ''>('');
  const query = useMemo(() => ({ q, status: status || undefined }), [q, status]);
  const pages = usePagedList<ContentPage>(
    useCallback(
      async (cursor, signal) =>
        teacherClient().listPages({ ...query, cursor, limit: PAGE_SIZE }, signal),
      [query],
    ),
  );
  const news = usePagedList<NewsPost>(
    useCallback(
      async (cursor, signal) =>
        teacherClient().listNews({ ...query, cursor, limit: PAGE_SIZE }, signal),
      [query],
    ),
  );
  const statusOptions = useStatusOptions(['draft', 'published', 'archived']);
  const [error, setError] = useState<string | null>(null);
  const [removal, setRemoval] = useState<Removal>(null);
  const reloadPages = pages.reload;
  const reloadNews = news.reload;
  const reload = useCallback(() => {
    reloadPages();
    reloadNews();
  }, [reloadPages, reloadNews]);

  // Archived items are only listed when asked for; pages follow their menu order.
  const visiblePages = useMemo(() => {
    const items = pages.state.status === 'ready' ? pages.state.items : [];
    return (status === 'archived' ? items : items.filter((i) => i.status !== 'archived')).sort(
      (a, b) => (a.navigationPosition ?? 0) - (b.navigationPosition ?? 0),
    );
  }, [pages.state, status]);
  const pagedPages: Paged<ContentPage> = useMemo(
    () =>
      pages.state.status === 'ready'
        ? { ...pages, state: { ...pages.state, items: visiblePages } }
        : pages,
    [pages, visiblePages],
  );
  const pagedNews: Paged<NewsPost> = useMemo(
    () =>
      news.state.status === 'ready' && status !== 'archived'
        ? {
            ...news,
            state: {
              ...news.state,
              items: news.state.items.filter((i) => i.status !== 'archived'),
            },
          }
        : news,
    [news, status],
  );

  const run = async <T,>(command: () => Promise<T>) => {
    setError(null);
    try {
      const result = await command();
      reload();
      return result;
    } catch {
      setError(t('admin.form.saveFailed'));
      return null;
    }
  };

  const confirmRemoval = async () => {
    const target = removal;
    setRemoval(null);
    if (!target) return;
    await run(async () => {
      const client = teacherClient();
      if (target.kind === 'page') {
        await client.updatePage(target.id, target.version, { status: 'archived' });
      } else {
        await client.updateNews(target.id, target.version, { status: 'archived' });
      }
      return true;
    });
  };

  /** Renumber the visible pages so the moved one swaps places with its neighbour. */
  const move = (index: number, offset: -1 | 1) => {
    const target = index + offset;
    if (target < 0 || target >= visiblePages.length) return;
    const ordered = [...visiblePages];
    [ordered[index], ordered[target]] = [ordered[target], ordered[index]];
    void run(async () => {
      const client = teacherClient();
      for (const [position, page] of ordered.entries()) {
        if ((page.navigationPosition ?? 0) !== position) {
          await client.updatePage(page.id, page.version, { navigationPosition: position });
        }
      }
      return true;
    });
  };

  const columns = <T extends ContentPage | NewsPost>(kind: 'pages' | 'news'): RecordColumn<T>[] => [
    {
      key: 'title',
      header: t('admin.contentEditor.columns.title'),
      render: (item) => (
        <View className="gap-1">
          <Text className="font-sans-semibold">{item.title.fr}</Text>
          {item.title.en ? <Text>{item.title.en}</Text> : null}
        </View>
      ),
    },
    {
      key: 'status',
      header: t('admin.list.status.label'),
      render: (item) => (
        <StatusBadge tone={TONES[item.status]} label={t(`admin.list.status.${item.status}`)} />
      ),
    },
    ...(showEnglish
      ? [
          {
            key: 'english',
            header: t('admin.content.english'),
            render: (item: T) => <NoEnglishBadge missing={!item.title.en || !item.body.en} />,
          },
        ]
      : []),
    {
      key: 'edit',
      header: t('admin.contentEditor.columns.edit'),
      render: (item) => (
        <Link
          href={`/admin/content/${kind}/${item.id}` as Href}
          className="text-primary"
          accessibilityLabel={t('admin.contentEditor.editItem', { title: item.title.fr })}
        >
          {t('admin.content.edit')}
        </Link>
      ),
    },
  ];

  const publishAction = (
    item: ContentPage | NewsPost,
    change: (status: 'draft' | 'published') => Promise<unknown>,
  ) =>
    item.status === 'published'
      ? {
          key: 'unpublish',
          label: t('admin.content.unpublish'),
          onPress: () => void run(() => change('draft')),
        }
      : {
          key: 'publish',
          label: t('admin.content.publish'),
          onPress: () => void run(() => change('published')),
        };

  return (
    <AdminPage title={t('admin.content.title')}>
      <AdminAlert message={error} />
      <View className="flex-row flex-wrap items-center gap-3">
        <Link href={'/admin/content/pages/new' as Href} className="text-primary">
          {t('admin.contentEditor.newPage')}
        </Link>
        <Link href={'/admin/content/news/new' as Href} className="text-primary">
          {t('admin.contentEditor.newNews')}
        </Link>
        {isOwner ? (
          <Link href={'/admin/content/media' as Href} className="text-primary">
            {t('admin.media.link')}
          </Link>
        ) : null}
      </View>
      <View className="flex-row flex-wrap gap-3">
        <SearchBox id="content-search" label={t('admin.content.search')} onSearch={setQ} />
        <StatusFilter
          id="content-status"
          label={t('admin.list.status.label')}
          value={status}
          options={statusOptions}
          onChange={(next) => setStatus(next as ContentStatus | '')}
        />
      </View>
      <Text variant="h2">{t('admin.content.pagesHeading')}</Text>
      <RecordList<ContentPage>
        paged={pagedPages}
        rowKey={(page) => page.id}
        rowName={(page) => page.title.fr}
        emptyTitle={t('admin.content.emptyPages')}
        errorKey="admin.content.loadError"
        columns={columns<ContentPage>('pages')}
        rowActions={(page) => {
          const index = visiblePages.indexOf(page);
          return [
            publishAction(page, (next) =>
              teacherClient().updatePage(page.id, page.version, { status: next } as PageChanges),
            ),
            ...(index > 0
              ? [{ key: 'up', label: t('admin.content.moveUp'), onPress: () => move(index, -1) }]
              : []),
            ...(index >= 0 && index < visiblePages.length - 1
              ? [{ key: 'down', label: t('admin.content.moveDown'), onPress: () => move(index, 1) }]
              : []),
            {
              key: 'remove',
              label: t('admin.content.remove'),
              destructive: true,
              onPress: () =>
                setRemoval({
                  kind: 'page',
                  id: page.id,
                  version: page.version,
                  title: page.title.fr,
                }),
            },
          ];
        }}
      />
      <Text variant="h2">{t('admin.content.newsHeading')}</Text>
      <RecordList<NewsPost>
        paged={pagedNews}
        rowKey={(post) => post.id}
        rowName={(post) => post.title.fr}
        emptyTitle={t('admin.content.emptyNews')}
        errorKey="admin.content.loadError"
        columns={columns<NewsPost>('news')}
        rowActions={(post) => [
          publishAction(post, (next) =>
            teacherClient().updateNews(post.id, post.version, { status: next }),
          ),
          {
            key: 'remove',
            label: t('admin.content.remove'),
            destructive: true,
            onPress: () =>
              setRemoval({
                kind: 'news',
                id: post.id,
                version: post.version,
                title: post.title.fr,
              }),
          },
        ]}
      />
      {isOwner ? (
        <View className="gap-4" role="region" aria-label={t('studioProfile.sections.presentation')}>
          <Text variant="h2">{t('studioProfile.sections.presentation')}</Text>
          <PresentationEditor />
        </View>
      ) : null}
      <ConfirmDestructive
        open={removal !== null}
        onOpenChange={(open) => !open && setRemoval(null)}
        title={t(
          removal?.kind === 'news'
            ? 'admin.content.removeNewsTitle'
            : 'admin.content.removePageTitle',
          { title: removal?.title ?? '' },
        )}
        consequences={[
          t(
            removal?.kind === 'news'
              ? 'admin.content.removeNewsEffect'
              : 'admin.content.removePageEffect',
          ),
          t('admin.content.removeKeepsHistory'),
        ]}
        confirmLabel={t('admin.content.removeConfirm')}
        onConfirm={confirmRemoval}
      />
    </AdminPage>
  );
}
