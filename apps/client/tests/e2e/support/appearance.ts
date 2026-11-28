import { expect, type Page } from '@playwright/test';

import { csrfToken } from '../fixtures/sign-in-as';

/**
 * Feature 005 e2e helpers: drive the owner's appearance API directly (to set up or reset the
 * one shared studio appearance) and read the colours a page actually renders.
 *
 * The studio has a single appearance, so suites that publish must not run concurrently with
 * each other: run `appearance.spec.ts` and `themed-public.spec.ts` with `--workers=1`.
 *
 * Specs that publish put the owner's own appearance back when they finish (feature 010 T189):
 * they call `snapshotPublishedAppearance` in `beforeAll`, before the first write, and
 * `restoreAppearance` in `afterAll` (which Playwright runs even after a failed test). They must
 * not end with `publishIrisDefault`, which would wipe the owner's footer, home sections, menu and
 * brand images on a shared studio. `publishIrisDefault` stays for a spec that needs the Iris
 * default as its starting point.
 */

export const IRIS_LIGHT_PRIMARY = '#243329';
export const OCEAN_LIGHT_PRIMARY = '#1f5f7a';
// `practical_info` is retired from the home page (footer-only, feature 010 T090) but the API still
// requires every key once (`validate_home_sections`), so it stays in the saved list.
const SECTIONS = ['upcoming_classes', 'teachers', 'news', 'practical_info'] as const;

type MenuEntry = {
  kind: 'route' | 'page' | 'external';
  id: string;
  visible: boolean;
  locked: boolean;
  url?: string;
  label?: { fr: string; en?: string | null } | null;
  page?: { slug: string; label: { fr: string } };
};
/** A menu entry as the API accepts it (feature 007). */
export type MenuInput = Pick<MenuEntry, 'kind' | 'id' | 'visible' | 'url' | 'label'>;
type BrandImage = { id: string; width: number; height: number } | null;
type Editor = {
  draft: {
    version: number;
    palette:
      | { kind: 'preset'; presetId: string }
      | { kind: 'custom'; main: string; accent: string };
    menu: MenuEntry[];
    homeSections: { key: string; visible: boolean }[];
    tokens: ThemeTokens;
    announcement: unknown;
    footer: unknown;
    secondaryColor: string | null;
    colorIntensity: string;
    headerColor: string;
    footerColor: string;
    logo: BrandImage;
    icon: BrandImage;
  };
  published: { version: number } | null;
  hasUnpublishedChanges: boolean;
  hasPrevious: boolean;
};
export type ThemeTokens = { light: Record<string, string>; dark: Record<string, string> };

function writeHeaders(page: Page, version: number): Record<string, string> {
  return { 'If-Match': `"${version}"`, 'X-CSRF-Token': csrfToken(page) };
}

export async function getEditor(page: Page): Promise<Editor> {
  const response = await page.request.get('/api/v1/admin/appearance');
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()) as Editor;
}

/** Save a draft through the API; unspecified parts keep the current draft's values. */
export async function saveDraft(
  page: Page,
  input: {
    palette?:
      | { kind: 'preset'; presetId: string }
      | { kind: 'custom'; main: string; accent: string };
    menu?: MenuInput[];
    homeSections?: { key: string; visible: boolean }[];
    /** Left out, the studio applies Balanced. */
    colorIntensity?: 'subtle' | 'balanced' | 'vivid';
  },
): Promise<Editor> {
  const editor = await getEditor(page);
  const response = await page.request.put('/api/v1/admin/appearance/draft', {
    headers: writeHeaders(page, editor.draft.version),
    data: {
      palette: input.palette ?? { kind: 'preset', presetId: 'iris' },
      menu:
        input.menu ??
        editor.draft.menu.map(({ kind, id, visible, url, label }) => ({
          kind,
          id,
          visible,
          url,
          label,
        })),
      homeSections: input.homeSections ?? editor.draft.homeSections,
      ...(input.colorIntensity && { colorIntensity: input.colorIntensity }),
    },
  });
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()) as Editor;
}

export async function publish(page: Page): Promise<void> {
  const editor = await getEditor(page);
  const response = await page.request.post('/api/v1/admin/appearance/publish', {
    headers: writeHeaders(page, editor.draft.version),
  });
  expect(response.status(), await response.text()).toBe(200);
}

/** Reset the draft to the Iris default and publish it, so the next suite starts clean. */
export async function publishIrisDefault(page: Page): Promise<void> {
  const editor = await getEditor(page);
  const reset = await page.request.post('/api/v1/admin/appearance/draft/restore-default', {
    headers: writeHeaders(page, editor.draft.version),
  });
  expect(reset.status(), await reset.text()).toBe(200);
  await publish(page);
}

type StoredImage = { body: Buffer; contentType: string } | null;
export type AppearanceSnapshot = {
  editor: Editor;
  logo: StoredImage;
  icon: StoredImage;
};

async function readImage(page: Page, image: BrandImage): Promise<StoredImage> {
  if (!image) return null;
  const response = await page.request.get(`/api/v1/admin/appearance/assets/${image.id}/default`);
  expect(response.status()).toBe(200);
  return { body: await response.body(), contentType: response.headers()['content-type'] ?? '' };
}

/**
 * Remember the owner's appearance before a spec writes anything. The editor shows the draft, which
 * equals the published appearance unless `hasUnpublishedChanges` is set (then the published values
 * cannot be read back and `restoreAppearance` restores the draft only). The logo and icon bytes
 * are read too, because uploads cannot be restored by id.
 */
export async function snapshotPublishedAppearance(page: Page): Promise<AppearanceSnapshot> {
  const editor = await getEditor(page);
  return {
    editor,
    logo: await readImage(page, editor.draft.logo),
    icon: await readImage(page, editor.draft.icon),
  };
}

async function putImage(
  page: Page,
  kind: 'logo' | 'icon',
  wanted: StoredImage,
  current: BrandImage,
): Promise<void> {
  // Re-upload the snapshot's image (a new asset id, same picture), or clear one the spec added.
  if (!wanted && !current) return;
  const editor = await getEditor(page);
  const url = `/api/v1/admin/appearance/draft/${kind}`;
  const headers = writeHeaders(page, editor.draft.version);
  const response = wanted
    ? await page.request.post(url, {
        headers: { ...headers, 'Content-Type': wanted.contentType },
        data: wanted.body,
      })
    : await page.request.delete(url, { headers });
  expect(response.status(), await response.text()).toBe(200);
}

/**
 * Put the snapshot back: the brand images that restore-default or a test removed or replaced, then
 * the draft values (palette, menu, home sections, announcement, footer, colour settings), then
 * publish. Only the draft is restored when the owner had unpublished changes at snapshot time.
 * A studio that never published keeps the appearance the spec published (it cannot be unpublished).
 */
export async function restoreAppearance(page: Page, snapshot: AppearanceSnapshot): Promise<void> {
  const wanted = snapshot.editor.draft;
  let current = await getEditor(page);
  await putImage(page, 'logo', snapshot.logo, current.draft.logo);
  current = await getEditor(page);
  await putImage(page, 'icon', snapshot.icon, current.draft.icon);
  current = await getEditor(page);
  const response = await page.request.put('/api/v1/admin/appearance/draft', {
    headers: writeHeaders(page, current.draft.version),
    data: {
      palette: wanted.palette,
      menu: wanted.menu.map(({ kind, id, visible, url, label }) => ({
        kind,
        id,
        visible,
        url,
        label,
      })),
      homeSections: wanted.homeSections,
      announcement: wanted.announcement,
      footer: wanted.footer,
      secondaryColor: wanted.secondaryColor,
      colorIntensity: wanted.colorIntensity,
      headerColor: wanted.headerColor,
      footerColor: wanted.footerColor,
    },
  });
  expect(response.status(), await response.text()).toBe(200);
  if (snapshot.editor.published && !snapshot.editor.hasUnpublishedChanges) await publish(page);
}

export type ColourSettings = {
  secondaryColor?: string | null;
  colorIntensity?: 'subtle' | 'balanced' | 'vivid';
  headerColor?: 'neutral' | 'main' | 'accent' | 'secondary';
  footerColor?: 'neutral' | 'main' | 'accent' | 'secondary';
};

/** Feature 007: save a custom palette and colour settings; other draft parts keep their values. */
export async function saveColourDraft(
  page: Page,
  main: string,
  accent: string,
  colours: ColourSettings,
): Promise<void> {
  const editor = await getEditor(page);
  const response = await page.request.put('/api/v1/admin/appearance/draft', {
    headers: writeHeaders(page, editor.draft.version),
    // `menu` and `homeSections` are required on every save; resend the draft's own.
    data: {
      palette: { kind: 'custom', main, accent },
      menu: editor.draft.menu.map(({ kind, id, visible, url, label }) => ({
        kind,
        id,
        visible,
        url,
        label,
      })),
      homeSections: editor.draft.homeSections,
      ...colours,
    },
  });
  expect(response.status(), await response.text()).toBe(200);
}

/** Publish without asserting success; returns the status and the parsed problem or body. */
export async function tryPublish(page: Page): Promise<{
  status: number;
  body: { code?: string; items: unknown[]; suggestions: Record<string, string> };
}> {
  const editor = await getEditor(page);
  const response = await page.request.post('/api/v1/admin/appearance/publish', {
    headers: writeHeaders(page, editor.draft.version),
  });
  return { status: response.status(), body: await response.json() };
}

/** The `--color-<name>` value in effect on `<html>`, lowercased. */
export async function colourVariable(page: Page, name: string): Promise<string> {
  return page.evaluate(
    (variable) =>
      getComputedStyle(document.documentElement).getPropertyValue(variable).trim().toLowerCase(),
    `--color-${name}`,
  );
}

/** Whether some element on the page paints its background with this `#rrggbb` colour. */
export async function someBackgroundIs(page: Page, hex: string): Promise<boolean> {
  return page.evaluate((target) => {
    const value = Number.parseInt(target.slice(1), 16);
    const wanted = `rgb(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255})`;
    return Array.from(document.querySelectorAll('*')).some(
      (node) => getComputedStyle(node).backgroundColor === wanted,
    );
  }, hex.toLowerCase());
}

export async function publishedTokens(page: Page): Promise<ThemeTokens> {
  const response = await page.request.get('/api/v1/appearance');
  expect(response.status()).toBe(200);
  return ((await response.json()) as { tokens: ThemeTokens }).tokens;
}

/** The `--color-primary` value in effect on `<html>` (or on `selector`), lowercased. */
export async function primaryColour(page: Page, selector = 'html'): Promise<string> {
  return page.evaluate(
    (target) =>
      getComputedStyle(document.querySelector(target) ?? document.documentElement)
        .getPropertyValue('--color-primary')
        .trim()
        .toLowerCase(),
    selector,
  );
}

export function defaultSections(): { key: string; visible: boolean }[] {
  return SECTIONS.map((key) => ({ key, visible: true }));
}
