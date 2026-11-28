import type { ClassSession, PublicCatalogClient } from '@iris/api-client';

/** All classes starting in `[from, to)`, read page by page (shared by schedule and teachers). */
export async function loadWeek(
  client: PublicCatalogClient,
  from: string,
  to: string,
  signal: AbortSignal,
) {
  const items: ClassSession[] = [];
  let cursor: string | undefined;
  do {
    const page = await client.getClasses({ from, to, limit: 100, cursor }, signal);
    items.push(...page.items);
    cursor = page.page.nextCursor ?? undefined;
  } while (cursor);
  return items;
}
