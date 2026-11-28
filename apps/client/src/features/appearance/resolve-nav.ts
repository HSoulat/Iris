/**
 * Public navigation from the published appearance (feature 005, FR-012, FR-019).
 *
 * The server already resolves the menu against the published pages and returns visible
 * entries only, in the owner's order. Without a published appearance (not loaded, or the
 * request failed) the order is feature 002's: Home, Schedule, Teachers, News, then the
 * published information pages in their navigation order.
 */
import type {
  ContentPage,
  FixedMenuKey,
  LocalizedText,
  PublishedAppearance,
} from '@iris/api-client';

/**
 * `customLabel` is the owner's label for the entry (feature 007), absent or null for the
 * default. A page's `label` is its own title; an external entry's `label` is its only label.
 */
export type NavEntry =
  | { kind: 'fixed'; key: FixedMenuKey; customLabel?: LocalizedText | null }
  | {
      kind: 'page';
      key: string;
      slug: string;
      label: LocalizedText;
      customLabel?: LocalizedText | null;
    }
  | { kind: 'external'; key: string; url: string; label: LocalizedText | null };

const FIXED: readonly FixedMenuKey[] = ['home', 'schedule', 'teachers', 'news', 'pricing'];

function pageLabel(page: ContentPage): LocalizedText {
  return page.navigationLabel?.fr ? page.navigationLabel : page.title;
}

/** The header and phone-menu entries, in order. */
export function resolveNav(
  appearance: PublishedAppearance | null,
  pages: ContentPage[],
): NavEntry[] {
  if (!appearance) {
    return [
      ...FIXED.map((key) => ({ kind: 'fixed', key }) as const),
      ...pages.map(
        (page) =>
          ({
            kind: 'page',
            key: `page:${page.id}`,
            slug: page.slug,
            label: pageLabel(page),
          }) as const,
      ),
    ];
  }
  const entries: NavEntry[] = [];
  for (const entry of appearance.menu) {
    if (!entry.visible) continue;
    if (entry.kind === 'page' && entry.page) {
      entries.push({
        kind: 'page',
        key: `page:${entry.id}`,
        slug: entry.page.slug,
        label: entry.page.label,
        customLabel: entry.label ?? null,
      });
    } else if (entry.kind === 'route' && (FIXED as readonly string[]).includes(entry.id)) {
      entries.push({
        kind: 'fixed',
        key: entry.id as FixedMenuKey,
        customLabel: entry.label ?? null,
      });
    } else if (entry.kind === 'external' && entry.url) {
      entries.push({
        kind: 'external',
        key: `external:${entry.id}`,
        url: entry.url,
        label: entry.label ?? null,
      });
    }
  }
  return entries;
}

/** The footer's information pages: menu order, hidden pages left out (FR-012). */
export function footerPages(
  appearance: PublishedAppearance | null,
  pages: ContentPage[],
): ContentPage[] {
  if (!appearance) return pages;
  const byId = new Map(pages.map((page) => [page.id, page]));
  const ordered: ContentPage[] = [];
  for (const entry of appearance.menu) {
    if (!entry.visible || entry.kind !== 'page' || !entry.page) continue;
    const page = byId.get(entry.page.id);
    if (page) ordered.push(page);
  }
  return ordered;
}

/** Room kept for the header's "More" trigger when links overflow. */
export const MORE_WIDTH = 96;

/** How many links fit in `available` px, leaving room for "More" when some do not. */
export function fitCount(widths: number[], available: number, moreWidth = MORE_WIDTH): number {
  const total = widths.reduce((sum, width) => sum + width, 0);
  if (total <= available) return widths.length;
  let used = 0;
  for (let index = 0; index < widths.length; index += 1) {
    if (used + widths[index] > available - moreWidth) return index;
    used += widths[index];
  }
  return widths.length;
}
