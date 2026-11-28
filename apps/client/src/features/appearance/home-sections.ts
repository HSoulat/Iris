/**
 * Home-page section order (feature 005, FR-025). The hero and introduction are not listed:
 * they always come first. Section visibility is independent of menu visibility.
 */
import {
  DEFAULT_HOME_CLASS_COUNT,
  HOME_SECTION_KEYS,
  type HomeSectionKey,
  type PublishedAppearance,
} from '@iris/api-client';

/** Visible home sections in display order: the published ones, or feature 002's default. */
export function homeSectionOrder(appearance: PublishedAppearance | null): HomeSectionKey[] {
  if (!appearance) return [...HOME_SECTION_KEYS];
  return appearance.homeSections.filter((section) => section.visible).map((section) => section.key);
}

/** How many classes the home page lists: the owner's `count` on `upcoming_classes`, else 5. */
export function homeClassCount(appearance: PublishedAppearance | null): number {
  const count = appearance?.homeSections.find((s) => s.key === 'upcoming_classes')?.count;
  return count ?? DEFAULT_HOME_CLASS_COUNT;
}
