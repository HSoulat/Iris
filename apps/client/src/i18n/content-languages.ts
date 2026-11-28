/**
 * Which languages owner-written content is shown and edited in (FR-055): French only while the
 * studio has turned English off, otherwise both. Also the one fallback rule for bilingual owner
 * texts (FR-089a). Lives outside `features/admin` so the public screens and the language
 * switch can use it without pulling in the admin forms; `features/admin/bilingual` re-exports it.
 */
import { usePublishedAppearance } from '../features/appearance/published-appearance';
import type { Language } from './format';

export type ContentLanguages = readonly Language[];

const BOTH: ContentLanguages = ['fr', 'en'];
const FRENCH_ONLY: ContentLanguages = ['fr'];

/** Both languages while `secondaryLanguageEnabled` is absent or true, French only if false. */
export function useContentLanguages(): ContentLanguages {
  const { appearance } = usePublishedAppearance();
  return appearance?.secondaryLanguageEnabled === false ? FRENCH_ONLY : BOTH;
}

const filled = (value: string | null | undefined): value is string =>
  typeof value === 'string' && value.trim() !== '';

/**
 * The text to show for a bilingual owner text (FR-089a). With English on and the English value
 * empty, a field with a built-in default (`defaultText`) shows it and every other field shows
 * the French value. Returns `null` when nothing is left to show, so the caller applies its own
 * rule (home title: studio name; otherwise the text is not shown).
 */
export function resolveOwnerText(
  value: { fr: string; en?: string | null },
  defaultText: string | undefined,
  language: Language,
  languages: ContentLanguages = BOTH,
): string | null {
  if (language === 'en' && languages.includes('en')) {
    if (filled(value.en)) return value.en;
    if (defaultText !== undefined) return defaultText;
  }
  if (filled(value.fr)) return value.fr;
  return defaultText ?? null;
}
