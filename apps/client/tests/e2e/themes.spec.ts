import type { Browser, Page } from '@playwright/test';

import { expect, refreshCsrfToken, reverifyIfNeeded, signInAs, test } from './fixtures/sign-in-as';
import {
  colourVariable,
  publish,
  publishedTokens,
  publishIrisDefault,
  restoreAppearance,
  saveDraft,
  snapshotPublishedAppearance,
  type AppearanceSnapshot,
  saveColourDraft,
} from './support/appearance';
import { expectNoAxeViolations } from './support/axe';
import { contrast, parseRgb } from './support/colour';
import { THEMES } from './support/themes';

// Feature 002 (T116, US7): light and dark appearance against a deployed stack with test
// sign-in. Token values: ui-contract § Design tokens (`surface`).
test.skip(!process.env.PLAYWRIGHT_BASE_URL, 'requires a deployed stack with test sign-in');

const SURFACE = { light: 'rgb(247, 245, 240)', dark: 'rgb(22, 29, 24)' } as const;
/** global.css's print value for the surface and the header and footer roles. */
const IRIS_LIGHT_SURFACE = '#f7f5f0';
const IRIS_LIGHT_FOOTER = '#243329';

/** `#rrggbb` as the `rgb(r, g, b)` string `getComputedStyle` returns. */
function hexToRgb(hex: string): string {
  const value = Number.parseInt(hex.slice(1), 16);
  return `rgb(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255})`;
}

async function background(page: Page): Promise<string> {
  return page.evaluate(() => getComputedStyle(document.body).backgroundColor);
}

/**
 * The path of a class from the public classes API, or null when none is listed. The schedule only
 * shows the current week and the seed may have none then, so this asks the API from now on.
 */
async function firstClassPath(page: Page): Promise<string | null> {
  const from = new Date().toISOString();
  const response = await page.request.get(
    `/api/v1/classes?from=${encodeURIComponent(from)}&limit=1`,
  );
  if (!response.ok()) return null;
  const [first] = ((await response.json()) as { items: { id: string }[] }).items;
  return first ? `/classes/${first.id}` : null;
}

async function chooseAppearance(page: Page, option: 'Clair' | 'Sombre' | 'Automatique') {
  // On phones the preference controls live in the header menu, which starts closed.
  const openMenu = page.getByRole('button', { name: 'Ouvrir le menu' });
  if (await openMenu.isVisible()) await openMenu.click();
  await page
    .getByRole('button', { name: /^Apparence/ })
    .first()
    .click();
  await page.getByRole('menuitemradio', { name: option }).click();
}

// The owner's appearance is kept and put back (T189); suites that need the Iris default reset to it.
// One worker for the whole file: file-level hooks run once per worker, so with the config's
// fullyParallel a second worker would snapshot or restore while the first one's tests still run.
test.describe.configure({ mode: 'default' });
let snapshot: AppearanceSnapshot | undefined;

test.beforeAll(async ({ browser }) => {
  await asOwner(browser, async (page) => {
    snapshot = await snapshotPublishedAppearance(page);
  });
});

test.afterAll(async ({ browser }) => {
  const saved = snapshot;
  if (saved) await asOwner(browser, (page) => restoreAppearance(page, saved));
});

test.describe('first paint (AS1, FR-039, SC-012)', () => {
  for (const theme of THEMES) {
    test.describe(theme, () => {
      test.use({ colorScheme: theme });

      for (const path of ['/', '/schedule']) {
        test(`${path} paints the ${theme} surface before the bundle runs`, async ({ page }) => {
          await page.goto(path, { waitUntil: 'domcontentloaded' });
          expect(await background(page)).toBe(SURFACE[theme]);
        });
      }

      test(`a class page paints the ${theme} surface`, async ({ page }) => {
        const path = await firstClassPath(page);
        expect(path, 'the seeded schedule lists a class').toBeTruthy();
        await page.goto(path!, { waitUntil: 'domcontentloaded' });
        expect(await background(page)).toBe(SURFACE[theme]);
      });

      test(`/admin paints the ${theme} surface`, async ({ page }) => {
        await signInAs(page, 'owner');
        await page.goto('/admin', { waitUntil: 'domcontentloaded' });
        expect(await background(page)).toBe(SURFACE[theme]);
      });
    });
  }
});

test('Automatic flips the open page with the device preference, no reload (AS2, FR-036)', async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/');
  await expect.poll(() => background(page)).toBe(SURFACE.light);
  await page.evaluate(() => {
    (window as unknown as { __kept: boolean }).__kept = true;
  });
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect.poll(() => background(page)).toBe(SURFACE.dark);
  expect(await page.evaluate(() => (window as unknown as { __kept?: boolean }).__kept)).toBe(true);
});

test('an explicit Dark keeps the page state, applies fast, and persists (AS4, SC-013)', async ({
  browser,
}) => {
  const context = await browser.newContext({ colorScheme: 'light' });
  const page = await context.newPage();
  await page.goto('/schedule');
  await expect.poll(() => background(page)).toBe(SURFACE.light);
  await page.evaluate(() => window.scrollTo(0, 120));
  const scrolled = await page.evaluate(() => window.scrollY);

  const started = Date.now();
  await chooseAppearance(page, 'Sombre');
  await expect.poll(() => background(page), { timeout: 500 }).toBe(SURFACE.dark);
  expect(Date.now() - started).toBeLessThan(2_000); // includes opening the menu
  expect(await page.evaluate(() => window.scrollY)).toBe(scrolled);

  const state = await context.storageState();
  await context.close();
  const next = await browser.newContext({ colorScheme: 'light', storageState: state });
  const again = await next.newPage();
  await again.goto('/', { waitUntil: 'domcontentloaded' });
  expect(await background(again)).toBe(SURFACE.dark);
  await next.close();
});

test('a typed form value survives a theme change (AS4)', async ({ page }) => {
  // The sign-in screen has no text field (buttons only); the voucher form keeps the public header.
  await signInAs(page, 'student1');
  await page.goto('/vouchers/apply');
  const field = page.getByRole('textbox').first();
  await expect(field, 'the voucher form offers a text field').toBeVisible();
  await field.fill('texte conservé');
  await chooseAppearance(page, 'Sombre');
  await expect.poll(() => background(page)).toBe(SURFACE.dark);
  await expect(field).toHaveValue('texte conservé');
});

test('with localStorage throwing, the device preference applies and a choice lasts for the page (edge case)', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const fail = () => {
      throw new Error('storage unavailable');
    };
    Object.defineProperty(window, 'localStorage', {
      get: fail,
      configurable: true,
    });
  });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/');
  await expect.poll(() => background(page)).toBe(SURFACE.dark);
  await chooseAppearance(page, 'Clair');
  await expect.poll(() => background(page)).toBe(SURFACE.light);
  await page.getByRole('link', { name: 'Planning' }).first().click();
  await expect.poll(() => background(page)).toBe(SURFACE.light);
});

test('forced colours keep every control visible and focusable (FR-044)', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await page.goto('/');
  const controls = page.getByRole('button').or(page.getByRole('link'));
  await expect(controls.first()).toBeVisible();
  for (const control of await controls.all()) {
    if (!(await control.isVisible())) continue;
    await control.focus();
    await expect(control).toBeFocused();
  }
});

test('print uses the light variables (FR-043)', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/');
  await expect.poll(() => background(page)).toBe(SURFACE.dark);
  await page.emulateMedia({ media: 'print', colorScheme: 'dark' });
  await expect.poll(() => background(page)).toBe(SURFACE.light);
});

for (const theme of THEMES) {
  test.describe(`axe, ${theme} (SC-011)`, () => {
    test.use({ colorScheme: theme });

    for (const [name, path] of [
      ['home', '/'],
      ['schedule', '/schedule'],
    ] as const) {
      test(name, async ({ page }) => {
        await page.goto(path);
        await expect(page.getByRole('main')).toBeVisible();
        await expectNoAxeViolations(page);
      });
    }

    test('class detail', async ({ page }) => {
      const path = await firstClassPath(page);
      expect(path, 'the seeded schedule lists a class').toBeTruthy();
      await page.goto(path!);
      await expect(page.getByRole('main')).toBeVisible();
      await expectNoAxeViolations(page);
    });

    test('booking summary', async ({ page }) => {
      await signInAs(page, 'student1');
      const path = await firstClassPath(page);
      expect(path, 'the seeded schedule lists a class').toBeTruthy();
      await page.goto(path!.replace('/classes/', '/book/'));
      await expect(page.getByRole('main')).toBeVisible();
      await expectNoAxeViolations(page);
    });

    for (const [name, path] of [
      ['admin Overview', '/admin'],
      ['Finance', '/admin/finance'],
    ] as const) {
      test(name, async ({ page }) => {
        await signInAs(page, 'owner');
        await reverifyIfNeeded(page);
        await page.goto(path);
        await expect(page.getByRole('main')).toBeVisible();
        await expectNoAxeViolations(page);
      });
    }
  });
}

// --- Feature 007 (T136): forced colours and print with the colour roles present -----------------
// Publishes a vivid appearance, so run with --workers=1 (support/appearance.ts); the Iris default
// is restored afterwards.

async function asOwner(browser: Browser, body: (page: Page) => Promise<void>): Promise<void> {
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    await signInAs(page, 'owner');
    // The loaded app rotates the CSRF token; writes with the stored one get 401 (T189).
    await refreshCsrfToken(page);
    await reverifyIfNeeded(page);
    await body(page);
  } finally {
    await context.close();
  }
}

test.describe('colour roles keep forced colours and print behaviour (007 FR-096)', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async ({ browser }) => {
    await asOwner(browser, async (page) => {
      await saveColourDraft(page, '#1f5f7a', '#b4532a', {
        colorIntensity: 'vivid',
        headerColor: 'main',
      });
      await publish(page);
    });
  });

  test.afterAll(async ({ browser }) => {
    await asOwner(browser, publishIrisDefault);
  });

  test('forced colours keep every control visible and focusable, header role present', async ({
    page,
  }) => {
    await page.emulateMedia({ forcedColors: 'active' });
    await page.goto('/');
    await expect(page.getByRole('banner')).toBeVisible();
    const controls = page.getByRole('button').or(page.getByRole('link'));
    await expect(controls.first()).toBeVisible();
    for (const control of await controls.all()) {
      if (!(await control.isVisible())) continue;
      await control.focus();
      await expect(control).toBeFocused();
    }
  });

  test('print uses the light variables, role tokens included', async ({ page }) => {
    // On screen the custom palette published above applies; `appearance.css` is screen-only, so
    // printing falls back to global.css's light Iris variables, role tokens included (FR-043).
    const { dark } = await publishedTokens(page);
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto('/');
    await expect.poll(() => background(page)).toBe(hexToRgb(dark.surface));
    await page.emulateMedia({ media: 'print', colorScheme: 'dark' });
    await expect.poll(() => background(page)).toBe(SURFACE.light);
    expect(await colourVariable(page, 'header-bg')).toBe(IRIS_LIGHT_SURFACE);
    expect(await colourVariable(page, 'footer-bg')).toBe(IRIS_LIGHT_FOOTER);
  });
});

// --- Feature 010 (T071, US10): the refreshed default palette by role ---------------------------
// The default roles (FR-021) in light and dark, AA pairs (FR-022), and a custom-colour studio
// unchanged (FR-023). Publishes a custom palette, so run with --workers=1.

const DEFAULT_ROLES = {
  light: { primary: '#243329', surface: '#f7f5f0', 'section-bg': '#efece4', card: '#ffffff' },
  dark: { surface: '#161d18', card: '#1f2822' },
} as const;

test.describe('default palette by role (US10, FR-021, FR-022)', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async ({ browser }) => {
    // FR-021 is the Iris look, which FR-022b calls Balanced (sand bands); the restored default
    // is Subtle (no sand).
    await asOwner(browser, async (owner) => {
      await publishIrisDefault(owner);
      await saveDraft(owner, { colorIntensity: 'balanced' });
      await publish(owner);
    });
  });

  for (const theme of THEMES) {
    test(`${theme}: roles hold and the text pairs meet AA`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: theme });
      await page.goto('/');
      await expect.poll(() => background(page)).toBe(SURFACE[theme]);
      for (const [role, hex] of Object.entries(DEFAULT_ROLES[theme])) {
        expect(await colourVariable(page, role), role).toBe(hex);
      }
      const pairs = await page.evaluate(() => {
        const root = getComputedStyle(document.documentElement);
        const resolve = (name: string, prop: 'color' | 'backgroundColor') => {
          const probe = document.createElement('div');
          probe.style[prop] = root.getPropertyValue(`--color-${name}`).trim();
          document.body.appendChild(probe);
          const value = getComputedStyle(probe)[prop];
          probe.remove();
          return value;
        };
        return (['surface', 'section-bg', 'card'] as const).map((bg) => ({
          bg,
          ink: resolve('ink', 'color'),
          muted: resolve('muted', 'color'),
          fill: resolve(bg, 'backgroundColor'),
        }));
      });
      for (const { bg, ink, muted, fill } of pairs) {
        expect(contrast(parseRgb(ink), parseRgb(fill)), `ink on ${bg}`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(parseRgb(muted), parseRgb(fill)), `muted on ${bg}`).toBeGreaterThanOrEqual(
          4.5,
        );
      }
    });
  }

  test('a custom-colour studio is unchanged: its primary applies and the sand role stays', async ({
    browser,
    page,
  }) => {
    await asOwner(browser, async (owner) => {
      await saveColourDraft(owner, '#1f5f7a', '#b4532a', {
        colorIntensity: 'vivid',
        headerColor: 'main',
      });
      await publish(owner);
    });
    try {
      await page.goto('/');
      await expect.poll(() => colourVariable(page, 'primary')).toBe('#1f5f7a');
      // Accent colours stay marks: neither the page nor the sections are painted with them.
      expect(await colourVariable(page, 'section-bg')).not.toBe(
        await colourVariable(page, 'accent'),
      );
    } finally {
      await asOwner(browser, publishIrisDefault);
    }
  });
});
