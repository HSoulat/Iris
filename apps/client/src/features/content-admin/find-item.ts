import type { ContentPage, NewsPost } from '@iris/api-client';

import { PAGE_SIZE } from '../admin/paged-list';
import { teacherClient } from '../teacher/api';

/**
 * The admin API has no read-by-id for pages and news, so the editor pages through the same
 * lists the content screen shows (50 at a time) until it finds the item. The server decides
 * what the caller may see: a professor never gets another author's item.
 */
export type ContentKind = 'page' | 'news';

/** Set on items whose author's access ended; a professor may only read them (FR-031). */
export type AuthorAccess = { authorAccessEndedAt?: string | null };

export type EditableContent = (ContentPage | NewsPost) & AuthorAccess;

export async function findContentItem(
  kind: ContentKind,
  id: string,
  signal?: AbortSignal,
): Promise<EditableContent | null> {
  const client = teacherClient();
  let cursor: string | undefined;
  do {
    const query = { cursor, limit: PAGE_SIZE };
    const page =
      kind === 'page'
        ? await client.listPages(query, signal)
        : await client.listNews(query, signal);
    const found = (page.items as EditableContent[]).find((item) => item.id === id);
    if (found) return found;
    cursor = page.page?.nextCursor ?? undefined;
  } while (cursor);
  return null;
}
