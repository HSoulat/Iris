/**
 * The studio's website appearance (feature 005): the published appearance every client
 * applies, and the owner's Appearance editor.
 *
 * Contract: the appearance paths of contracts/openapi.yaml (feature 005). The draft is
 * shared by every owner; each write sends `If-Match` with the draft version, and a stale one is
 * refused with `412 appearance.version_conflict` (exposed as `ApiError.code`).
 */
import type { LocalizedText } from './localized';
import { ApiError, problemDetails, type ColorSuggestions } from './public-catalog';
import { createRequester, type StudentAuth } from './student';

export const TOKEN_NAMES = [
  'surface',
  'card',
  'ink',
  'muted',
  'primary',
  'on-primary',
  'accent',
  'success',
  'warning',
  'danger',
  'divider',
  'input-border',
  'ring',
] as const;
export type TokenName = (typeof TOKEN_NAMES)[number];
export type Tokens = Record<TokenName, string>;

/** Feature 007 colour roles (same names and order as `ROLE_NAMES` in studio's palette.py). */
export const ROLE_NAMES = [
  'secondary',
  'on-secondary',
  'primary-soft',
  'accent-soft',
  'secondary-soft',
  'header-bg',
  'header-ink',
  'footer-bg',
  'footer-ink',
  'page-header-bg',
  'section-bg',
  'card-highlight',
  'menu-icon',
  'badge-info-bg',
  'badge-info-ink',
  'badge-success-bg',
  'badge-success-ink',
  'badge-warning-bg',
  'badge-warning-ink',
  'badge-danger-bg',
  'badge-danger-ink',
] as const;
export type RoleName = (typeof ROLE_NAMES)[number];
export type RoleTokens = Record<RoleName, string>;
/** The 13 tokens, plus the role tokens the studio serves since feature 007. */
export interface ThemeTokens {
  light: Tokens & Partial<RoleTokens>;
  dark: Tokens & Partial<RoleTokens>;
}

export type PresetId = 'iris' | 'ocean' | 'terracotta' | 'lavender' | 'slate';
export type PaletteInput =
  | { kind: 'preset'; presetId: PresetId }
  | { kind: 'custom'; main: string; accent: string };

export interface ContrastCheck {
  /** For example `light.primary.on_surface` (4.5:1) or `light.ring.boundary_on_card` (3:1). */
  id: string;
  theme: 'light' | 'dark';
  foreground: string;
  background: string;
  ratio: number;
  required: 3 | 4.5;
  passes: boolean;
}

export interface PaletteResult {
  palette: PaletteInput;
  main: string;
  accent: string;
  tokens: ThemeTokens;
  checks: ContrastCheck[];
  passes: boolean;
  /** Nearest compliant shade for each entered colour taking part in a failing check. */
  suggestions: ColorSuggestions;
}

/** Fixed destinations of the menu (`kind: 'route'` entries). */
export type FixedMenuKey = 'home' | 'schedule' | 'teachers' | 'news' | 'pricing';
export type MenuEntryKind = 'route' | 'page' | 'external';

/**
 * A menu entry as saved (feature 007; replaces 005's `{key, visible}`). `id` is the route name
 * for `route`, a page uuid for `page`, and a client-chosen uuid for `external`. `url` (https:,
 * mailto:, or tel:, at most 500 characters) is required for `external`. `label` (at most 24
 * characters per language) overrides the default; null keeps it.
 */
export interface MenuEntryInput {
  kind: MenuEntryKind;
  id: string;
  visible: boolean;
  url?: string;
  label?: LocalizedText | null;
}
export interface MenuEntry {
  kind: MenuEntryKind;
  id: string;
  visible: boolean;
  /** Home and Schedule: always visible. */
  locked: boolean;
  /** External entries only. */
  url?: string;
  /** Custom label; null or absent = default label. */
  label?: LocalizedText | null;
  page?: { id: string; slug: string; label: LocalizedText };
}

export type ColorIntensity = 'subtle' | 'balanced' | 'vivid';
export type ColorRole = 'neutral' | 'main' | 'accent' | 'secondary';

/** Footer link (feature 007). */
export type Link =
  | { kind: 'page'; pageId: string }
  | { kind: 'route'; route: FixedMenuKey }
  | { kind: 'external'; url: string; label: LocalizedText };

/** Announcement bar; `text` at most 140 characters per language. */
export interface Announcement {
  text: LocalizedText;
  /** `https://` or a site path. */
  url?: string | null;
  /** Studio-local dates (`YYYY-MM-DD`). */
  startsOn?: string | null;
  endsOn?: string | null;
}

export type SocialNetwork =
  | 'instagram'
  | 'facebook'
  | 'youtube'
  | 'tiktok'
  | 'linkedin'
  | 'whatsapp';

export interface FooterColumn {
  title: LocalizedText;
  links: Link[];
}

export interface Footer {
  /** Sanitised rich text; at most 2,000 characters of HTML per language. */
  text?: LocalizedText | null;
  columns?: FooterColumn[];
  /** `enabled` absent means shown; the public read leaves out `enabled: false` (010 T103). */
  social?: Array<{ network: SocialNetwork; url: string; enabled?: boolean }>;
  showAddress?: boolean;
  showContact?: boolean;
  showHours?: boolean;
}

/** The 007 colour settings shared by the draft, its input, and the published appearance. */
export interface ColorSettings {
  /** Null = derived from the main and accent colours. */
  secondaryColor?: string | null;
  colorIntensity?: ColorIntensity;
  headerColor?: ColorRole;
  footerColor?: ColorRole;
}

export const HOME_SECTION_KEYS = [
  'next_class',
  'upcoming_classes',
  'teachers',
  'pricing',
  'news',
  'practical_info',
] as const;
export type HomeSectionKey = (typeof HOME_SECTION_KEYS)[number];
export interface HomeSection {
  key: HomeSectionKey;
  visible: boolean;
  /**
   * Number of classes the home page lists (feature 010, T099). Only `upcoming_classes` carries
   * it: an integer from 1 to 12, absent means 5 (`DEFAULT_HOME_CLASS_COUNT`).
   */
  count?: number;
}

export const DEFAULT_HOME_CLASS_COUNT = 5;
export const MAX_HOME_CLASS_COUNT = 12;

export interface BrandImage {
  id: string;
  width: number;
  height: number;
}

export interface Appearance extends ColorSettings {
  announcement?: Announcement | null;
  footer?: Footer | null;
  palette: PaletteInput;
  main: string;
  accent: string;
  tokens: ThemeTokens;
  contrastPasses: boolean;
  checks: ContrastCheck[];
  /** Every resolved entry, hidden ones included. */
  menu: MenuEntry[];
  homeSections: HomeSection[];
  logo: BrandImage | null;
  icon: BrandImage | null;
  version: number;
}

export interface PublishedAppearance extends ColorSettings {
  /** Feature 007: the studio's current name. */
  studioName?: string;
  /** Feature 007: current setting; takes effect on save, not on publish. */
  secondaryLanguageEnabled?: boolean;
  announcement?: Announcement | null;
  footer?: Footer | null;
  /** Nothing has been published: the Iris default. */
  isDefault: boolean;
  /** 0 when nothing is published. */
  version: number;
  tokens: ThemeTokens;
  /** Visible entries only, in published order. */
  menu: MenuEntry[];
  /** Visible sections only, in published order. */
  homeSections: HomeSection[];
  logo: BrandImage | null;
  hasIcon: boolean;
}

export interface PresetPalette {
  id: PresetId;
  name: LocalizedText;
  main: string;
  accent: string;
  /** Feature 007 (FR-100): choosing the palette sets this secondary colour. */
  secondary: string;
}

export interface AppearanceEditor {
  draft: Appearance;
  published: { version: number; publishedAt: string; publishedBy: string } | null;
  hasUnpublishedChanges: boolean;
  hasPrevious: boolean;
  presets: PresetPalette[];
}

export interface AppearanceDraftInput extends ColorSettings {
  palette: PaletteInput;
  menu: MenuEntryInput[];
  homeSections: HomeSection[];
  announcement?: Announcement | null;
  footer?: Footer | null;
}

export type AppearanceProblemCode =
  | 'appearance.version_conflict'
  | 'appearance.color_invalid'
  | 'appearance.preset_unknown'
  | 'appearance.contrast_failed'
  | 'appearance.menu_invalid'
  | 'locked_entry'
  | 'link_scheme_not_allowed'
  | 'label_too_long'
  | 'too_many_items'
  | 'announcement_dates_invalid'
  | 'appearance.home_sections_invalid'
  | 'appearance.no_previous'
  | 'appearance.image_too_large'
  | 'appearance.image_type'
  | 'appearance.image_dimensions'
  | 'appearance.audit_unavailable';

export const APPEARANCE_PROBLEM_CODES: readonly AppearanceProblemCode[] = [
  'appearance.version_conflict',
  'appearance.color_invalid',
  'appearance.preset_unknown',
  'appearance.contrast_failed',
  'appearance.menu_invalid',
  'locked_entry',
  'link_scheme_not_allowed',
  'label_too_long',
  'too_many_items',
  'announcement_dates_invalid',
  'appearance.home_sections_invalid',
  'appearance.no_previous',
  'appearance.image_too_large',
  'appearance.image_type',
  'appearance.image_dimensions',
  'appearance.audit_unavailable',
];

export type BrandImageKind = 'logo' | 'icon';
export type BrandImageVariant = 'default' | 'small';

function apiUrl(baseUrl: string, path: string): string {
  const root = new URL(baseUrl);
  const basePath = root.pathname.replace(/\/+$/, '');
  return new URL(`${basePath}/api/v1${path}`, root.origin).toString();
}

/** Absolute URL of a logo or icon used by the published appearance (immutable). */
export function publishedAssetUrl(
  baseUrl: string,
  assetId: string,
  variant: BrandImageVariant = 'default',
) {
  return apiUrl(baseUrl, `/appearance/assets/${encodeURIComponent(assetId)}/${variant}`);
}

/** Absolute URL of any stored logo or icon, for the owner's draft preview (not cached). */
export function adminAssetUrl(
  baseUrl: string,
  assetId: string,
  variant: BrandImageVariant = 'default',
) {
  return apiUrl(baseUrl, `/admin/appearance/assets/${encodeURIComponent(assetId)}/${variant}`);
}

/**
 * The published appearance, revalidated on every call (`cache: 'no-cache'`, FR-027).
 * Needs no session; drafts never appear here.
 */
export async function getPublishedAppearance(
  baseUrl: string,
  signal?: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<PublishedAppearance> {
  const response = await fetcher(apiUrl(baseUrl, '/appearance'), {
    headers: { Accept: 'application/json' },
    cache: 'no-cache',
    signal,
  });
  if (!response.ok) {
    let details = {};
    try {
      details = problemDetails((await response.json()) as Record<string, unknown>);
    } catch {
      // Keep the status when the body is not JSON.
    }
    throw new ApiError(`Request failed (${response.status}).`, response.status, details);
  }
  return (await response.json()) as PublishedAppearance;
}

function etagVersion(response: Response, fallback: number): number {
  const value = Number((response.headers.get('ETag') ?? '').replace(/^W\//, '').replace(/"/g, ''));
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

/** The owner's Appearance editor. The server enforces every permission (owner only). */
export function createAppearanceClient(
  baseUrl: string,
  auth: StudentAuth,
  fetcher: typeof fetch = fetch,
) {
  const { send, json } = createRequester(baseUrl, auth, fetcher);
  const ifMatch = (version: number) => `"${version}"`;
  const editor = async (response: Response) => {
    const body = await json<AppearanceEditor>(response);
    return { editor: body, version: etagVersion(response, body.draft.version) };
  };
  const draftAction = async (action: string, version: number) =>
    editor(await send('POST', `/admin/appearance/draft/${action}`, { ifMatch: ifMatch(version) }));

  return {
    getAppearanceEditor: async (signal?: AbortSignal) =>
      editor(await send('GET', '/admin/appearance', { signal })),
    /** The palette plus, optionally, the 007 colour settings; with them the checks cover the roles. */
    previewAppearancePalette: async (
      input: PaletteInput,
      colours: ColorSettings = {},
      signal?: AbortSignal,
    ) =>
      json<PaletteResult>(
        await send('POST', '/admin/appearance/palette-preview', {
          body: { ...input, ...colours },
          signal,
        }),
      ),
    saveAppearanceDraft: async (input: AppearanceDraftInput, version: number) =>
      editor(
        await send('PUT', '/admin/appearance/draft', { body: input, ifMatch: ifMatch(version) }),
      ),
    publishAppearance: async (version: number) =>
      editor(await send('POST', '/admin/appearance/publish', { ifMatch: ifMatch(version) })),
    discardAppearanceDraft: (version: number) => draftAction('discard', version),
    restoreDefaultAppearance: (version: number) => draftAction('restore-default', version),
    restorePreviousAppearance: (version: number) => draftAction('restore-previous', version),
    /** Upload the raw image file (PNG, JPEG, or WebP) as the request body. */
    uploadBrandImage: async (kind: BrandImageKind, file: Blob, version: number) =>
      editor(
        await send('POST', `/admin/appearance/draft/${kind}`, {
          rawBody: file,
          ifMatch: ifMatch(version),
        }),
      ),
    removeBrandImage: async (kind: BrandImageKind, version: number) =>
      editor(
        await send('DELETE', `/admin/appearance/draft/${kind}`, { ifMatch: ifMatch(version) }),
      ),
  };
}

export type AppearanceClient = ReturnType<typeof createAppearanceClient>;
