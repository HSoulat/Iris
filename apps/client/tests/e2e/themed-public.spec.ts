import { type Browser, type Page } from '@playwright/test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { expect, refreshCsrfToken, reverifyIfNeeded, signInAs, test } from './fixtures/sign-in-as';
import {
  IRIS_LIGHT_PRIMARY,
  OCEAN_LIGHT_PRIMARY,
  primaryColour,
  publish,
  publishedTokens,
  publishIrisDefault,
  restoreAppearance,
  snapshotPublishedAppearance,
  type AppearanceSnapshot,
  saveColourDraft,
  saveDraft,
  type ThemeTokens,
} from './support/appearance';
import { expectNoAxeViolations } from './support/axe';
import { contrast, hexToRgb, parseRgb, type Rgb } from './support/colour';
import { scheduleClassIds } from './support/schedule-links';
import { inBothThemes, THEMES } from './support/themes';

// Feature 005 US1 (T032): the public site in a published palette. It needs the deployed stack
// (one origin for the app and /api/v1/appearance.css) and test sign-in to publish, and it
// changes the studio's one appearance: run with --workers=1 (support/appearance.ts).
test.skip(!process.env.PLAYWRIGHT_BASE_URL, 'requires a deployed stack with test sign-in');
test.describe.configure({ mode: 'serial' });

let ocean: ThemeTokens;

async function asOwner(browser: Browser, body: (page: Page) => Promise<void>): Promise<void> {
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    await signInAs(page, 'owner');
    // The loaded app rotates the CSRF token; writes with the stored one get 401 (T171).
    await refreshCsrfToken(page);
    await reverifyIfNeeded(page);
    await body(page);
  } finally {
    await context.close();
  }
}

// The owner's appearance is kept and put back (T189).
let snapshot: AppearanceSnapshot | undefined;

test.beforeAll(async ({ browser }) => {
  await asOwner(browser, async (page) => {
    snapshot = await snapshotPublishedAppearance(page);
    await saveDraft(page, { palette: { kind: 'preset', presetId: 'ocean' } });
    await publish(page);
    ocean = await publishedTokens(page);
  });
  expect(ocean.light.primary).toBe(OCEAN_LIGHT_PRIMARY);
});

test.afterAll(async ({ browser }) => {
  const saved = snapshot;
  if (saved) await asOwner(browser, (page) => restoreAppearance(page, saved));
});

/** Store the visitor's appearance choice before any script runs, as the settings screen does. */
async function storeAppearance(page: Page, choice: 'light' | 'dark' | 'system'): Promise<void> {
  await page.addInitScript((value) => {
    try {
      localStorage.setItem('iris.appearance', value);
    } catch {
      // Private mode: the default (Automatic) applies.
    }
  }, choice);
}

test('the published colours are in place before first paint (AS4, SC-005)', async ({ page }) => {
  await storeAppearance(page, 'light');
  // Registered before navigation: reads the colour at DOMContentLoaded, before the bundle renders.
  await page.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      (window as unknown as { __primaryAtDcl: string }).__primaryAtDcl = getComputedStyle(
        document.documentElement,
      )
        .getPropertyValue('--color-primary')
        .trim()
        .toLowerCase();
    });
  });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const atDcl = await page.waitForFunction(
    () => (window as unknown as { __primaryAtDcl?: string }).__primaryAtDcl,
  );
  expect(await atDcl.jsonValue()).toBe(OCEAN_LIGHT_PRIMARY);
  await page.waitForLoadState('load');
  expect(await primaryColour(page)).toBe(OCEAN_LIGHT_PRIMARY);
  expect(await primaryColour(page)).not.toBe(IRIS_LIGHT_PRIMARY);
});

for (const scheme of THEMES) {
  test.describe(`selectors with the device in ${scheme}`, () => {
    test.use({ colorScheme: scheme });
    for (const choice of ['light', 'dark', 'system'] as const) {
      test(`stored appearance "${choice}"`, async ({ page }) => {
        await storeAppearance(page, choice);
        await page.goto('/');
        const theme = choice === 'system' ? scheme : choice;
        await expect.poll(() => primaryColour(page)).toBe(ocean[theme].primary);
        expect(await primaryColour(page)).toBe(ocean[theme].primary);
      });
    }
  });
}

test('printing keeps the light Iris colours (AS5, FR-009)', async ({ page }) => {
  await storeAppearance(page, 'dark');
  await page.goto('/');
  await page.emulateMedia({ media: 'print' });
  expect(await primaryColour(page)).toBe(IRIS_LIGHT_PRIMARY);
  await page.emulateMedia({ media: 'screen' });
  expect(await primaryColour(page)).toBe(ocean.dark.primary);
});

test('forced colours keep the feature 002 behaviour (AS5, FR-009)', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await page.goto('/');
  await expect(page.getByRole('banner')).toBeVisible();
  const shadow = await page
    .getByRole('banner')
    .evaluate((node) => getComputedStyle(node).boxShadow);
  expect(shadow).toBe('none');
});

for (const theme of THEMES) {
  test.describe(`contrast in the published palette [${theme}] (SC-003)`, () => {
    test.use({ colorScheme: theme });

    test('public pages', async ({ page }) => {
      for (const path of ['/', '/schedule']) {
        await page.goto(path);
        await expect(page.getByRole('main')).toBeVisible();
        await expectNoAxeViolations(page);
      }
      const [classId] = await scheduleClassIds(page, 5_000);
      if (classId) {
        await page.goto(`/classes/${classId}`);
        await expect(page).toHaveURL(/\/classes\//);
        await expectNoAxeViolations(page);
      }
    });

    test('booking and My bookings', async ({ page }) => {
      await signInAs(page, 'student1');
      await page.goto('/bookings');
      await expect(page.getByRole('main')).toBeVisible();
      await expectNoAxeViolations(page);
      await page.goto('/schedule');
      const [classId] = await scheduleClassIds(page, 5_000);
      test.skip(!classId, 'No published class');
      await page.goto(`/classes/${classId}`);
      const book = page.getByRole('button', { name: /^(Réserver|Book)/ }).first();
      if (
        await book.waitFor({ timeout: 4_000 }).then(
          () => true,
          () => false,
        )
      ) {
        await book.click();
        await expect(page).toHaveURL(/\/(book|bookings)\//);
        await expectNoAxeViolations(page);
      }
    });

    test('admin Overview', async ({ page }) => {
      // The Overview screen is feature 002 T085; until it exists, /admin has no page to check.
      test.skip(
        !['app/(admin)/admin/index.tsx', 'app/(admin)/index.tsx'].some((route) =>
          existsSync(join(__dirname, '../..', route)),
        ),
        'admin Overview not built yet (002 T085)',
      );
      await signInAs(page, 'owner');
      await page.goto('/admin');
      await expect(page).toHaveURL(/\/admin/);
      await expectNoAxeViolations(page);
    });
  });
}

test('the site stays usable in Iris colours when the appearance is unavailable (FR-019)', async ({
  page,
}) => {
  await page.route('**/api/v1/appearance**', (route) =>
    route.fulfill({ status: 503, contentType: 'application/problem+json', body: '{"status":503}' }),
  );
  // nginx inlines the published colours into the shell (server-side include), so blocking the
  // browser's requests is not enough: drop the inlined fragment, as nginx does when Studio is down.
  await page.route('**/*', async (route) => {
    if (route.request().resourceType() !== 'document') return route.fallback();
    const response = await route.fetch();
    const body = (await response.text()).replace(
      /<style>\s*\/\* Published studio appearance[\s\S]*?<\/style>\s*<script type="application\/json" id="iris-boot">[\s\S]*?<\/script>/,
      '',
    );
    await route.fulfill({ response, body });
  });
  await storeAppearance(page, 'light');
  await page.goto('/');
  await expect(page.getByRole('banner')).toBeVisible();
  expect(await primaryColour(page)).toBe(IRIS_LIGHT_PRIMARY);
  const nav = page.getByRole('navigation', { name: /Navigation principale|Main navigation/ });
  if (await nav.isVisible()) {
    await expect(nav.getByRole('link', { name: /^(Accueil|Home)$/ })).toBeVisible();
    await expect(nav.getByRole('link', { name: /^(Planning|Schedule)$/ })).toBeVisible();
  }
  await page.goto('/schedule');
  await expect(page.getByRole('main')).toBeVisible();
});

// Feature 007 (T120, FR-064, SC-014): every public menu entry carries an icon, in the header at
// 1280 px and in the phone menu at 390 px, in both themes; footer social links have one too.
inBothThemes('public menu icons', () => {
  for (const viewport of [
    { width: 390, height: 800 },
    { width: 1280, height: 800 },
  ]) {
    test(`every public menu entry has an icon at ${viewport.width} px`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.goto('/');
      if (viewport.width < 1024) {
        await page.getByRole('button', { name: /^(Ouvrir le menu|Open menu)$/ }).click();
      }
      const nav = page.getByRole('navigation', { name: /Navigation principale|Main navigation/ });
      await expect(nav).toBeVisible();
      // The phone panel also holds the account action under its separator; it is not a menu entry.
      const links = nav.getByRole('link').filter({ hasNotText: /^(Se connecter|Sign in)$/ });
      const count = await links.count();
      expect(count).toBeGreaterThan(0);
      for (let i = 0; i < count; i += 1) {
        await expect(links.nth(i).locator('svg').first()).toBeVisible();
      }
      const social = page.locator('[data-testid^="footer-social-"]');
      const socialCount = await social.count();
      for (let i = 0; i < socialCount; i += 1) {
        await expect(social.nth(i).locator('svg').first()).toBeVisible();
      }
    });
  }
});

// Feature 010 US9 (T067, R10): the green sectioned footer.
const FOOTER_DEFAULTS = {
  light: { bg: '#243329', ink: '#F7F5F0' },
  dark: { bg: '#0F1511', ink: '#EDE9E1' },
} as const;

async function footerBackground(page: Page): Promise<Rgb> {
  const footer = page.getByRole('contentinfo');
  await expect(footer).toBeVisible();
  return parseRgb(await footer.evaluate((node) => getComputedStyle(node).backgroundColor));
}

for (const theme of THEMES) {
  test.describe(`default footer [${theme}] (US9, R10)`, () => {
    test.use({ colorScheme: theme });

    test.beforeAll(async ({ browser }) => {
      // No saved appearance: the studio default applies.
      await asOwner(browser, publishIrisDefault);
    });

    test('is green with readable text, links and focus', async ({ page }) => {
      await storeAppearance(page, theme);
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto('/');
      const expected = FOOTER_DEFAULTS[theme];
      const bg = await footerBackground(page);
      expect(bg).toEqual(hexToRgb(expected.bg));

      const footer = page.getByRole('contentinfo');
      const ink = hexToRgb(expected.ink);
      expect(contrast(ink, bg)).toBeGreaterThanOrEqual(4.5);
      const studio = page.getByTestId('footer-section-studio');
      const textColour = parseRgb(
        await studio
          .getByText(/\S/)
          .first()
          .evaluate((node) => getComputedStyle(node).color),
      );
      expect(textColour).toEqual(ink);

      const links = footer.getByRole('link');
      const count = await links.count();
      expect(count).toBeGreaterThan(0);
      for (let i = 0; i < count; i += 1) {
        const colour = parseRgb(
          await links.nth(i).evaluate((node) => {
            const target = node.querySelector('*') ?? node;
            // A social link starts with its icon: lucide paints it with `stroke`, while the svg's own
            // CSS `color` is only inherited from the page (ink, which is the footer green in light).
            const style = getComputedStyle(target);
            return target instanceof SVGElement ? style.stroke : style.color;
          }),
        );
        expect(contrast(colour, bg), `link ${i}`).toBeGreaterThanOrEqual(4.5);
      }

      // Focus ring: at least 3:1 against the footer.
      // Poll: a Button (the Directions link) animates its outline colour (`transition-all`).
      await links.first().focus();
      await expect
        .poll(async () =>
          contrast(
            parseRgb(await links.first().evaluate((node) => getComputedStyle(node).outlineColor)),
            bg,
          ),
        )
        .toBeGreaterThanOrEqual(3);

      await expectNoAxeViolations(page, '[role="contentinfo"]');
    });
  });
}

test.describe('custom footer colour (US9, FR-057)', () => {
  test.use({ colorScheme: 'light' });

  test('a saved footer colour is kept', async ({ browser, page }) => {
    await asOwner(browser, async (owner) => {
      await saveColourDraft(owner, '#1f5f7a', '#7a3b1f', { footerColor: 'accent' });
      await publish(owner);
    });
    await storeAppearance(page, 'light');
    await page.goto('/');
    const bg = await footerBackground(page);
    expect(bg).not.toEqual(hexToRgb(FOOTER_DEFAULTS.light.bg));
    await expectNoAxeViolations(page, '[role="contentinfo"]');
  });
});

test('footer sections stack in order at 375 px (US9, R10)', async ({ browser, page }) => {
  await asOwner(browser, publishIrisDefault);
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto('/');
  await expect(page.getByTestId('footer-section-studio')).toBeVisible();
  // "Horaires et accès" sits inside the studio block (T095), so it comes before Explore.
  const ids = [
    'footer-section-studio',
    'footer-section-hours',
    'footer-section-explore',
    'footer-section-information',
    'footer-bottom',
  ];
  const boxes: { id: string; x: number; y: number }[] = [];
  for (const id of ids) {
    // The bottom line is a full-width band (bordered, 010); its inset content lines up instead.
    const locator =
      id === 'footer-bottom'
        ? page.getByTestId(id).locator(':scope > * > *').first()
        : page.getByTestId(id);
    // Hours is omitted when empty.
    if ((await locator.count()) === 0 && id === 'footer-section-hours') continue;
    await expect(locator).toBeVisible();
    const box = await locator.boundingBox();
    expect(box, id).not.toBeNull();
    boxes.push({ id, x: box!.x, y: box!.y });
  }
  // Stacked: one column, each section below the previous one.
  for (let i = 1; i < boxes.length; i += 1) {
    expect(boxes[i]!.y, `${boxes[i]!.id} below ${boxes[i - 1]!.id}`).toBeGreaterThan(
      boxes[i - 1]!.y,
    );
    expect(boxes[i]!.x, `${boxes[i]!.id} aligned with ${boxes[0]!.id}`).toBeCloseTo(boxes[0]!.x, 0);
  }
  // Owner columns sit between the studio (with hours)/explore sections and Information.
  const columns = page.locator('[data-testid^="footer-column-"]');
  const info = boxes.find((b) => b.id === 'footer-section-information')!;
  const explore = boxes.find((b) => b.id === 'footer-section-explore')!;
  for (let i = 0; i < (await columns.count()); i += 1) {
    const box = await columns.nth(i).boundingBox();
    expect(box!.y).toBeGreaterThan(explore.y);
    expect(box!.y).toBeLessThan(info.y);
  }
});
